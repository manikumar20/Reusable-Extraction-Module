import { gunzipSync } from "node:zlib";
import { deleteDocument, insertExtractedDocument, saveExtractedFields } from "../../db/documents/documentDb.js";
import { getActiveTemplate, getTemplate, toJobTemplate } from "../../db/templates/templateDb.js";
import { ExtractionError, extractDocument } from "../extract/engine/extract/run.js";
import { lineIdentityValue, type ExtractedLine } from "../extract/engine/extract/records.js";
import {
  hasExtractedData,
  NO_EXTRACTED_DATA_MESSAGE,
} from "../extract/engine/extract/hasExtractedData.js";
import { lineExtrasFromTemplate, type JobTemplate } from "../extract/extractService.js";
import { tokenCostUsd } from "../extract/engine/shared/tokens.js";
import { bindIndexToSavedDocument } from "../indexing/indexDocument.js";
import { attachSourceLocations } from "../sourceMapping/index.js";
import { apiKey, recordModel } from "../../config/runtime.js";
import {
  STAGED_STATUSES,
  claimStagedFile,
  compressedGzipFor,
  dropTemporaryGzip,
  heldDocumentType,
  readStagedFile,
  updateStagedFile,
  type StagedFile,
} from "./stagedStore.js";

const decompressGzip = (gzip: Buffer) => {
  try {
    return gunzipSync(gzip);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/incorrect header check|invalid|corrupt|unexpected end of file/i.test(message)) {
      throw new Error("Compressed archive is corrupted. Upload the file again.");
    }
    throw error;
  }
};

const mergeLines = (current: ExtractedLine[], batch: ExtractedLine[]) => {
  const lines = [...current];
  for (const item of batch) {
    const number = lineIdentityValue(item);
    const index = lines.findIndex((line) =>
      number
        ? lineIdentityValue(line) === number
        : JSON.stringify(line.fields) === JSON.stringify(item.fields),
    );
    if (number && index >= 0) lines[index] = item;
    else if (index < 0) lines.push(item);
  }
  return lines;
};

const normalizeTemplateId = (templateId: number | null | undefined) =>
  typeof templateId === "number" && Number.isInteger(templateId) && templateId > 0
    ? templateId
    : null;

const resolveTemplate = async (templateId: number | null): Promise<JobTemplate | null> => {
  const normalized = normalizeTemplateId(templateId);
  if (normalized != null) {
    const saved = await getTemplate(String(normalized));
    if (saved) return toJobTemplate(saved);
  }
  const active = await getActiveTemplate();
  return active ? toJobTemplate(active) : null;
};

const numericTemplateId = async (templateId: number | null) => {
  const normalized = normalizeTemplateId(templateId);
  if (normalized != null) return normalized;
  const active = await getActiveTemplate();
  return active?.numericId ?? null;
};

const extractClaimedFile = async (claimed: StagedFile): Promise<StagedFile | null> => {
  const templateNumericId = await numericTemplateId(claimed.templateId);
  const template = await resolveTemplate(templateNumericId);
  const lineExtras = await lineExtrasFromTemplate(template);
  let plain: Buffer | null = null;

  try {
    const gzip = await compressedGzipFor(claimed.id);
    if (!gzip?.length) {
      throw new Error("Temporary compressed file is missing. Upload the file again.");
    }
    // Existing lifecycle: gzip (zlib) → gunzip → process. Do not replace compression here.
    plain = decompressGzip(gzip);
    const fileName = claimed.originalName;

    if (claimed.templateId !== templateNumericId) {
      await updateStagedFile(claimed.id, { templateId: templateNumericId });
    }

    let lines: ExtractedLine[] = [];
    const extracted = await extractDocument({
      filePath: fileName,
      fileBuffer: plain,
      fileName,
      apiKey: apiKey(),
      recordModel: recordModel(),
      lineKeys: template?.lineKeys,
      lineExtras,
      stagedKey: claimed.id,
      mimeType: claimed.mimeType,
      onRecords: (records) => {
        lines = mergeLines(lines, records);
      },
    });
    const usage = extracted.usage;
    const costUsd = tokenCostUsd(usage);

    if (!hasExtractedData(lines)) {
      return await updateStagedFile(claimed.id, {
        status: STAGED_STATUSES.FAILED,
        completedAt: new Date().toISOString(),
        errorMessage: NO_EXTRACTED_DATA_MESSAGE,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        tokenCostUsd: costUsd,
      });
    }

    try {
      // Large sheets can spend minutes mapping; cap so Processing does not hang forever.
      const mapped = attachSourceLocations({
        fileName,
        mimeType: claimed.mimeType,
        buffer: plain,
        lines,
      });
      lines = await Promise.race([
        mapped,
        new Promise<typeof lines>((resolve) => {
          setTimeout(() => resolve(lines), 45_000);
        }),
      ]);
    } catch {
      // Mapping failures must not fail extraction.
    }

    // Permanent store keeps the same compressed bytes; index rows link after insert.
    const created = await insertExtractedDocument({
      fileName,
      mimeType: claimed.mimeType,
      documentType: heldDocumentType(claimed.id),
      templateId: templateNumericId,
      fileData: gzip,
      originalSizeBytes: claimed.originalSizeBytes ?? null,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      tokenCostUsd: costUsd,
    });
    try {
      await saveExtractedFields({ documentId: created.id, lines });
      await bindIndexToSavedDocument(claimed.id, created.id).catch(() => undefined);
    } catch (error) {
      await deleteDocument(created.id).catch(() => undefined);
      throw error;
    }
    // Drop in-memory gzip only after a successful permanent write.
    dropTemporaryGzip(claimed.id);
    return await updateStagedFile(claimed.id, {
      status: STAGED_STATUSES.COMPLETED,
      documentId: created.id,
      templateId: templateNumericId,
      completedAt: new Date().toISOString(),
      errorMessage: null,
      originalSizeBytes: claimed.originalSizeBytes ?? null,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      tokenCostUsd: costUsd,
    });
  } catch (error) {
    const message =
      error instanceof ExtractionError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Extraction failed.";
    return await updateStagedFile(claimed.id, {
      status: STAGED_STATUSES.FAILED,
      completedAt: new Date().toISOString(),
      errorMessage: message,
    });
  } finally {
    plain?.fill(0);
  }
};

/** Decompress the temporary gzip, extract, discard the plain bytes, then store the gzip. */
export const processStagedExtraction = async (id: string): Promise<StagedFile | null> => {
  const claimed = await claimStagedFile(id);
  if (!claimed) return readStagedFile(id);
  return extractClaimedFile(claimed);
};

/** Mark the file Processing and extract it. The returned record is already claimed. */
export const startStagedExtraction = async (id: string): Promise<StagedFile | null> => {
  const claimed = await claimStagedFile(id);
  if (!claimed) return null;
  void extractClaimedFile(claimed).catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Staged file ${id} failed:`, message);
    await updateStagedFile(id, {
      status: STAGED_STATUSES.FAILED,
      completedAt: new Date().toISOString(),
      errorMessage: message,
    }).catch(() => undefined);
  });
  return claimed;
};
