import { Router } from "express";
import { authRouter } from "./auth/authRoutes.js";
import { batchRouter } from "./batches/batchRoutes.js";
import { documentRouter } from "./documents/documentRoutes.js";
import { extractRouter } from "./extract/extractRoutes.js";
import { googleDriveRouter } from "./google/googleDriveRoutes.js";
import { healthRouter } from "./health/healthRoutes.js";
import { oneDriveRouter } from "./onedrive/oneDriveRoutes.js";
import { schedulerRouter } from "./scheduler/schedulerRoutes.js";
import { templateRouter } from "./templates/templateRoutes.js";

export const apiRouter = Router();

apiRouter.use("/health", healthRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/documents", documentRouter);
apiRouter.use("/extract", extractRouter);
apiRouter.use("/onedrive", oneDriveRouter);
apiRouter.use("/google", googleDriveRouter);
apiRouter.use("/batches", batchRouter);
apiRouter.use("/templates", templateRouter);
apiRouter.use("/scheduler", schedulerRouter);
