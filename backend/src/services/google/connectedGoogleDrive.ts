import { getDelegatedGoogleAccessToken } from "./googleOAuth.js";
import { ALLOWED_EXTENSIONS } from "../../middleware/documentUpload.js";
import { AppError, HTTP_STATUS } from "../../utils/errors/index.js";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const GOOGLE_FOLDER = "application/vnd.google-apps.folder";
const GOOGLE_DOC = "application/vnd.google-apps.document";
const GOOGLE_SHEET = "application/vnd.google-apps.spreadsheet";
const GOOGLE_SLIDE = "application/vnd.google-apps.presentation";

const EXPORT_FOR: Record<string, { mimeType: string; extension: string }> = {
  [GOOGLE_DOC]: {
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extension: ".docx",
  },
  [GOOGLE_SHEET]: {
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: ".xlsx",
  },
  [GOOGLE_SLIDE]: {
    mimeType: "application/pdf",
    extension: ".pdf",
  },
};

const MIME_EXTENSION: Record<string, string> = {
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

export type ConnectedGoogleFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  exportMimeType?: string;
};

type DriveApiFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
};

const extensionOf = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot).toLowerCase();
};

const withExtension = (name: string, extension: string) => {
  const base = name.replace(/\.[^.]+$/, "").trim() || "drive-file";
  return extensionOf(name) === extension ? name : `${base}${extension}`;
};

const driveFetch = async (accessToken: string, path: string) => {
  const response = await fetch(`${DRIVE_API}${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });
  if (response.ok) return response;
  let message = "Google Drive request failed.";
  try {
    const payload = (await response.json()) as { error?: { message?: string } };
    message = payload.error?.message || message;
  } catch {
    /* keep default */
  }
  if (response.status === 401 || response.status === 403) {
    throw AppError(
      HTTP_STATUS.FORBIDDEN,
      "Google Drive access was denied. Reconnect Google Drive and try again.",
      { code: "GOOGLE_FORBIDDEN" },
    );
  }
  if (response.status === 404) {
    throw AppError(HTTP_STATUS.NOT_FOUND, "Google Drive item was not found.", {
      code: "GOOGLE_NOT_FOUND",
    });
  }
  throw AppError(HTTP_STATUS.BAD_GATEWAY, message, { code: "GOOGLE_REQUEST_FAILED" });
};

const toListedFile = (file: DriveApiFile): ConnectedGoogleFile | null => {
  if (!file.id || !file.name || !file.mimeType || file.mimeType === GOOGLE_FOLDER) return null;
  const exportSpec = EXPORT_FOR[file.mimeType];
  if (exportSpec) {
    return {
      id: file.id,
      name: withExtension(file.name, exportSpec.extension),
      mimeType: file.mimeType,
      size: file.size ? Number(file.size) : null,
      exportMimeType: exportSpec.mimeType,
    };
  }
  const extension = MIME_EXTENSION[file.mimeType] || extensionOf(file.name);
  if (!extension || !ALLOWED_EXTENSIONS.includes(extension)) return null;
  return {
    id: file.id,
    name: withExtension(file.name, extension),
    mimeType: file.mimeType,
    size: file.size ? Number(file.size) : null,
  };
};

/** Find an existing ExtractIQ folder in My Drive (does not create it). */
export const findExtractIQFolderGoogle = async (userId: number) => {
  const accessToken = await getDelegatedGoogleAccessToken(userId);
  const params = new URLSearchParams({
    q: "name = 'ExtractIQ' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'root' in parents",
    fields: "files(id,name,mimeType)",
    pageSize: "10",
    spaces: "drive",
  });
  const response = await driveFetch(accessToken, `/files?${params.toString()}`);
  const payload = (await response.json()) as { files?: DriveApiFile[] };
  const folder = (payload.files || []).find((row) => row.id && row.name);
  if (!folder?.id) {
    throw AppError(
      HTTP_STATUS.NOT_FOUND,
      "ExtractIQ folder not found in Google Drive. Create a folder named ExtractIQ in My Drive, then try again.",
      { code: "EXTRACTIQ_FOLDER_MISSING" },
    );
  }
  return { folderId: folder.id, folderName: folder.name || "ExtractIQ" };
};

export const listGoogleFolderFilesFlat = async (userId: number, folderId: string) => {
  const accessToken = await getDelegatedGoogleAccessToken(userId);
  const files: ConnectedGoogleFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,size)",
      pageSize: "100",
      spaces: "drive",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await driveFetch(accessToken, `/files?${params.toString()}`);
    const payload = (await response.json()) as {
      files?: DriveApiFile[];
      nextPageToken?: string;
    };
    for (const row of payload.files || []) {
      const listed = toListedFile(row);
      if (listed) files.push(listed);
    }
    pageToken = payload.nextPageToken;
  } while (pageToken);
  return files;
};

export const downloadConnectedGoogleFile = async (userId: number, fileId: string) => {
  const accessToken = await getDelegatedGoogleAccessToken(userId);
  const metaResponse = await driveFetch(
    accessToken,
    `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size`,
  );
  const meta = (await metaResponse.json()) as DriveApiFile;
  const listed = toListedFile(meta);
  if (!listed) {
    throw AppError(
      HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE,
      "That Google Drive file type is not supported for extraction.",
      { code: "GOOGLE_UNSUPPORTED" },
    );
  }
  const exportSpec = listed.exportMimeType ? EXPORT_FOR[meta.mimeType || ""] : null;
  const path = exportSpec
    ? `/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportSpec.mimeType)}`
    : `/files/${encodeURIComponent(fileId)}?alt=media`;
  const response = await driveFetch(accessToken, path);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    fileName: listed.name,
    mimeType: exportSpec?.mimeType || listed.mimeType,
    buffer,
  };
};
