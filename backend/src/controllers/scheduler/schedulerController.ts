import type { Request, Response } from "express";
import {
  cancelJob,
  getSchedulerJob,
  listSchedulerJobs,
  scheduleJob,
  type CloudSchedulerStatus,
} from "../../db/scheduler/cloudSchedulerDb.js";
import { getAuthUser } from "../../middleware/auth.middleware.js";
import { scanWatchedFolder } from "../../services/scheduler/cloudScanner.js";
import { getWatchStatusForUser, resolveConnectedWatches } from "../../services/scheduler/cloudWatch.js";
import { listWatchedFolders } from "../../db/scheduler/cloudSchedulerDb.js";
import { kickDueRunner } from "../../services/scheduler/schedulerTimers.js";
import { deleteSchedulerFile } from "../../services/scheduler/localStore.js";
import { AppError, HTTP_STATUS } from "../../utils/errors/index.js";

export const handleGetWatchStatus = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  response.json(await getWatchStatusForUser(user.sub));
};

export const handleResolveWatch = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const result = await resolveConnectedWatches(user.sub);
  response.json(result);
};

export const handleScanNow = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const watches = await listWatchedFolders(user.sub);
  if (!watches.length) {
    throw AppError(
      HTTP_STATUS.BAD_REQUEST,
      "No ExtractIQ folder is being watched. Connect a drive and resolve the ExtractIQ folder first.",
      { code: "WATCH_MISSING" },
    );
  }
  const summary = [];
  for (const watch of watches) {
    summary.push({
      provider: watch.provider,
      ...(await scanWatchedFolder(watch)),
    });
  }
  response.json({ summary });
};

export const handleListSchedulerJobs = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const status =
    typeof request.query.status === "string" && request.query.status.trim()
      ? (request.query.status.trim() as CloudSchedulerStatus)
      : undefined;
  const jobs = await listSchedulerJobs(user.sub, status);
  response.json({ jobs });
};

export const handleScheduleJob = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const jobId = String(request.params.id || "").trim();
  const body = request.body && typeof request.body === "object" ? (request.body as { scheduledAt?: unknown }) : {};
  const raw = typeof body.scheduledAt === "string" ? body.scheduledAt.trim() : "";
  if (!raw) {
    throw AppError(HTTP_STATUS.BAD_REQUEST, "Choose a schedule date and time.", {
      code: "SCHEDULE_TIME_REQUIRED",
    });
  }
  const scheduledAt = new Date(raw);
  if (Number.isNaN(scheduledAt.getTime())) {
    throw AppError(HTTP_STATUS.BAD_REQUEST, "Schedule time is invalid.", {
      code: "SCHEDULE_TIME_INVALID",
    });
  }
  if (scheduledAt.getTime() < Date.now() - 30_000) {
    throw AppError(HTTP_STATUS.BAD_REQUEST, "Schedule time must be in the future.", {
      code: "SCHEDULE_TIME_PAST",
    });
  }
  const existing = await getSchedulerJob(user.sub, jobId);
  if (!existing) {
    throw AppError(HTTP_STATUS.NOT_FOUND, "Scheduler job not found.", { code: "JOB_NOT_FOUND" });
  }
  const updated = await scheduleJob(user.sub, jobId, scheduledAt);
  if (!updated) {
    throw AppError(HTTP_STATUS.CONFLICT, "This job cannot be scheduled in its current state.", {
      code: "JOB_NOT_SCHEDULABLE",
    });
  }
  // If the time is already due (or nearly), start extraction without waiting for the poll tick.
  if (scheduledAt.getTime() <= Date.now() + 5_000) {
    kickDueRunner();
  }
  response.json({ job: updated });
};

export const handleCancelJob = async (request: Request, response: Response) => {
  const user = getAuthUser(request);
  const jobId = String(request.params.id || "").trim();
  const removed = await cancelJob(user.sub, jobId);
  if (!removed) {
    throw AppError(HTTP_STATUS.CONFLICT, "This job cannot be cancelled in its current state.", {
      code: "JOB_NOT_CANCELLABLE",
    });
  }
  if (removed.localPath) {
    await deleteSchedulerFile(removed.localPath).catch(() => undefined);
  }
  response.json({ job: removed, removed: true });
};
