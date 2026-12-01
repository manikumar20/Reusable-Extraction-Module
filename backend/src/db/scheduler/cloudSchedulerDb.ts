import { randomUUID } from "node:crypto";
import { getPool } from "../_shared/client.js";

export type CloudProvider = "onedrive" | "google";

export type CloudSchedulerStatus =
  | "detected"
  | "scheduled"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type CloudWatchedFolder = {
  id: number;
  userId: number;
  provider: CloudProvider;
  folderId: string;
  folderName: string;
  lastScanAt: string | null;
};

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
  status: CloudSchedulerStatus;
  scheduledAt: string | null;
  documentId: number | null;
  errorMessage: string | null;
  detectedAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

type WatchRow = {
  id: number;
  user_id: number;
  provider: CloudProvider;
  folder_id: string;
  folder_name: string;
  last_scan_at: Date | null;
};

type JobRow = {
  id: string;
  user_id: number;
  provider: CloudProvider;
  cloud_file_id: string;
  file_name: string;
  mime_type: string;
  folder_id: string;
  original_size_bytes: string | number | null;
  compressed_size_bytes: string | number | null;
  local_path: string | null;
  status: CloudSchedulerStatus;
  scheduled_at: Date | null;
  document_id: number | null;
  error_message: string | null;
  detected_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
};

const iso = (value: Date | null) => (value ? value.toISOString() : null);

const asNumber = (value: string | number | null) => {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const mapWatch = (row: WatchRow): CloudWatchedFolder => ({
  id: row.id,
  userId: row.user_id,
  provider: row.provider,
  folderId: row.folder_id,
  folderName: row.folder_name,
  lastScanAt: iso(row.last_scan_at),
});

const mapJob = (row: JobRow): CloudSchedulerJob => ({
  id: row.id,
  userId: row.user_id,
  provider: row.provider,
  cloudFileId: row.cloud_file_id,
  fileName: row.file_name,
  mimeType: row.mime_type,
  folderId: row.folder_id,
  originalSizeBytes: asNumber(row.original_size_bytes),
  compressedSizeBytes: asNumber(row.compressed_size_bytes),
  localPath: row.local_path,
  status: row.status,
  scheduledAt: iso(row.scheduled_at),
  documentId: row.document_id,
  errorMessage: row.error_message,
  detectedAt: row.detected_at.toISOString(),
  startedAt: iso(row.started_at),
  completedAt: iso(row.completed_at),
});

export const upsertWatchedFolder = async (input: {
  userId: number;
  provider: CloudProvider;
  folderId: string;
  folderName?: string;
}) => {
  const { rows } = await getPool().query<WatchRow>(
    `INSERT INTO cloud_watched_folders (user_id, provider, folder_id, folder_name, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id, provider) DO UPDATE SET
       folder_id = EXCLUDED.folder_id,
       folder_name = EXCLUDED.folder_name,
       updated_at = NOW()
     RETURNING id, user_id, provider, folder_id, folder_name, last_scan_at`,
    [input.userId, input.provider, input.folderId, input.folderName || "ExtractIQ"],
  );
  return mapWatch(rows[0]!);
};

export const listWatchedFolders = async (userId?: number) => {
  const { rows } = userId
    ? await getPool().query<WatchRow>(
        `SELECT id, user_id, provider, folder_id, folder_name, last_scan_at
         FROM cloud_watched_folders WHERE user_id = $1 ORDER BY provider`,
        [userId],
      )
    : await getPool().query<WatchRow>(
        `SELECT id, user_id, provider, folder_id, folder_name, last_scan_at
         FROM cloud_watched_folders ORDER BY user_id, provider`,
      );
  return rows.map(mapWatch);
};

export const getWatchedFolder = async (userId: number, provider: CloudProvider) => {
  const { rows } = await getPool().query<WatchRow>(
    `SELECT id, user_id, provider, folder_id, folder_name, last_scan_at
     FROM cloud_watched_folders WHERE user_id = $1 AND provider = $2`,
    [userId, provider],
  );
  return rows[0] ? mapWatch(rows[0]) : null;
};

export const touchWatchedFolderScan = async (userId: number, provider: CloudProvider) => {
  await getPool().query(
    `UPDATE cloud_watched_folders SET last_scan_at = NOW(), updated_at = NOW()
     WHERE user_id = $1 AND provider = $2`,
    [userId, provider],
  );
};

export const deleteWatchedFolder = async (userId: number, provider: CloudProvider) => {
  await getPool().query(`DELETE FROM cloud_watched_folders WHERE user_id = $1 AND provider = $2`, [
    userId,
    provider,
  ]);
};

export const cloudFileExists = async (provider: CloudProvider, cloudFileId: string) => {
  const { rows } = await getPool().query<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM cloud_scheduler_jobs
       WHERE provider = $1
         AND cloud_file_id = $2
         AND status <> 'cancelled'
     ) AS exists`,
    [provider, cloudFileId],
  );
  return Boolean(rows[0]?.exists);
};

/** Drop cancelled leftovers so the same cloud file can be detected again on Scan now. */
export const purgeCancelledJobs = async (userId?: number, provider?: CloudProvider) => {
  if (userId != null && provider) {
    const { rows } = await getPool().query<{ local_path: string | null }>(
      `DELETE FROM cloud_scheduler_jobs
       WHERE user_id = $1 AND provider = $2 AND status = 'cancelled'
       RETURNING local_path`,
      [userId, provider],
    );
    return rows.map((row) => row.local_path).filter((path): path is string => Boolean(path));
  }
  const { rows } = await getPool().query<{ local_path: string | null }>(
    `DELETE FROM cloud_scheduler_jobs WHERE status = 'cancelled' RETURNING local_path`,
  );
  return rows.map((row) => row.local_path).filter((path): path is string => Boolean(path));
};

export const insertDetectedJob = async (input: {
  id?: string;
  userId: number;
  provider: CloudProvider;
  cloudFileId: string;
  fileName: string;
  mimeType: string;
  folderId: string;
  originalSizeBytes: number | null;
  compressedSizeBytes: number | null;
  localPath: string;
}) => {
  const id = input.id || randomUUID();
  const { rows } = await getPool().query<JobRow>(
    `INSERT INTO cloud_scheduler_jobs (
       id, user_id, provider, cloud_file_id, file_name, mime_type, folder_id,
       original_size_bytes, compressed_size_bytes, local_path, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'detected')
     ON CONFLICT (provider, cloud_file_id) DO NOTHING
     RETURNING *`,
    [
      id,
      input.userId,
      input.provider,
      input.cloudFileId,
      input.fileName,
      input.mimeType,
      input.folderId,
      input.originalSizeBytes,
      input.compressedSizeBytes,
      input.localPath,
    ],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};

export const listSchedulerJobs = async (userId: number, status?: CloudSchedulerStatus) => {
  const { rows } = status
    ? await getPool().query<JobRow>(
        `SELECT * FROM cloud_scheduler_jobs
         WHERE user_id = $1 AND status = $2
         ORDER BY detected_at DESC`,
        [userId, status],
      )
    : await getPool().query<JobRow>(
        `SELECT * FROM cloud_scheduler_jobs
         WHERE user_id = $1
         ORDER BY detected_at DESC`,
        [userId],
      );
  return rows.map(mapJob);
};

export const getSchedulerJob = async (userId: number, jobId: string) => {
  const { rows } = await getPool().query<JobRow>(
    `SELECT * FROM cloud_scheduler_jobs WHERE user_id = $1 AND id = $2`,
    [userId, jobId],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};

export const scheduleJob = async (userId: number, jobId: string, scheduledAt: Date) => {
  const { rows } = await getPool().query<JobRow>(
    `UPDATE cloud_scheduler_jobs
     SET status = 'scheduled',
         scheduled_at = $3,
         error_message = NULL,
         updated_at = NOW()
     WHERE user_id = $1 AND id = $2 AND status IN ('detected', 'scheduled', 'failed')
     RETURNING *`,
    [userId, jobId, scheduledAt.toISOString()],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};

/**
 * Remove a task entirely so Scan now can detect the same cloud file again.
 * Completed/running jobs cannot be cancelled this way.
 */
export const cancelJob = async (userId: number, jobId: string) => {
  const { rows } = await getPool().query<JobRow>(
    `DELETE FROM cloud_scheduler_jobs
     WHERE user_id = $1
       AND id = $2
       AND status IN ('detected', 'scheduled', 'failed', 'cancelled')
     RETURNING *`,
    [userId, jobId],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};

export const listDueJobs = async (limit = 10) => {
  const { rows } = await getPool().query<JobRow>(
    `SELECT * FROM cloud_scheduler_jobs
     WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= NOW()
     ORDER BY scheduled_at ASC
     LIMIT $1`,
    [limit],
  );
  return rows.map(mapJob);
};

export const claimDueJob = async (jobId: string) => {
  const { rows } = await getPool().query<JobRow>(
    `UPDATE cloud_scheduler_jobs
     SET status = 'running', started_at = NOW(), updated_at = NOW(), error_message = NULL
     WHERE id = $1 AND status = 'scheduled'
     RETURNING *`,
    [jobId],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};

/**
 * Requeue interrupted "running" jobs so they can be claimed again.
 * - forceAll: after process restart (no in-flight workers survive)
 * - otherwise: only jobs stuck longer than staleSeconds
 */
export const requeueInterruptedJobs = async (options?: {
  forceAll?: boolean;
  staleSeconds?: number;
}) => {
  const forceAll = Boolean(options?.forceAll);
  const staleSeconds = Math.max(60, options?.staleSeconds ?? 20 * 60);
  const { rows } = forceAll
    ? await getPool().query<{ id: string }>(
        `UPDATE cloud_scheduler_jobs
         SET status = 'scheduled',
             started_at = NULL,
             updated_at = NOW(),
             error_message = NULL
         WHERE status = 'running'
         RETURNING id`,
      )
    : await getPool().query<{ id: string }>(
        `UPDATE cloud_scheduler_jobs
         SET status = 'scheduled',
             started_at = NULL,
             updated_at = NOW(),
             error_message = NULL
         WHERE status = 'running'
           AND (started_at IS NULL OR started_at < NOW() - make_interval(secs => $1))
         RETURNING id`,
        [staleSeconds],
      );
  return rows.map((row) => row.id);
};

export const completeJob = async (jobId: string, documentId: number) => {
  const { rows } = await getPool().query<JobRow>(
    `UPDATE cloud_scheduler_jobs
     SET status = 'completed',
         document_id = $2,
         completed_at = NOW(),
         updated_at = NOW(),
         error_message = NULL,
         local_path = NULL
     WHERE id = $1
     RETURNING *`,
    [jobId, documentId],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};

export const failJob = async (jobId: string, message: string) => {
  const { rows } = await getPool().query<JobRow>(
    `UPDATE cloud_scheduler_jobs
     SET status = 'failed',
         error_message = $2,
         completed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [jobId, message.slice(0, 1000)],
  );
  return rows[0] ? mapJob(rows[0]) : null;
};
