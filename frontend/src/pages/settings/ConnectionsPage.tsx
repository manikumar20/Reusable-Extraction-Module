import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PATHS } from "@/constants/paths";
import {
  disconnectGoogleDrive as apiDisconnectGoogleDrive,
  getGoogleDriveAuthUrl,
  getGoogleDriveStatus,
} from "@/services/googleDrive";
import {
  disconnectOneDrive as apiDisconnectOneDrive,
  getOneDriveAuthUrl,
  getOneDriveStatus,
} from "@/services/onedrive";
import { resolveSchedulerWatch } from "@/services/schedules";

export const ConnectionsPage = () => {
  const navigate = useNavigate();
  const [oneDriveConnected, setOneDriveConnected] = useState(false);
  const [oneDriveAccount, setOneDriveAccount] = useState("");
  const [oneDriveBusy, setOneDriveBusy] = useState(false);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [googleAccount, setGoogleAccount] = useState("");
  const [googleBusy, setGoogleBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    document.title = "Configurations · Settings · ExtractIQ";
  }, []);

  const refreshOneDriveStatus = useCallback(async () => {
    try {
      const status = await getOneDriveStatus();
      if (status.connected) {
        setOneDriveConnected(true);
        setOneDriveAccount(status.accountEmail || status.accountName || "");
      } else {
        setOneDriveConnected(false);
        setOneDriveAccount("");
      }
    } catch {
      setOneDriveConnected(false);
      setOneDriveAccount("");
    }
  }, []);

  const refreshGoogleStatus = useCallback(async () => {
    try {
      const status = await getGoogleDriveStatus();
      if (status.connected) {
        setGoogleConnected(true);
        setGoogleAccount(status.accountEmail || status.accountName || "");
      } else {
        setGoogleConnected(false);
        setGoogleAccount("");
      }
    } catch {
      setGoogleConnected(false);
      setGoogleAccount("");
    }
  }, []);

  const resolveExtractIQWatch = useCallback(async () => {
    try {
      const result = await resolveSchedulerWatch();
      if (result.errors.length) {
        setError(result.errors.map((row) => row.message).join(" "));
        setMessage("");
        return;
      }
      if (result.watches.length) {
        setMessage(
          `Watching ExtractIQ on ${result.watches.map((row) => row.provider).join(" and ")}. New files will appear in Tasks.`,
        );
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not find ExtractIQ folder. Create it in your drive root, then reconnect.",
      );
    }
  }, []);

  useEffect(() => {
    void refreshOneDriveStatus();
    void refreshGoogleStatus();
  }, [refreshOneDriveStatus, refreshGoogleStatus]);

  useEffect(() => {
    if (oneDriveConnected || googleConnected) {
      void resolveExtractIQWatch();
    }
  }, [oneDriveConnected, googleConnected, resolveExtractIQWatch]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oneDriveFlag = params.get("onedrive");
    const googleFlag = params.get("google");
    if (!oneDriveFlag && !googleFlag) return;

    const connected = oneDriveFlag === "connected" || googleFlag === "connected";
    const failed = oneDriveFlag === "error" || googleFlag === "error";
    const failMessage =
      params.get("onedriveMessage") ||
      params.get("googleMessage") ||
      (oneDriveFlag === "error" ? "OneDrive connection failed." : "Google Drive connection failed.");

    params.delete("onedrive");
    params.delete("onedriveMessage");
    params.delete("google");
    params.delete("googleMessage");
    const cleaned = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", cleaned);

    if (connected) {
      void (async () => {
        await refreshOneDriveStatus();
        await refreshGoogleStatus();
        await resolveExtractIQWatch();
        navigate(PATHS.HOME, { replace: true });
      })();
      return;
    }

    if (failed) {
      setMessage("");
      setError(failMessage);
    }
  }, [navigate, refreshOneDriveStatus, refreshGoogleStatus, resolveExtractIQWatch]);

  const connectOneDrive = async () => {
    setError("");
    setMessage("");
    setOneDriveBusy(true);
    try {
      const url = await getOneDriveAuthUrl();
      window.location.assign(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not start OneDrive sign-in.");
      setOneDriveBusy(false);
    }
  };

  const disconnectOneDrive = async () => {
    setError("");
    setMessage("");
    setOneDriveBusy(true);
    try {
      await apiDisconnectOneDrive();
      setOneDriveConnected(false);
      setOneDriveAccount("");
      setMessage("OneDrive disconnected.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not disconnect OneDrive.");
    } finally {
      setOneDriveBusy(false);
    }
  };

  const connectGoogleDrive = async () => {
    setError("");
    setMessage("");
    setGoogleBusy(true);
    try {
      const url = await getGoogleDriveAuthUrl();
      window.location.assign(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not start Google Drive sign-in.");
      setGoogleBusy(false);
    }
  };

  const disconnectGoogleDrive = async () => {
    setError("");
    setMessage("");
    setGoogleBusy(true);
    try {
      await apiDisconnectGoogleDrive();
      setGoogleConnected(false);
      setGoogleAccount("");
      setMessage("Google Drive disconnected.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not disconnect Google Drive.");
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <div className="connections-page">
      <header className="connections-head">
        <h2>Configurations</h2>
        <p>Connect cloud accounts here. Paste links and fetch files from Extract and Ingest.</p>
      </header>

      {message ? (
        <p className="connections-banner ok" role="status">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="connections-banner error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="connections-grid">
        <section className="connections-card">
          <div className="connections-card-head">
            <span className="ingest-source-mark onedrive" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M8.2 17.2h8.4a3.4 3.4 0 0 0 .3-6.8 4.4 4.4 0 0 0-8.4-1.2 3.1 3.1 0 0 0-.3 8Z" />
              </svg>
            </span>
            <div>
              <strong>OneDrive</strong>
              {oneDriveConnected ? (
                <p className="ingest-account">
                  <span className="ingest-account-dot" aria-hidden="true" />
                  <span>{oneDriveAccount || "Connected"}</span>
                </p>
              ) : (
                <p>Connect a Microsoft account to import shared files.</p>
              )}
            </div>
          </div>

          {oneDriveConnected ? (
            <>
              <button
                type="button"
                className="app-btn-ghost"
                disabled={oneDriveBusy}
                onClick={() => void disconnectOneDrive()}
              >
                Disconnect
              </button>
              <p className="connections-caption">Connected. Fetch files from Extract and Ingest.</p>
            </>
          ) : (
            <>
              <button
                type="button"
                className="app-btn-primary"
                disabled={oneDriveBusy}
                onClick={() => void connectOneDrive()}
              >
                {oneDriveBusy ? "Opening Microsoft…" : "Connect OneDrive"}
              </button>
              <p className="connections-caption">You will be asked to sign in with Microsoft.</p>
            </>
          )}
        </section>

        <section className="connections-card">
          <div className="connections-card-head">
            <span className="ingest-source-mark drive" aria-hidden="true">
              <svg viewBox="0 0 87.3 78">
                <path fill="#0066da" d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3L27.5 53H0c0 1.55.4 3.1 1.2 4.5z" />
                <path fill="#00ac47" d="M43.65 25 29.9 1.2c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44c-.8 1.4-1.2 2.95-1.2 4.5h27.5z" />
                <path fill="#ea4335" d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H59.8l5.85 11.5z" />
                <path fill="#00832d" d="M43.65 25 57.4 1.2C56.05.4 54.5 0 52.9 0H34.4c-1.6 0-3.15.45-4.5 1.2z" />
                <path fill="#2684fc" d="M59.8 53H27.5L13.75 76.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" />
                <path fill="#ffba00" d="M73.4 26.5 60.7 4.5c-.8-1.4-1.95-2.5-3.3-3.3L43.65 25l16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" />
              </svg>
            </span>
            <div>
              <strong>Google Drive</strong>
              {googleConnected ? (
                <p className="ingest-account">
                  <span className="ingest-account-dot" aria-hidden="true" />
                  <span>{googleAccount || "Connected"}</span>
                </p>
              ) : (
                <p>Connect a Google account to import shared files.</p>
              )}
            </div>
          </div>

          {googleConnected ? (
            <>
              <button
                type="button"
                className="app-btn-ghost"
                disabled={googleBusy}
                onClick={() => void disconnectGoogleDrive()}
              >
                Disconnect
              </button>
              <p className="connections-caption">Connected. Fetch files from Extract and Ingest.</p>
            </>
          ) : (
            <>
              <button
                type="button"
                className="app-btn-primary"
                disabled={googleBusy}
                onClick={() => void connectGoogleDrive()}
              >
                {googleBusy ? "Opening Google…" : "Connect Google Drive"}
              </button>
              <p className="connections-caption">You will be asked to sign in with Google.</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
