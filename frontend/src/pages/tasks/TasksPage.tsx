import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderSearch, RefreshCw } from "lucide-react";

/** Google Drive colour logo — inline SVG so no extra dependency. */
const GoogleDriveIcon = () => (
  <svg viewBox="0 0 87.3 78" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8H.1c0 1.55.4 3.1 1.2 4.5z" fill="#0066da"/>
    <path d="M43.65 25 29.9 1.2C28.55 2 27.4 3.1 26.6 4.5L1.3 48.5A9 9 0 0 0 .1 53h27.5z" fill="#00ac47"/>
    <path d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H60.1l5.85 11.95z" fill="#ea4335"/>
    <path d="M43.65 25 57.4 1.2C56.05.4 54.5 0 52.9 0H34.4c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d"/>
    <path d="M60.1 53H27.6L13.85 76.8c1.35.8 2.9 1.2 4.5 1.2h50.6c1.6 0 3.15-.4 4.5-1.2z" fill="#2684fc"/>
    <path d="M73.4 26.5 60.5 4.5C59.7 3.1 58.55 2 57.2 1.2L43.65 25l16.45 28H86.9c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00"/>
  </svg>
);

/** OneDrive logo — inline SVG. */
const OneDriveIcon = () => (
  <svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M28.9 20.4A13.5 13.5 0 0 0 16.5 12C10.2 12 5 17.1 5 23.5c0 .5 0 1 .1 1.4A10.5 10.5 0 0 0 10.5 44h26a7.5 7.5 0 0 0 1.5-14.8 13.5 13.5 0 0 0-9.1-8.8z" fill="#0364b8"/>
    <path d="M36.5 44h-26a10.5 10.5 0 0 1-5.4-19.1A13.5 13.5 0 0 1 28.9 20.4a13.5 13.5 0 0 1 9.1 8.8A7.5 7.5 0 0 1 36.5 44z" fill="#0078d4"/>
  </svg>
);
import {
  cancelCloudJob,
  getSchedulerWatch,
  listSchedulerJobs,
  resolveSchedulerWatch,
  scanSchedulerNow,
  scheduleCloudJob,
  type CloudSchedulerJob,
  type CloudWatchedFolder,
  type SchedulerJobStatus,
} from "@/services/schedules";

type StatusFilter = "all" | "awaiting" | "scheduled" | "done";

type TaskToast = {
  id: number;
  tone: "ok" | "error";
  text: string;
};

const TOAST_MS = 3_000;

const formatWhen = (value: string | null) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

const providerLabel = (value: CloudSchedulerJob["provider"]) =>
  value === "onedrive" ? "OneDrive" : "Google Drive";

const statusMeta = (value: CloudSchedulerJob["status"]) => {
  if (value === "detected") return { label: "Awaiting", tone: "awaiting" };
  if (value === "scheduled") return { label: "Scheduled", tone: "scheduled" };
  if (value === "running") return { label: "Running", tone: "running" };
  if (value === "completed") return { label: "Completed", tone: "done" };
  if (value === "failed") return { label: "Failed", tone: "failed" };
  return { label: "Cancelled", tone: "cancelled" };
};

const toLocalInputValue = (iso?: string | null) => {
  const date = iso ? new Date(iso) : new Date(Date.now() + 60 * 60 * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const parseLocalInput = (value: string) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatChipDate = (value: string) => {
  const date = parseLocalInput(value);
  if (!date) return "Pick a date";
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
};

const formatChipTime = (value: string) => {
  const date = parseLocalInput(value);
  if (!date) return "--:--";
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
};

type DateTimeChipProps = {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  compact?: boolean;
};

const DateTimeChip = ({ value, onChange, ariaLabel, compact }: DateTimeChipProps) => (
  <label className={`tasks-dt-chip${compact ? " compact" : ""}${value ? "" : " empty"}`}>
    <span className="tasks-dt-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <rect x="3" y="5" width="18" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
        <path d="M8 3v4M16 3v4M3 10h18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </span>
    <span className="tasks-dt-date">{formatChipDate(value)}</span>
    <span className="tasks-dt-time">{formatChipTime(value)}</span>
    <input
      className="tasks-dt-input"
      type="datetime-local"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label={ariaLabel}
    />
  </label>
);

const matchesFilter = (job: CloudSchedulerJob, filter: StatusFilter) => {
  if (filter === "all") return true;
  if (filter === "awaiting") return job.status === "detected" || job.status === "failed";
  if (filter === "scheduled") return job.status === "scheduled" || job.status === "running";
  return job.status === "completed" || job.status === "cancelled";
};

const canActOn = (job: CloudSchedulerJob) =>
  job.status === "detected" || job.status === "scheduled" || job.status === "failed";

export const TasksPage = () => {
  const [jobs, setJobs] = useState<CloudSchedulerJob[]>([]);
  const [watches, setWatches] = useState<CloudWatchedFolder[]>([]);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toasts, setToasts] = useState<TaskToast[]>([]);
  const [draftTimes, setDraftTimes] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkTime, setBulkTime] = useState(() => toLocalInputValue());
  const [failedDetail, setFailedDetail] = useState<CloudSchedulerJob | null>(null);
  const toastIdRef = useRef(0);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback(
    (tone: TaskToast["tone"], text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const id = ++toastIdRef.current;
      setToasts((current) => [...current.slice(-2), { id, tone, text: trimmed }]);
      const timer = window.setTimeout(() => dismissToast(id), TOAST_MS);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  const refresh = useCallback(async () => {
    const [jobRows, watchStatus] = await Promise.all([listSchedulerJobs(), getSchedulerWatch()]);
    setJobs(jobRows);
    setWatches(watchStatus.watches);
    setDraftTimes((current) => {
      const next = { ...current };
      for (const job of jobRows) {
        if (!next[job.id]) next[job.id] = toLocalInputValue(job.scheduledAt);
      }
      return next;
    });
    setSelected((current) => {
      const ids = new Set(jobRows.map((job) => job.id));
      return new Set([...current].filter((id) => ids.has(id)));
    });
  }, []);

  useEffect(() => {
    document.title = "Tasks · ExtractIQ";
  }, []);

  useEffect(() => {
    if (!failedDetail) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFailedDetail(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [failedDetail]);

  useEffect(() => {
    return () => {
      for (const timer of toastTimersRef.current.values()) window.clearTimeout(timer);
      toastTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        await refresh();
      } catch (reason) {
        if (!cancelled) {
          pushToast(
            "error",
            reason instanceof Error ? reason.message : "Tasks could not be loaded.",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [refresh, pushToast]);

  // Poll faster while jobs are queued or running so status updates promptly.
  useEffect(() => {
    const active = jobs.some((job) => job.status === "scheduled" || job.status === "running");
    const intervalMs = active ? 5_000 : 20_000;
    const timer = window.setInterval(() => {
      void refresh().catch(() => undefined);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [jobs, refresh]);

  const counts = useMemo(() => {
    const awaiting = jobs.filter((job) => job.status === "detected" || job.status === "failed").length;
    const scheduled = jobs.filter((job) => job.status === "scheduled" || job.status === "running").length;
    const done = jobs.filter((job) => job.status === "completed" || job.status === "cancelled").length;
    return { awaiting, scheduled, done, total: jobs.length };
  }, [jobs]);

  const visible = useMemo(() => jobs.filter((job) => matchesFilter(job, filter)), [jobs, filter]);

  const selectableIds = useMemo(
    () => visible.filter(canActOn).map((job) => job.id),
    [visible],
  );

  const allSelectableChecked =
    selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));

  const selectedCount = useMemo(
    () => [...selected].filter((id) => visible.some((job) => job.id === id)).length,
    [selected, visible],
  );

  const lastScanAt = useMemo(() => {
    const times = watches
      .map((watch) => watch.lastScanAt)
      .filter((value): value is string => Boolean(value))
      .map((value) => new Date(value).getTime())
      .filter((value) => !Number.isNaN(value));
    if (!times.length) return null;
    return new Date(Math.max(...times)).toISOString();
  }, [watches]);

  const toggleAll = () => {
    setSelected((current) => {
      if (allSelectableChecked) {
        const next = new Set(current);
        for (const id of selectableIds) next.delete(id);
        return next;
      }
      return new Set([...current, ...selectableIds]);
    });
  };

  const toggleOne = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const onResolve = async () => {
    setBusy(true);
    try {
      const result = await resolveSchedulerWatch();
      await refresh();
      if (result.errors.length) {
        pushToast("error", result.errors.map((row) => row.message).join(" "));
      } else if (!result.watches.length) {
        pushToast(
          "error",
          "Connect OneDrive or Google Drive in Settings, and create an ExtractIQ folder in the drive root.",
        );
      } else {
        pushToast(
          "ok",
          `Watching ${result.watches
            .map((row) => `${row.folderName} (${providerLabel(row.provider)})`)
            .join(", ")}.`,
        );
      }
    } catch (reason) {
      pushToast(
        "error",
        reason instanceof Error ? reason.message : "Could not resolve ExtractIQ folder.",
      );
    } finally {
      setBusy(false);
    }
  };

  const onScan = async () => {
    setBusy(true);
    try {
      const result = await scanSchedulerNow();
      await refresh();
      const registered = result.summary.reduce((sum, row) => sum + row.registered, 0);
      pushToast(
        "ok",
        registered
          ? `${registered} new file${registered === 1 ? "" : "s"} ready to schedule.`
          : "Scan finished. No new files were found.",
      );
      if (registered) setFilter("awaiting");
    } catch (reason) {
      pushToast("error", reason instanceof Error ? reason.message : "Scan failed.");
    } finally {
      setBusy(false);
    }
  };

  const onSchedule = async (job: CloudSchedulerJob) => {
    const value = draftTimes[job.id];
    if (!value) {
      pushToast("error", "Choose a date and time for this file.");
      return;
    }
    setBusy(true);
    try {
      await scheduleCloudJob(job.id, new Date(value).toISOString());
      await refresh();
      pushToast("ok", `Scheduled ${job.fileName}.`);
    } catch (reason) {
      pushToast("error", reason instanceof Error ? reason.message : "Could not schedule file.");
    } finally {
      setBusy(false);
    }
  };

  const onCancel = async (job: CloudSchedulerJob) => {
    setBusy(true);
    try {
      await cancelCloudJob(job.id);
      await refresh();
      setSelected((current) => {
        const next = new Set(current);
        next.delete(job.id);
        return next;
      });
      pushToast("ok", `Removed ${job.fileName} from tasks.`);
    } catch (reason) {
      pushToast("error", reason instanceof Error ? reason.message : "Could not cancel task.");
    } finally {
      setBusy(false);
    }
  };

  const onScheduleSelected = async () => {
    const targets = visible.filter((job) => selected.has(job.id) && canActOn(job));
    if (!targets.length) {
      pushToast("error", "Select at least one file to schedule.");
      return;
    }
    if (!bulkTime) {
      pushToast("error", "Choose a date and time for the selected files.");
      return;
    }
    setBusy(true);
    try {
      const iso = new Date(bulkTime).toISOString();
      for (const job of targets) {
        await scheduleCloudJob(job.id, iso);
      }
      await refresh();
      setDraftTimes((current) => {
        const next = { ...current };
        for (const job of targets) next[job.id] = bulkTime;
        return next;
      });
      pushToast(
        "ok",
        `Scheduled ${targets.length} file${targets.length === 1 ? "" : "s"}.`,
      );
      setSelected(new Set());
    } catch (reason) {
      pushToast(
        "error",
        reason instanceof Error ? reason.message : "Could not schedule selected files.",
      );
    } finally {
      setBusy(false);
    }
  };

  const onCancelSelected = async () => {
    const targets = visible.filter((job) => selected.has(job.id) && canActOn(job));
    if (!targets.length) {
      pushToast("error", "Select at least one file to cancel.");
      return;
    }
    setBusy(true);
    try {
      for (const job of targets) {
        await cancelCloudJob(job.id);
      }
      await refresh();
      pushToast(
        "ok",
        `Removed ${targets.length} file${targets.length === 1 ? "" : "s"} from tasks.`,
      );
      setSelected(new Set());
    } catch (reason) {
      pushToast(
        "error",
        reason instanceof Error ? reason.message : "Could not cancel selected files.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="tasks-page">
      <header className="tasks-head">
        <div className="tasks-head-copy">
          <h1>Tasks</h1>
          <p>Files detected from your ExtractIQ cloud folder. Nothing runs until you schedule it.</p>
          <div className="tasks-meta">
            <div className="tasks-badges">
              {watches.length ? (
                watches.map((watch) => (
                  <span key={`${watch.provider}-${watch.folderId}`} className="tasks-badge">
                    <span className="tasks-badge-icon" aria-hidden="true">
                      {watch.provider === "google" ? <GoogleDriveIcon /> : <OneDriveIcon />}
                    </span>
                    {providerLabel(watch.provider)} · Connected
                  </span>
                ))
              ) : (
                <span className="tasks-badge muted">
                  No ExtractIQ folder linked
                </span>
              )}
            </div>
            <p className="tasks-last-scan">
              {lastScanAt ? `Last scan ${formatWhen(lastScanAt)}` : "Not scanned yet"}
            </p>
          </div>
        </div>
        <div className="tasks-head-actions">
          <button type="button" className="app-btn-ghost" disabled={busy} onClick={() => void onResolve()}>
            <FolderSearch aria-hidden="true" />
            Find folder
          </button>
          <button type="button" className="app-btn-primary" disabled={busy} onClick={() => void onScan()}>
            <RefreshCw aria-hidden="true" />
            Scan now
          </button>
        </div>
      </header>

      <div className="tasks-bulk">
        <div className="tasks-bulk-left">
          <label className="tasks-field">
            <select
              value={filter}
              onChange={(event) => setFilter(event.target.value as StatusFilter)}
              aria-label="Filter by status"
            >
              <option value="all">All ({counts.total})</option>
              <option value="awaiting">Awaiting ({counts.awaiting})</option>
              <option value="scheduled">Scheduled ({counts.scheduled})</option>
              <option value="done">Done ({counts.done})</option>
            </select>
          </label>
          <p className="tasks-selected-count">
            {selectedCount} file{selectedCount === 1 ? "" : "s"} selected
          </p>
        </div>

        <div className="tasks-bulk-right">
          <DateTimeChip
            value={bulkTime}
            onChange={setBulkTime}
            ariaLabel="Run selected at"
          />
          <button
            type="button"
            className="app-btn-primary"
            disabled={busy || !selectedCount}
            onClick={() => void onScheduleSelected()}
          >
            Schedule
          </button>
          <button
            type="button"
            className="app-btn-ghost danger"
            disabled={busy || !selectedCount}
            onClick={() => void onCancelSelected()}
          >
            Cancel
          </button>
        </div>
      </div>

      <div className="tasks-table-wrap">
        {loading ? <p className="tasks-empty-line">Loading tasks…</p> : null}

        {!loading && visible.length ? (
          <table className="tasks-table">
            <thead>
              <tr>
                <th className="tasks-check">
                  <input
                    type="checkbox"
                    checked={allSelectableChecked}
                    disabled={!selectableIds.length}
                    onChange={toggleAll}
                    aria-label="Select all visible tasks"
                  />
                </th>
                <th>File</th>
                <th>Source</th>
                <th>Detected</th>
                <th>Status</th>
                <th>Run at</th>
                <th className="tasks-actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((job) => {
                const meta = statusMeta(job.status);
                const actionable = canActOn(job);
                return (
                  <tr key={job.id}>
                    <td className="tasks-check">
                      <input
                        type="checkbox"
                        checked={selected.has(job.id)}
                        disabled={!actionable}
                        onChange={() => toggleOne(job.id)}
                        aria-label={`Select ${job.fileName}`}
                      />
                    </td>
                    <td>
                      <strong
                        className="tasks-file-name"
                        title={
                          job.errorMessage
                            ? `${job.fileName} — ${job.errorMessage}`
                            : job.fileName
                        }
                      >
                        {job.fileName}
                      </strong>
                    </td>
                    <td className="tasks-cell-plain">{providerLabel(job.provider)}</td>
                    <td className="tasks-cell-plain">{formatWhen(job.detectedAt)}</td>
                    <td>
                      {job.status === "failed" ? (
                        <button
                          type="button"
                          className={`tasks-pill ${meta.tone} tasks-pill-btn`}
                          title="View failure reason"
                          onClick={() => setFailedDetail(job)}
                        >
                          <i aria-hidden="true" />
                          {meta.label}
                        </button>
                      ) : (
                        <span className={`tasks-pill ${meta.tone}`} title={meta.label}>
                          <i aria-hidden="true" />
                          {meta.label}
                        </span>
                      )}
                    </td>
                    <td>
                      {actionable ? (
                        <input
                          className="tasks-datetime-simple"
                          type="datetime-local"
                          value={draftTimes[job.id] || ""}
                          onChange={(event) =>
                            setDraftTimes((current) => ({
                              ...current,
                              [job.id]: event.target.value,
                            }))
                          }
                          aria-label={`Run at for ${job.fileName}`}
                        />
                      ) : (
                        <span className="tasks-run-at">
                          {job.status === "running"
                            ? "Extracting…"
                            : job.scheduledAt
                              ? formatWhen(job.scheduledAt)
                              : "—"}
                        </span>
                      )}
                    </td>
                    <td className="tasks-actions-col">
                      {actionable ? (
                        <div className="tasks-row-actions">
                          <button
                            type="button"
                            className="app-btn-primary tasks-row-btn"
                            disabled={busy}
                            onClick={() => void onSchedule(job)}
                          >
                            Schedule
                          </button>
                          <button
                            type="button"
                            className="app-btn-ghost danger tasks-row-btn"
                            disabled={busy}
                            onClick={() => void onCancel(job)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <span className="tasks-run-at">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}

        {!loading && !visible.length ? (
          <div className="tasks-empty">
            <h2>{filter === "all" ? "No tasks yet" : "Nothing in this view"}</h2>
            <p>
              {filter === "all"
                ? "Add files to the ExtractIQ folder in your connected drive, then scan. New files stay here until you schedule extraction."
                : "Try another filter, or scan for new cloud files."}
            </p>
            {filter === "all" ? (
              <button type="button" className="app-btn-primary" disabled={busy} onClick={() => void onScan()}>
                Scan now
              </button>
            ) : (
              <button type="button" className="app-btn-ghost" onClick={() => setFilter("all")}>
                Show all tasks
              </button>
            )}
          </div>
        ) : null}
      </div>

      {toasts.length ? (
        <div className="tasks-toast-stack" aria-live="polite">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`tasks-toast ${toast.tone}`}
              role={toast.tone === "error" ? "alert" : "status"}
            >
              <p>{toast.text}</p>
              <button
                type="button"
                className="tasks-toast-close"
                aria-label="Dismiss"
                onClick={() => dismissToast(toast.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {failedDetail ? (
        <div
          className="tasks-modal-backdrop"
          role="presentation"
          onClick={() => setFailedDetail(null)}
        >
          <div
            className="tasks-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tasks-fail-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="tasks-fail-title">Extraction failed</h3>
            <p className="tasks-modal-file" title={failedDetail.fileName}>
              {failedDetail.fileName}
            </p>
            <p className="tasks-modal-reason">
              {failedDetail.errorMessage?.trim() ||
                "No failure reason was recorded for this file."}
            </p>
            <div className="tasks-modal-actions">
              <button
                type="button"
                className="app-btn-primary"
                onClick={() => setFailedDetail(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
};

export type { SchedulerJobStatus };
