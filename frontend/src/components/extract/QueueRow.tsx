import { memo, type CSSProperties } from "react";
import { EXTRACTION_MAX_ATTEMPTS } from "@/services/extractionSlotQueue";
import {
  formatBytes,
  formatTokenCost,
  queueItemName,
  queueItemTokenCost,
  queueItemTokenTotal,
  type QueueItem,
} from "@/components/extract/queueUtils";

type QueueRowProps = {
  item: QueueItem;
  busy: boolean;
  selected: boolean;
  onToggleSelect: (itemId: string) => void;
  onExtract: (itemId: string) => void;
  onInspect: (itemId: string) => void;
  onRemove: (itemId: string) => void;
  style?: CSSProperties;
};

export const QueueRow = memo(function QueueRow({
  item,
  busy,
  selected,
  onToggleSelect,
  onExtract,
  onInspect,
  onRemove,
  style,
}: QueueRowProps) {
  const name = queueItemName(item);
  const isBatch = item.kind === "batch" || Boolean(item.batchId);
  const compressed = Boolean(item.compressed || item.zipFileName);
  const actualSize = formatBytes(item.actualSize ?? item.file?.size ?? null);
  const compressedSize = formatBytes(
    item.compressedSize ?? (compressed ? item.fileSize : null),
  );
  const tokens = queueItemTokenTotal(item);
  const tokenCost = formatTokenCost(queueItemTokenCost(item));
  const noDataFound =
    item.status === "error" &&
    /no data matched|no data found|no data extracted/i.test(item.message || "");
  const canExtract =
    Boolean(item.file || item.stagedId || item.batchId) &&
    (item.status === "ready" || (item.status === "error" && !item.permanentlyFailed && !noDataFound));
  const canInspectDone = item.status === "done" && (!isBatch || item.documentId != null);
  const canRemove = item.status !== "running" && item.status !== "uploaded";

  return (
    <li className={`ingest-queue-row status-${item.status}${selected ? " selected" : ""}`} style={style}>
      <label className="ingest-queue-check">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelect(item.id)}
          aria-label={`Select ${name}`}
        />
      </label>

      <div className="ingest-queue-file" title={name}>
        <strong>{name}</strong>
      </div>

      <div className="ingest-queue-metric" title="Actual size">
        {actualSize}
      </div>

      <div className="ingest-queue-metric" title="Compressed size">
        {compressedSize}
      </div>

      <div className="ingest-queue-metric" title="Tokens used">
        {tokens != null ? tokens.toLocaleString() : "—"}
      </div>

      <div className="ingest-queue-metric" title="Token cost">
        {tokenCost}
      </div>

      <div className="ingest-queue-status">
        {item.status === "ready" && <span className="ingest-pill ready">Ready</span>}
        {item.status === "uploaded" && <span className="ingest-pill running">Queued</span>}
        {item.status === "running" && (
          <span className="ingest-pill running">
            {item.attempts && item.attempts > 1
              ? `Try ${item.attempts}/${EXTRACTION_MAX_ATTEMPTS}`
              : "Processing"}
          </span>
        )}
        {item.status === "done" && (
          <span className={`ingest-pill done${item.saved ? " saved" : ""}`}>
            {item.saved
              ? "Saved"
              : compressed
                ? "Complete"
                : `${item.fieldCount ?? 0} fields${
                    item.confidence != null ? ` · ${item.confidence}%` : ""
                  }`}
          </span>
        )}
        {item.status === "cancelled" && <span className="ingest-pill error">Cancelled</span>}
        {item.status === "error" && (
          <span
            className={`ingest-pill ${noDataFound ? "empty" : "error"}`}
            title={item.message || (noDataFound ? "No data Matched" : "Failed")}
          >
            {noDataFound
              ? "No data Matched"
              : item.permanentlyFailed
                ? item.message || "Failed after 3 attempts"
                : item.message || "Failed"}
          </span>
        )}
      </div>

      <div className="ingest-queue-actions">
        {canExtract ? (
          <button
            type="button"
            className="ingest-row-btn"
            disabled={busy}
            onClick={() => onExtract(item.id)}
          >
            Extract
          </button>
        ) : null}
        {canInspectDone ? (
          <button
            type="button"
            className="ingest-row-btn ghost"
            onClick={() => onInspect(item.id)}
          >
            Inspect
          </button>
        ) : null}
      </div>

      <div className="ingest-queue-remove">
        {canRemove ? (
          <button
            type="button"
            className="ingest-row-x"
            aria-label={`Remove ${name}`}
            onClick={() => onRemove(item.id)}
          >
            ×
          </button>
        ) : null}
      </div>
    </li>
  );
});
