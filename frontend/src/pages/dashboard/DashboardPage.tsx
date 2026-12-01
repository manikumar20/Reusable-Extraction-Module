import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, FileInput, FileText, List } from "lucide-react";
import { PATHS } from "@/constants/paths";
import { apiUrl } from "@/services/client";
import { listTemplates } from "@/services/templateService";
import { listSchedulerJobs } from "@/services/schedules";
import type { StoredDocument } from "@/types";
import type { TemplateSummary } from "@/types/templates";

const formatDate = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

export const DashboardPage = () => {
  const [documents, setDocuments] = useState<StoredDocument[]>([]);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [scheduleCount, setScheduleCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    document.title = "Dashboard · ExtractIQ";
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const [docsResponse, templateRows, schedulerJobs] = await Promise.all([
          fetch(apiUrl("/documents")),
          listTemplates({ query: "" }),
          listSchedulerJobs().catch(() => []),
        ]);
        if (!docsResponse.ok) throw new Error("Dashboard data could not be loaded.");
        const docsPayload = (await docsResponse.json()) as { documents?: StoredDocument[] };
        if (cancelled) return;
        setDocuments(docsPayload.documents ?? []);
        setTemplates(templateRows);
        setScheduleCount(
          schedulerJobs.filter((job) => job.status === "detected" || job.status === "scheduled").length,
        );
      } catch (reason) {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Dashboard data could not be loaded.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const completed = useMemo(
    () => documents.filter((doc) => /completed|done|saved/i.test(doc.status)).length,
    [documents],
  );
  const recent = useMemo(
    () =>
      [...documents]
        .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime())
        .slice(0, 6),
    [documents],
  );
  const activeTemplate = templates.find((row) => row.active) || null;

  return (
    <section className="dash-page">
      <header className="docs-page-head">
        <div>
          <h1>Dashboard</h1>
          <p>Overview of extraction activity, templates, and tasks.</p>
        </div>
        <Link className="docs-create-btn" to={PATHS.HOME}>
          <span className="docs-create-icon" aria-hidden="true">
            +
          </span>
          Extract new file
        </Link>
      </header>

      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}

      <div className="dash-stats">
        <article className="dash-stat">
          <span className="dash-stat-label">Documents</span>
          <strong>{loading ? "—" : documents.length}</strong>
          <p>{loading ? "Loading…" : `${completed} completed`}</p>
        </article>
        <article className="dash-stat">
          <span className="dash-stat-label">Templates</span>
          <strong>{loading ? "—" : templates.length}</strong>
          <p>{activeTemplate ? `Active: ${activeTemplate.name}` : "No active template"}</p>
        </article>
        <article className="dash-stat">
          <span className="dash-stat-label">Tasks</span>
          <strong>{scheduleCount}</strong>
          <p>{scheduleCount ? "Awaiting or scheduled" : "None yet"}</p>
        </article>
      </div>

      <div className="dash-grid">
        <section className="dash-panel">
          <div className="dash-panel-head">
            <h2>Recent documents</h2>
            <Link to={PATHS.DOCUMENTS}>View all</Link>
          </div>
          {loading ? (
            <p className="dash-empty">Loading documents…</p>
          ) : recent.length ? (
            <ul className="dash-list">
              {recent.map((doc) => (
                <li key={doc.id}>
                  <div>
                    <strong>{doc.fileName}</strong>
                    <span>
                      {doc.templateName || "No template"} · {formatDate(doc.uploadedAt)}
                    </span>
                  </div>
                  <em className={`dash-status ${doc.status.toLowerCase()}`}>{doc.status}</em>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dash-empty">No documents yet. Extract a file to get started.</p>
          )}
        </section>

        <section className="dash-panel">
          <div className="dash-panel-head">
            <h2>Quick actions</h2>
          </div>
          <div className="dash-actions">
            <Link className="dash-action" to={PATHS.HOME}>
              <FileInput aria-hidden="true" />
              <span>
                <strong>Extract and ingest</strong>
                <em>Upload files and run extraction</em>
              </span>
            </Link>
            <Link className="dash-action" to={PATHS.TEMPLATES}>
              <List aria-hidden="true" />
              <span>
                <strong>Templates</strong>
                <em>Manage field schemas</em>
              </span>
            </Link>
            <Link className="dash-action" to={PATHS.DOCUMENTS}>
              <FileText aria-hidden="true" />
              <span>
                <strong>Documents</strong>
                <em>Review saved extractions</em>
              </span>
            </Link>
            <Link className="dash-action" to={PATHS.TASKS}>
              <CalendarClock aria-hidden="true" />
              <span>
                <strong>Tasks</strong>
                <em>Schedule cloud file extractions</em>
              </span>
            </Link>
          </div>
        </section>
      </div>
    </section>
  );
};
