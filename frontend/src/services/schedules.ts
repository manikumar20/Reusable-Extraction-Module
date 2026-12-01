import { getAccessToken } from "@/auth/session";
import { apiUrl } from "@/services/client";

export type CloudProvider = "onedrive" | "google";

export type SchedulerJobStatus =
  | "detected"
  | "scheduled"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type CloudSchedulerJob = {
  id: string;
  userId: number;
  provider: CloudProvider;
  cloudFileId: string;
  fileName: string;
  mimeType: string;
  folderId: string;
  originalSizeBytes: number | null;
  compressedSizeBytes: number | null;
  localPath: string | null;
  status: SchedulerJobStatus;
  scheduledAt: string | null;
  documentId: number | null;
  errorMessage: string | null;
  detectedAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

export type CloudWatchedFolder = {
  id: number;
  userId: number;
  provider: CloudProvider;
  folderId: string;
  folderName: string;
  lastScanAt: string | null;
};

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

export const getSchedulerWatch = async () => {
  const response = await fetch(apiUrl("/scheduler/watch"), { headers: authHeaders() });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as {
    watches: CloudWatchedFolder[];
    onedrive: CloudWatchedFolder | null;
    google: CloudWatchedFolder | null;
  };
};

export const resolveSchedulerWatch = async () => {
  const response = await fetch(apiUrl("/scheduler/watch/resolve"), {
    method: "POST",
    headers: authHeaders(true),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as {
    watches: CloudWatchedFolder[];
    errors: { provider: CloudProvider; message: string }[];
  };
};

export const scanSchedulerNow = async () => {
  const response = await fetch(apiUrl("/scheduler/scan"), {
    method: "POST",
    headers: authHeaders(true),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as {
    summary: { provider: CloudProvider; registered: number; skipped: number; total: number }[];
  };
};

export const listSchedulerJobs = async (status?: SchedulerJobStatus) => {
  const params = status ? `?status=${encodeURIComponent(status)}` : "";
  const response = await fetch(apiUrl(`/scheduler/jobs${params}`), { headers: authHeaders() });
  if (!response.ok) throw new Error(await readError(response));
  const payload = (await response.json()) as { jobs?: CloudSchedulerJob[] };
  return payload.jobs ?? [];
};

export const scheduleCloudJob = async (id: string, scheduledAt: string) => {
  const response = await fetch(apiUrl(`/scheduler/jobs/${encodeURIComponent(id)}`), {
    method: "PATCH",
    headers: authHeaders(true),
    body: JSON.stringify({ scheduledAt }),
  });
  if (!response.ok) throw new Error(await readError(response));
  const payload = (await response.json()) as { job: CloudSchedulerJob };
  return payload.job;
};

export const cancelCloudJob = async (id: string) => {
  const response = await fetch(apiUrl(`/scheduler/jobs/${encodeURIComponent(id)}/cancel`), {
    method: "POST",
    headers: authHeaders(true),
  });
  if (!response.ok) throw new Error(await readError(response));
  const payload = (await response.json()) as { job: CloudSchedulerJob };
  return payload.job;
};
