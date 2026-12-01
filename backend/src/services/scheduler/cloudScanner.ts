import { randomUUID } from "node:crypto";
import {
  cloudFileExists,
  insertDetectedJob,
  listWatchedFolders,
  purgeCancelledJobs,
  touchWatchedFolderScan,
  type CloudProvider,
  type CloudWatchedFolder,
} from "../../db/scheduler/cloudSchedulerDb.js";
import { ALLOWED_EXTENSIONS } from "../../middleware/documentUpload.js";
import { gzipUpload } from "../batches/zipArchive.js";
import {
  downloadConnectedGoogleFile,
  listGoogleFolderFilesFlat,
} from "../google/connectedGoogleDrive.js";
import {
  downloadConnectedOneDriveFile,
  listOneDriveFolderFilesFlat,
} from "../onedrive/connectedDriveService.js";
import { deleteSchedulerFile, writeCompressedSchedulerFile } from "./localStore.js";

const extensionOf = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot).toLowerCase();
};

const isSupported = (fileName: string) => ALLOWED_EXTENSIONS.includes(extensionOf(fileName));

type ListedCloudFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
};

const listProviderFiles = async (watch: CloudWatchedFolder): Promise<ListedCloudFile[]> => {
  if (watch.provider === "onedrive") {
    return listOneDriveFolderFilesFlat(watch.userId, watch.folderId);
  }
  return listGoogleFolderFilesFlat(watch.userId, watch.folderId);
};

const downloadProviderFile = async (provider: CloudProvider, userId: number, fileId: string) => {
  if (provider === "onedrive") {
    return downloadConnectedOneDriveFile(userId, fileId);
  }
  return downloadConnectedGoogleFile(userId, fileId);
};

export const scanWatchedFolder = async (watch: CloudWatchedFolder) => {
  const cancelledPaths = await purgeCancelledJobs(watch.userId, watch.provider);
  for (const path of cancelledPaths) {
    await deleteSchedulerFile(path).catch(() => undefined);
  }

  const listed = await listProviderFiles(watch);
  let registered = 0;
  let skipped = 0;

  for (const file of listed) {
    if (!isSupported(file.name)) {
      skipped += 1;
      continue;
    }
    if (await cloudFileExists(watch.provider, file.id)) {
      skipped += 1;
      continue;
    }

    const jobId = randomUUID();
    let localPath: string | null = null;
    try {
      const downloaded = await downloadProviderFile(watch.provider, watch.userId, file.id);
      const compressed = await gzipUpload({
        originalname: downloaded.fileName || file.name,
        buffer: downloaded.buffer,
        size: downloaded.buffer.length,
        mimetype: downloaded.mimeType || file.mimeType,
      });
      localPath = await writeCompressedSchedulerFile(jobId, compressed.originalName, compressed.fileData);
      const inserted = await insertDetectedJob({
        id: jobId,
        userId: watch.userId,
        provider: watch.provider,
        cloudFileId: file.id,
        fileName: compressed.originalName,
        mimeType: downloaded.mimeType || file.mimeType || "",
        folderId: watch.folderId,
        originalSizeBytes: downloaded.buffer.length,
        compressedSizeBytes: compressed.sizeBytes,
        localPath,
      });
      if (!inserted) {
        await deleteSchedulerFile(localPath);
        skipped += 1;
        continue;
      }
      registered += 1;
    } catch (error) {
      await deleteSchedulerFile(localPath);
      console.error(
        `Cloud scan failed for ${watch.provider}/${file.name}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  await touchWatchedFolderScan(watch.userId, watch.provider);
  return { registered, skipped, total: listed.length };
};

export const scanAllWatchedFolders = async () => {
  const watches = await listWatchedFolders();
  const summary = [];
  for (const watch of watches) {
    try {
      const result = await scanWatchedFolder(watch);
      summary.push({
        userId: watch.userId,
        provider: watch.provider,
        ok: true as const,
        ...result,
      });
    } catch (error) {
      summary.push({
        userId: watch.userId,
        provider: watch.provider,
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return summary;
};
