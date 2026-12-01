import {
  claimDueJob,
  completeJob,
  failJob,
  listDueJobs,
} from "../../db/scheduler/cloudSchedulerDb.js";
import { resolveDocumentType } from "../documents/documentType.js";
import { processStagedExtraction } from "../batches/batchExtract.js";
import { saveCompressedUpload, STAGED_STATUSES, removeStagedFile } from "../batches/stagedStore.js";
import { getActiveTemplate } from "../../db/templates/templateDb.js";
import { deleteSchedulerFile, readSchedulerFile } from "./localStore.js";

export const runDueSchedulerJobs = async () => {
  const due = await listDueJobs(5);
  const results = [];

  for (const job of due) {
    const claimed = await claimDueJob(job.id);
    if (!claimed) continue;

    let stagedId: string | null = null;
    try {
      if (!claimed.localPath) {
        throw new Error("Local compressed file is missing. Re-scan or re-import the cloud file.");
      }
      const gzip = await readSchedulerFile(claimed.localPath);
      const active = await getActiveTemplate();
      const staged = await saveCompressedUpload({
        fileName: claimed.fileName,
        mimeType: claimed.mimeType,
        documentType: resolveDocumentType("", claimed.fileName),
        templateId: active?.numericId ?? null,
        fileData: gzip,
        originalSizeBytes: claimed.originalSizeBytes,
      });
      stagedId = staged.id;

      const finished = await processStagedExtraction(staged.id);
      if (!finished || finished.status !== STAGED_STATUSES.COMPLETED || !finished.documentId) {
        throw new Error(finished?.errorMessage || "Extraction failed.");
      }

      await deleteSchedulerFile(claimed.localPath);
      await completeJob(claimed.id, finished.documentId);
      await removeStagedFile(staged.id).catch(() => undefined);
      results.push({ id: claimed.id, ok: true as const, documentId: finished.documentId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await failJob(claimed.id, message);
      if (stagedId) await removeStagedFile(stagedId).catch(() => undefined);
      console.error(`Scheduler job ${claimed.id} failed:`, message);
      results.push({ id: claimed.id, ok: false as const, message });
    }
  }

  return results;
};
