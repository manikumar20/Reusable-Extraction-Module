import type { Request, Response } from "express";
import { getAuthUser } from "../../middleware/auth.middleware.js";
import {
  downloadDriveFileWithAccessToken,
  listDriveFilesWithAccessToken,
} from "../../services/drive/googleDrive.js";
import {
  buildGoogleDriveAuthUrl,
  completeGoogleDriveOAuth,
  disconnectGoogleDrive,
  frontendRedirectAfterGoogleOAuth,
  getDelegatedGoogleAccessToken,
  getGoogleDriveStatus,
} from "../../services/google/googleOAuth.js";
import { AppError, HTTP_STATUS } from "../../utils/errors/index.js";

export const handleGoogleDriveAuthUrl = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const url = buildGoogleDriveAuthUrl(user.sub);
  response.json({ url });
};

export const handleGoogleDriveCallback = async (request: Request, response: Response) => {
  const error = typeof request.query.error === "string" ? request.query.error : "";
  const errorDescription =
    typeof request.query.error_description === "string" ? request.query.error_description : "";
  if (error) {
    response.redirect(frontendRedirectAfterGoogleOAuth(false, errorDescription || error));
    return;
  }

  const code = typeof request.query.code === "string" ? request.query.code.trim() : "";
  const state = typeof request.query.state === "string" ? request.query.state.trim() : "";
  if (!code || !state) {
    response.redirect(frontendRedirectAfterGoogleOAuth(false, "Missing Google authorization code."));
    return;
  }

  try {
    await completeGoogleDriveOAuth(code, state);
    response.redirect(frontendRedirectAfterGoogleOAuth(true));
  } catch (err) {
    const message =
      err && typeof err === "object" && "message" in err && typeof (err as { message: unknown }).message === "string"
        ? (err as { message: string }).message
        : "Google Drive connection failed.";
    response.redirect(frontendRedirectAfterGoogleOAuth(false, message));
  }
};

export const handleGoogleDriveStatus = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  response.json(await getGoogleDriveStatus(user.sub));
};

export const handleGoogleDriveDisconnect = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  await disconnectGoogleDrive(user.sub);
  const { deleteWatchedFolder } = await import("../../db/scheduler/cloudSchedulerDb.js");
  await deleteWatchedFolder(user.sub, "google").catch(() => undefined);
  response.json({ connected: false });
};

export const handleListGoogleDriveShareLink = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const url =
    request.body && typeof request.body === "object" && typeof (request.body as { url?: unknown }).url === "string"
      ? (request.body as { url: string }).url.trim()
      : "";
  if (!url) {
    throw AppError(HTTP_STATUS.BAD_REQUEST, "Paste a Google Drive link.", {
      code: "GOOGLE_URL_REQUIRED",
    });
  }
  const accessToken = await getDelegatedGoogleAccessToken(user.sub);
  const result = await listDriveFilesWithAccessToken(url, accessToken);
  response.json(result);
};

export const handleDownloadConnectedGoogleDrive = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const fileId = String(request.params.fileId || "").trim();
  if (!fileId) {
    throw AppError(HTTP_STATUS.BAD_REQUEST, "Google Drive file id is required.", {
      code: "GOOGLE_FILE_ID_REQUIRED",
    });
  }
  const resourceKey =
    typeof request.query.resourceKey === "string" && request.query.resourceKey.trim()
      ? request.query.resourceKey.trim()
      : undefined;
  const accessToken = await getDelegatedGoogleAccessToken(user.sub);
  const file = await downloadDriveFileWithAccessToken(fileId, accessToken, resourceKey);
  response.setHeader("Content-Type", file.mimeType);
  response.setHeader(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
  );
  response.setHeader("X-File-Name", encodeURIComponent(file.fileName));
  response.send(file.buffer);
};
