import {
  LINE_FIELDS,
  LINE_IDENTITY_KEY,
  lineFieldsForExtract,
  type CatalogField,
} from "../shared/fields.js";
import { sniffImageExtension } from "../read/documentText.js";
import {
  addTokenUsage,
  emptyTokenUsage,
  type ExtractionTokenUsage,
} from "../shared/tokens.js";
import {
  chunkCharsFor,
  chunkPlainText,
  runPool,
  tailAfterLastItem,
} from "./chunk.js";
import {
  extractLineItemsWithClaude,
  type ExtractedLine,
} from "./records.js";
import {
  CHUNK_CONCURRENCY,
  MAX_CONTINUATION_DEPTH,
  MIN_CONTINUATION_CHARS,
  READ_SHARE,
} from "../shared/constants.js";
import { indexDecompressedDocument } from "../../../indexing/indexDocument.js";
import {
  fieldsFromCatalog,
  formatRetrievedContext,
  retrieveChunksForTemplate,
} from "../../../indexing/retrieve.js";

const extensionOf = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return "";
  return fileName.slice(dot).toLowerCase();
};

const lineCount = (text: string) =>
  text.split("\n").filter((line) => line.trim()).length;

export class ExtractionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.name = "ExtractionError";
    this.status = status;
    this.code = code;
  }
}

export type ExtractDocumentInput = {
  filePath: string;
  /** Original file bytes held in memory (already decompressed by the caller). */
  fileBuffer: Buffer;
  fileName: string;
  /** This app's Anthropic key. The module does not read the environment. */
  apiKey: string;
  /** Line-item model, for example "claude-sonnet-5-5". */
  recordModel: string;
  /** Catalogue line keys to extract (optionals). Empty / omitted means defaults only. Defaults always included. */
  lineKeys?: string[];
  /** Explicit optional line fields (catalogue or custom). Wins over lineKeys when provided. Defaults always included. */
  lineExtras?: CatalogField[];
  /**
   * Required for text documents: staged / document key for the searchable index.
   * Claude receives only template-retrieved chunks — never the full raw document text.
   */
  stagedKey: string;
  mimeType?: string;
  /** Abort in-flight Claude/PDF work when a newer job supersedes this one. */
  signal?: AbortSignal;
  /** Called with each batch of buy lines as soon as those objects are complete. */
  onRecords?: (records: ExtractedLine[]) => void | Promise<void>;
  /** 0–99 while the file is read and the lines are extracted. */
  onProgress?: (percent: number) => void | Promise<void>;
};

const byKeys = (catalog: CatalogField[], keys: string[] | undefined) => {
  if (!keys?.length) return catalog;
  const wanted = new Set(keys);
  return catalog.filter((field) => wanted.has(field.key));
};

export type ExtractDocumentResult = {
  /** Tokens spent on the line-field call. */
  usage: ExtractionTokenUsage;
};

/**
 * Index-first extraction: decompress (caller) → index → retrieve by template → Claude.
 * Full-document text is never sent to Claude.
 */
export const extractDocument = async (
  input: ExtractDocumentInput,
): Promise<ExtractDocumentResult> => {
  const {
    filePath,
    fileName,
    apiKey,
    recordModel,
    lineKeys,
    lineExtras,
    stagedKey,
    mimeType,
    signal,
    onRecords,
    onProgress,
  } = input;
  if (!apiKey) {
    throw new ExtractionError(
      503,
      "AI API key is not configured.",
      "CLAUDE_NOT_CONFIGURED",
    );
  }
  if (!stagedKey?.trim()) {
    throw new ExtractionError(
      500,
      "Document index key is required for extraction.",
      "INDEX_KEY_REQUIRED",
    );
  }
  if (signal?.aborted) {
    throw new ExtractionError(499, "Extraction was cancelled.", "JOB_CANCELLED");
  }

  // Template present → extract only those fields. No hardcoded defaults mixed in.
  // No template → hardcoded DEFAULT_LINE_FIELDS only.
  const templateFieldList = lineExtras?.length
    ? lineExtras
    : lineKeys?.length
      ? byKeys(LINE_FIELDS, lineKeys)
      : null;
  const useTemplateFields = Boolean(templateFieldList?.length);
  const lineFields = useTemplateFields
    ? templateFieldList!
    : lineFieldsForExtract([]);
  const usage = emptyTokenUsage();
  usage.model = recordModel;

  const report = async (percent: number) => {
    if (!onProgress) return;
    const shown =
      percent <= 0 ? 0 : Math.min(99, Math.max(1, Math.ceil(percent)));
    await onProgress(shown);
  };

  const buffer = input.fileBuffer;
  const pathExt = extensionOf(fileName) || extensionOf(filePath);
  const imageExt = sniffImageExtension(fileName || filePath, buffer);
  const isImage = Boolean(imageExt);
  const ext = isImage ? imageExt! : pathExt;
  await report(0);

  let jobs: { buffer: Buffer; text: string; ext?: string }[] = [];

  if (isImage) {
    // Pure images have no text layer — vision only (not a full-text dump).
    await report(READ_SHARE);
    jobs = [{ buffer, text: "" }];
  } else {
    // Mandatory index + template retrieval. No full-text fallback.
    try {
      await indexDecompressedDocument({
        stagedKey,
        buffer,
        fileName,
        mimeType,
        force: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/password/i.test(message)) {
        throw new ExtractionError(400, message, "PDF_PASSWORD_REQUIRED");
      }
      throw new ExtractionError(
        422,
        `Document indexing failed: ${message}`,
        "INDEX_FAILED",
      );
    }
    await report(READ_SHARE * 0.7);

    const retrieved = await retrieveChunksForTemplate({
      stagedKey,
      fields: fieldsFromCatalog(lineFields),
    });
    const context = formatRetrievedContext(retrieved.chunks).trim();
    if (!context) {
      throw new ExtractionError(
        422,
        "No indexed content could be retrieved for this template. The document may be empty, scanned without a text layer, or unrelated to the selected fields.",
        "INDEX_EMPTY",
      );
    }
    await report(READ_SHARE);

    jobs = chunkPlainText(
      context,
      chunkCharsFor(useTemplateFields ? lineFields.length : 0),
    ).map((text) => ({
      buffer,
      text,
    }));

    // Scanned PDFs with zero indexable text never reach here (INDEX_EMPTY).
    // Do not send raw PDF base64 as a substitute for indexing.
    if (!jobs.length) {
      throw new ExtractionError(
        422,
        "Indexed retrieval produced no extractable chunks.",
        "INDEX_EMPTY",
      );
    }
  }

  const workShare = 100 - READ_SHARE;
  const done = jobs.map(() => 0);
  const publish = async () => {
    const finished = done.reduce((sum, value) => sum + value, 0);
    await report(READ_SHARE + (finished / Math.max(jobs.length, 1)) * workShare);
  };

  let persistLock = Promise.resolve();
  const persistFor = (index: number) => (items: ExtractedLine[]) => {
    persistLock = persistLock
      .then(async () => {
        if (onRecords) await onRecords(items);
        const rows = Math.max(1, lineCount(jobs[index]?.text ?? ""));
        const step = jobs[index]?.text ? items.length / rows : 0.2;
        done[index] = Math.min(1, (done[index] ?? 0) + step);
        await publish();
      })
      .catch((error) => {
        console.error("Failed to persist extracted line items.", error);
      });
    return persistLock;
  };

  const extractTextPiece = async (
    piece: { buffer: Buffer; text: string; ext?: string },
    index: number,
    depth: number,
  ) => {
    if (signal?.aborted) {
      throw new ExtractionError(499, "Extraction was cancelled.", "JOB_CANCELLED");
    }
    const result = await extractLineItemsWithClaude({
      buffer: piece.buffer,
      originalName: fileName,
      ext: piece.ext || ext,
      officeText: piece.text,
      apiKey,
      model: recordModel,
      lineFields,
      templateFields: useTemplateFields,
      signal,
      onBatch: persistFor(index),
    });
    addTokenUsage(usage, result.usage);
    if (result.stopReason !== "max_tokens" || depth >= MAX_CONTINUATION_DEPTH) return;
    const tail = tailAfterLastItem(piece.text, result.items, LINE_IDENTITY_KEY);
    if (
      tail.length > MIN_CONTINUATION_CHARS &&
      tail.length < piece.text.length - 50
    ) {
      await extractTextPiece(
        { buffer: piece.buffer, text: tail },
        index,
        depth + 1,
      );
    }
  };

  await publish();
  await runPool(
    jobs.map((_, index) => String(index)),
    CHUNK_CONCURRENCY,
    async (indexText) => {
      const index = Number(indexText);
      const job = jobs[index];
      if (!job) return;
      done[index] = Math.max(done[index] ?? 0, 0.08);
      await publish();
      await extractTextPiece(job, index, 0);
      done[index] = 1;
      await publish();
    },
  );
  await persistLock;

  return { usage };
};
