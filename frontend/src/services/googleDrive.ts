import { getAccessToken } from "@/auth/session";
import { apiUrl } from "@/services/client";
import type { DriveListedFile } from "@/types";

type GoogleDriveStatus =
  | { connected: false }
  | { connected: true; accountEmail: string; accountName: string; expiresAt: string };

const authHeaders = (json = false): HeadersInit => {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (json) headers["Content-Type"] = "application/json";
  const token = getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
};

const readError = async (response: Response) => {
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    return body.error?.message || `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
};

export const getGoogleDriveStatus = async () => {
  const response = await fetch(apiUrl("/google/status"), { headers: authHeaders() });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as GoogleDriveStatus;
};

export const getGoogleDriveAuthUrl = async () => {
  const response = await fetch(apiUrl("/google/auth-url"), { headers: authHeaders() });
  if (!response.ok) throw new Error(await readError(response));
  const payload = (await response.json()) as { url?: string };
  if (!payload.url) throw new Error("Google Drive connect URL was missing.");
  return payload.url;
};

export const disconnectGoogleDrive = async () => {
  const response = await fetch(apiUrl("/google/disconnect"), {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error(await readError(response));
};

/** List files from a pasted Google Drive link using the connected Google account. */
export const listGoogleDriveShareLink = async (url: string) => {
  const response = await fetch(apiUrl("/google/share/list"), {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify({ url }),
  });
  if (!response.ok) throw new Error(await readError(response));
  const payload = (await response.json()) as { files?: DriveListedFile[] };
  if (!payload.files?.length) throw new Error("No files found in that Google Drive link.");
  return payload.files;
};

export const downloadConnectedGoogleDriveFile = async (file: DriveListedFile) => {
  const params = new URLSearchParams();
  if (file.resourceKey) params.set("resourceKey", file.resourceKey);
  const query = params.toString();
  const response = await fetch(
    apiUrl(`/google/files/${encodeURIComponent(file.id)}${query ? `?${query}` : ""}`),
    { headers: authHeaders() },
  );
  if (!response.ok) throw new Error(await readError(response));
  const blob = await response.blob();
  const headerName = response.headers.get("X-File-Name");
  const name = headerName ? decodeURIComponent(headerName) : file.name;
  return new File([blob], name, { type: blob.type || file.mimeType || "application/octet-stream" });
};
