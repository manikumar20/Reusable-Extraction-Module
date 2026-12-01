import axios from "axios";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import {
  deleteGoogleDriveConnection,
  getGoogleDriveConnection,
  upsertGoogleDriveConnection,
} from "../../db/google/googleDriveConnectionDb.js";
import { AppError, HTTP_STATUS } from "../../utils/errors/index.js";

const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/drive.readonly",
].join(" ");

type OAuthState = {
  uid: number;
  nonce: string;
};

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

const requireGoogleOAuthConfig = () => {
  if (!env.googleClientId || !env.googleClientSecret) {
    throw AppError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "Google Drive connect is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to config/.env.",
      { code: "GOOGLE_OAUTH_NOT_CONFIGURED" },
    );
  }
};

export const buildGoogleDriveAuthUrl = (userId: number) => {
  requireGoogleOAuthConfig();
  const state = jwt.sign(
    { uid: userId, nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}` } satisfies OAuthState,
    env.jwtSecret,
    { expiresIn: "15m" },
  );
  const params = new URLSearchParams({
    client_id: env.googleClientId,
    response_type: "code",
    redirect_uri: env.googleRedirectUri,
    scope: SCOPES,
    state,
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "true",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
};

const parseState = (state: string): number => {
  try {
    const payload = jwt.verify(state, env.jwtSecret) as OAuthState;
    if (!Number.isInteger(payload.uid) || payload.uid < 1) {
      throw new Error("bad uid");
    }
    return payload.uid;
  } catch {
    throw AppError(HTTP_STATUS.BAD_REQUEST, "Google sign-in expired. Start Connect Google Drive again.", {
      code: "GOOGLE_OAUTH_STATE_INVALID",
    });
  }
};

const exchangeToken = async (body: URLSearchParams) => {
  requireGoogleOAuthConfig();
  body.set("client_id", env.googleClientId);
  body.set("client_secret", env.googleClientSecret);
  let response;
  try {
    response = await axios.post<TokenResponse>("https://oauth2.googleapis.com/token", body.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      timeout: 20_000,
      validateStatus: () => true,
    });
  } catch {
    throw AppError(HTTP_STATUS.BAD_GATEWAY, "Google authentication did not respond. Try again.", {
      code: "GOOGLE_AUTH_UNREACHABLE",
    });
  }
  if (response.status >= 400 || !response.data.access_token) {
    const description = response.data.error_description || response.data.error || "";
    throw AppError(
      HTTP_STATUS.BAD_GATEWAY,
      description
        ? `Google sign-in failed: ${description}`
        : "Google sign-in failed. Confirm redirect URI and Drive API OAuth client.",
      { code: "GOOGLE_OAUTH_FAILED" },
    );
  }
  return response.data;
};

const fetchProfile = async (accessToken: string) => {
  try {
    const response = await axios.get<{ email?: string; name?: string }>(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        timeout: 15_000,
      },
    );
    return {
      email: response.data.email || "",
      name: response.data.name || "",
    };
  } catch {
    return { email: "", name: "" };
  }
};

export const completeGoogleDriveOAuth = async (code: string, state: string) => {
  const userId = parseState(state);
  const token = await exchangeToken(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: env.googleRedirectUri,
    }),
  );
  const profile = await fetchProfile(token.access_token!);
  const expiresAt = new Date(Date.now() + Math.max(60, Number(token.expires_in) || 3600) * 1000);
  await upsertGoogleDriveConnection({
    userId,
    accountEmail: profile.email,
    accountName: profile.name,
    accessToken: token.access_token!,
    refreshToken: token.refresh_token || "",
    expiresAt,
    scope: token.scope || SCOPES,
  });
  return { userId, email: profile.email, name: profile.name };
};

export const getGoogleDriveStatus = async (userId: number) => {
  const row = await getGoogleDriveConnection(userId);
  if (!row) return { connected: false as const };
  return {
    connected: true as const,
    accountEmail: row.account_email,
    accountName: row.account_name,
    expiresAt: row.expires_at.toISOString(),
  };
};

export const disconnectGoogleDrive = async (userId: number) => {
  await deleteGoogleDriveConnection(userId);
};

/** Returns a valid delegated access token for the signed-in ExtractIQ user. */
export const getDelegatedGoogleAccessToken = async (userId: number) => {
  const row = await getGoogleDriveConnection(userId);
  if (!row) {
    throw AppError(
      HTTP_STATUS.UNAUTHORIZED,
      "Google Drive is not connected. Click Connect Google Drive and sign in with Google.",
      { code: "GOOGLE_NOT_CONNECTED" },
    );
  }

  if (row.expires_at.getTime() > Date.now() + 60_000) {
    return row.access_token;
  }

  if (!row.refresh_token) {
    await deleteGoogleDriveConnection(userId);
    throw AppError(
      HTTP_STATUS.UNAUTHORIZED,
      "Google Drive session expired. Connect Google Drive again.",
      { code: "GOOGLE_REAUTH_REQUIRED" },
    );
  }

  const token = await exchangeToken(
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: row.refresh_token,
    }),
  );
  const expiresAt = new Date(Date.now() + Math.max(60, Number(token.expires_in) || 3600) * 1000);
  await upsertGoogleDriveConnection({
    userId,
    accountEmail: row.account_email,
    accountName: row.account_name,
    accessToken: token.access_token!,
    refreshToken: token.refresh_token || row.refresh_token,
    expiresAt,
    scope: token.scope || row.scope,
  });
  return token.access_token!;
};

export const frontendRedirectAfterGoogleOAuth = (ok: boolean, message?: string) => {
  const base = env.googleFrontendRedirect.replace(/\/$/, "") || "http://127.0.0.1:5173";
  const url = new URL(base.includes("://") ? base : `http://${base}`);
  url.searchParams.set("google", ok ? "connected" : "error");
  if (message) url.searchParams.set("googleMessage", message.slice(0, 180));
  return url.toString();
};
