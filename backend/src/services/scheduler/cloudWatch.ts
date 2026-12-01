import {
  deleteWatchedFolder,
  getWatchedFolder,
  listWatchedFolders,
  upsertWatchedFolder,
  type CloudProvider,
  type CloudWatchedFolder,
} from "../../db/scheduler/cloudSchedulerDb.js";
import { findExtractIQFolderGoogle } from "../google/connectedGoogleDrive.js";
import { getGoogleDriveStatus } from "../google/googleOAuth.js";
import { findExtractIQFolderOneDrive } from "../onedrive/connectedDriveService.js";
import { getOneDriveStatus } from "../onedrive/msOAuth.js";
import { AppError, HTTP_STATUS } from "../../utils/errors/index.js";

export const resolveExtractIQFolder = async (userId: number, provider: CloudProvider) => {
  if (provider === "onedrive") {
    const status = await getOneDriveStatus(userId);
    if (!status.connected) {
      throw AppError(
        HTTP_STATUS.UNAUTHORIZED,
        "OneDrive is not connected. Connect OneDrive in Settings first.",
        { code: "ONEDRIVE_NOT_CONNECTED" },
      );
    }
    const found = await findExtractIQFolderOneDrive(userId);
    return upsertWatchedFolder({
      userId,
      provider: "onedrive",
      folderId: found.folderId,
      folderName: found.folderName,
    });
  }

  const status = await getGoogleDriveStatus(userId);
  if (!status.connected) {
    throw AppError(
      HTTP_STATUS.UNAUTHORIZED,
      "Google Drive is not connected. Connect Google Drive in Settings first.",
      { code: "GOOGLE_NOT_CONNECTED" },
    );
  }
  const found = await findExtractIQFolderGoogle(userId);
  return upsertWatchedFolder({
    userId,
    provider: "google",
    folderId: found.folderId,
    folderName: found.folderName,
  });
};

export const resolveConnectedWatches = async (userId: number) => {
  const watches: CloudWatchedFolder[] = [];
  const errors: { provider: CloudProvider; message: string }[] = [];

  const oneDrive = await getOneDriveStatus(userId);
  if (oneDrive.connected) {
    try {
      watches.push(await resolveExtractIQFolder(userId, "onedrive"));
    } catch (error) {
      await deleteWatchedFolder(userId, "onedrive").catch(() => undefined);
      errors.push({
        provider: "onedrive",
        message: error instanceof Error ? error.message : "OneDrive ExtractIQ folder not found.",
      });
    }
  } else {
    await deleteWatchedFolder(userId, "onedrive").catch(() => undefined);
  }

  const google = await getGoogleDriveStatus(userId);
  if (google.connected) {
    try {
      watches.push(await resolveExtractIQFolder(userId, "google"));
    } catch (error) {
      await deleteWatchedFolder(userId, "google").catch(() => undefined);
      errors.push({
        provider: "google",
        message: error instanceof Error ? error.message : "Google Drive ExtractIQ folder not found.",
      });
    }
  } else {
    await deleteWatchedFolder(userId, "google").catch(() => undefined);
  }

  return { watches, errors };
};

export const getWatchStatusForUser = async (userId: number) => {
  const watches = await listWatchedFolders(userId);
  return {
    watches,
    onedrive: (await getWatchedFolder(userId, "onedrive")) || null,
    google: (await getWatchedFolder(userId, "google")) || null,
  };
};
