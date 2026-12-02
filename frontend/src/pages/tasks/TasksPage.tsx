import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cloud, FolderSearch, RefreshCw } from "lucide-react";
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
  if (value === "detected") return { label: "Awaiting schedule", tone: "awaiting" };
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
      pushToast("ok", `Cancelled ${job.fileName}.`);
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
      pushToast("ok", `Cancelled ${targets.length} file${targets.length === 1 ? "" : "s"}.`);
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
                    <Cloud aria-hidden="true" />
                    {providerLabel(watch.provider)} · {watch.folderName} · Connected
                  </span>
                ))
              ) : (
                <span className="tasks-badge muted">
                  <Cloud aria-hidden="true" />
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
            <span>Status</span>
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
          <label className="tasks-field">
            <span>Run selected at</span>
            <input
              type="datetime-local"
              value={bulkTime}
              onChange={(event) => setBulkTime(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="app-btn-primary"
            disabled={busy || !selectedCount}
            onClick={() => void onScheduleSelected()}
          >
            Schedule selected
          </button>
          <button
            type="button"
            className="app-btn-ghost danger"
            disabled={busy || !selectedCount}
            onClick={() => void onCancelSelected()}
          >
            Cancel selected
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
                      <strong className="tasks-file-name" title={job.fileName}>
                        {job.fileName}
                      </strong>
                      {job.errorMessage ? (
                        <span className="tasks-row-error">{job.errorMessage}</span>
                      ) : null}
                    </td>
                    <td>{providerLabel(job.provider)}</td>
                    <td>{formatWhen(job.detectedAt)}</td>
                    <td>
                      <span className={`tasks-pill ${meta.tone}`}>
                        <i aria-hidden="true" />
                        {meta.label}
                      </span>
                    </td>
                    <td>
                      {actionable ? (
                        <input
                          className="tasks-datetime"
                          type="datetime-local"
                          value={draftTimes[job.id] || ""}
                          onChange={(event) =>
                            setDraftTimes((current) => ({
                              ...current,
                              [job.id]: event.target.value,
                            }))
                          }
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
    </section>
  );
};

export type { SchedulerJobStatus };
