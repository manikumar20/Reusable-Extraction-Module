import { Router } from "express";
import {
  handleCancelJob,
  handleGetWatchStatus,
  handleListSchedulerJobs,
  handleResolveWatch,
  handleScanNow,
  handleScheduleJob,
} from "../../controllers/scheduler/schedulerController.js";
import { asyncHandler } from "../../middleware/asyncHandler.js";
import { requireAuth } from "../../middleware/auth.middleware.js";

export const schedulerRouter = Router();

schedulerRouter.use(requireAuth);

schedulerRouter.get("/watch", asyncHandler(handleGetWatchStatus));
schedulerRouter.post("/watch/resolve", asyncHandler(handleResolveWatch));
schedulerRouter.post("/scan", asyncHandler(handleScanNow));
schedulerRouter.get("/jobs", asyncHandler(handleListSchedulerJobs));
schedulerRouter.patch("/jobs/:id", asyncHandler(handleScheduleJob));
schedulerRouter.post("/jobs/:id/cancel", asyncHandler(handleCancelJob));
