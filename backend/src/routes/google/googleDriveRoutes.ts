import { Router } from "express";
import {
  handleDownloadConnectedGoogleDrive,
  handleGoogleDriveAuthUrl,
  handleGoogleDriveCallback,
  handleGoogleDriveDisconnect,
  handleGoogleDriveStatus,
  handleListGoogleDriveShareLink,
} from "../../controllers/google/googleDriveController.js";
import { asyncHandler } from "../../middleware/asyncHandler.js";
import { requireAuth } from "../../middleware/auth.middleware.js";

export const googleDriveRouter = Router();

/** Google redirects here without our JWT — do not require auth. */
googleDriveRouter.get("/callback", asyncHandler(handleGoogleDriveCallback));

googleDriveRouter.get("/auth-url", requireAuth, asyncHandler(handleGoogleDriveAuthUrl));
googleDriveRouter.get("/status", requireAuth, asyncHandler(handleGoogleDriveStatus));
googleDriveRouter.delete("/disconnect", requireAuth, asyncHandler(handleGoogleDriveDisconnect));
googleDriveRouter.post("/share/list", requireAuth, asyncHandler(handleListGoogleDriveShareLink));
googleDriveRouter.get("/files/:fileId", requireAuth, asyncHandler(handleDownloadConnectedGoogleDrive));
