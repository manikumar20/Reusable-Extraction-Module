import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { QueueRow } from "@/components/extract/QueueRow";
import {
  matchesQueueFilter,
  queueItemName,
  queueStatusCounts,
  type QueueFilter,
  type QueueItem,
} from "@/components/extract/queueUtils";
import { PATHS } from "@/constants/paths";
import { extensionOf, FALLBACK_ACCEPT } from "@/lib/format";
import {
  downloadConnectedGoogleDriveFile,
  getGoogleDriveStatus,
  listGoogleDriveShareLink,
} from "@/services/googleDrive";
import {
  downloadConnectedOneDriveFile,
  getOneDriveStatus,
  listOneDriveShareLink,
} from "@/services/onedrive";
import type { Job, ServerConfig } from "@/types";

type CloudSource = "onedrive" | "google";

export type { QueueItem } from "@/components/extract/queueUtils";
export { queueItemName, queueItemSizeLabel } from "@/components/extract/queueUtils";

const QUEUE_CARD_HEIGHT = 40;
const QUEUE_ROW_GAP = 0;
const QUEUE_ROW_HEIGHT = QUEUE_CARD_HEIGHT + QUEUE_ROW_GAP;
const QUEUE_VIEWPORT_MIN_HEIGHT = 220;
const QUEUE_OVERSCAN = 6;

type QueueSort = "added" | "name";

const FILTER_OPTIONS: { id: QueueFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready" },
  { id: "processing", label: "Processing" },
  { id: "done", label: "Done" },
  { id: "failed", label: "Failed" },
];

type UploadPanelProps = {
  config: ServerConfig | null;
  job: Job | null;
  uploading: boolean;
  uploadError: string;
  liveError: string;
  activeTemplate: { id?: string; name: string; fields?: readonly unknown[] } | null;
  queue: QueueItem[];
  saving?: boolean;
  onAddFiles: (files: File[]) => void;
  onExtract: (itemId: string) => void;
  onExtractAll: () => void;
  onSave: () => void;
  onInspect: (itemId: string) => void;
  onRemove: (itemId: string) => void;
  onRemoveMany?: (itemIds: string[]) => void;
  onDismissError?: () => void;
};

const TYPE_CHIPS = ["PDF", "PNG", "JPG", "DOCX", "XLSX", "CSV"];

const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const fileFromBlob = (blob: Blob, name?: string) => {
  const ext = IMAGE_EXT[blob.type] || "";
  if (!ext) return null;
  const named = name && extensionOf(name) ? name : `clipboard.${ext}`;
  return new File([blob], named, { type: blob.type });
};

const fileFromDataUrl = async (value: string) => {
  const response = await fetch(value);
  return fileFromBlob(await response.blob());
};

const fileFromUrl = async (value: string) => {
  try {
    const response = await fetch(value);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!IMAGE_EXT[blob.type]) return null;
    const pathName = new URL(value).pathname.split("/").pop() || "";
    return fileFromBlob(blob, decodeURIComponent(pathName));
  } catch {
    return null;
  }
};

const filesFromTransfer = (data: DataTransfer | null) => {
  if (!data) return [];
  const direct = [...data.files].filter((file) => file.size > 0);
  if (direct.length) return direct;
  const files: File[] = [];
  for (const item of data.items) {
    if (!IMAGE_EXT[item.type]) continue;
    const blob = item.getAsFile();
    const file = blob ? fileFromBlob(blob) : null;
    if (file) files.push(file);
  }
  return files;
};

type DropEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (reason: DOMException) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: DropEntry[]) => void,
      error?: (reason: DOMException) => void,
    ) => void;
  };
};

const entryOf = (item: DataTransferItem): DropEntry | null => {
  const entry = item.webkitGetAsEntry?.() ?? null;
  return entry ? (entry as unknown as DropEntry) : null;
};

const readDirectory = (entry: DropEntry) =>
  new Promise<DropEntry[]>((resolve, reject) => {
    const reader = entry.createReader?.();
    if (!reader) {
      resolve([]);
      return;
    }
    const all: DropEntry[] = [];
    const read = () => {
      reader.readEntries((batch) => {
        if (!batch.length) {
          resolve(all);
          return;
        }
        all.push(...batch);
        read();
      }, reject);
    };
    read();
  });

const filesFromEntry = async (entry: DropEntry, prefix = ""): Promise<File[]> => {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
    if (file.size <= 0) return [];
    const relative = `${prefix}${file.name}`;
    if (!relative || relative === file.name) return [file];
    return [new File([file], relative, { type: file.type, lastModified: file.lastModified })];
  }
  if (!entry.isDirectory) return [];
  const children = await readDirectory(entry);
  const nested = await Promise.all(children.map((child) => filesFromEntry(child, `${prefix}${entry.name}/`)));
  return nested.flat();
};

const filesFromDrop = async (data: DataTransfer) => {
  const entries = [...data.items].map(entryOf).filter((entry): entry is DropEntry => Boolean(entry));
  const folder = entries.some((entry) => entry.isDirectory);
  if (!folder) return { files: filesFromTransfer(data), folder: false };
  const groups = await Promise.all(entries.map((entry) => filesFromEntry(entry)));
  return { files: groups.flat(), folder: true };
};

const IGNORED_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

const withFolderPath = (file: File) => {
  const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath?.replace(/\\/g, "/");
  if (!relative || relative === file.name) return file;
  return new File([file], relative, { type: file.type, lastModified: file.lastModified });
};

const isIgnoredFile = (file: File) => {
  const base = file.name.split("/").pop()?.toLowerCase() || "";
  return !base || base.startsWith(".") || IGNORED_NAMES.has(base);
};

const filesFromClipboard = async () => {
  const files: File[] = [];
  let readError: unknown = null;
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((entry) => IMAGE_EXT[entry]);
        if (!type) continue;
        const file = fileFromBlob(await item.getType(type));
        if (file) files.push(file);
      }
      if (files.length) return files;
      for (const item of items) {
        if (!item.types.includes("text/html")) continue;
        const html = await (await item.getType("text/html")).text();
        const src = html.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1];
        if (!src) continue;
        const file = src.startsWith("data:image/")
          ? await fileFromDataUrl(src).catch(() => null)
          : await fileFromUrl(src).catch(() => null);
        if (file) return [file];
      }
    } catch (error) {
      readError = error;
    }
  }
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (text.startsWith("data:image/")) {
      const file = await fileFromDataUrl(text);
      if (file) return [file];
    }
    if (/^https?:\/\//i.test(text)) {
      const file = await fileFromUrl(text);
      if (file) return [file];
    }
  } catch (error) {
    if (readError) throw readError;
    throw error;
  }
  if (readError && !files.length) throw readError;
  return files;
};

export const UploadPanel = ({
  config,
  job,
  uploading,
  uploadError,
  liveError,
  activeTemplate,
  queue,
  saving = false,
  onAddFiles,
  onExtract,
  onExtractAll,
  onSave,
  onInspect,
  onRemove,
  onRemoveMany,
  onDismissError,
}: UploadPanelProps) => {
  const [dragOver, setDragOver] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [localError, setLocalError] = useState("");
  const [oneDriveConnected, setOneDriveConnected] = useState(false);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [cloudSource, setCloudSource] = useState<CloudSource>("onedrive");
  const [cloudUrl, setCloudUrl] = useState("");
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudMenuOpen, setCloudMenuOpen] = useState(false);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [queueSearch, setQueueSearch] = useState("");
  const [queueSort, setQueueSort] = useState<QueueSort>("added");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [queueScrollTop, setQueueScrollTop] = useState(0);
  const [queueViewportHeight, setQueueViewportHeight] = useState(QUEUE_VIEWPORT_MIN_HEIGHT);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imageRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const browseRef = useRef<HTMLDivElement | null>(null);
  const cloudMenuRef = useRef<HTMLDivElement | null>(null);
  const queueViewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const input = folderRef.current;
    if (!input) return;
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("directory", "");
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refreshCloud = async () => {
      try {
        const [oneDrive, google] = await Promise.all([getOneDriveStatus(), getGoogleDriveStatus()]);
        if (cancelled) return;
        const od = Boolean(oneDrive.connected);
        const gd = Boolean(google.connected);
        setOneDriveConnected(od);
        setGoogleConnected(gd);
        if (od && !gd) setCloudSource("onedrive");
        else if (gd && !od) setCloudSource("google");
        else if (od) setCloudSource((current) => current);
      } catch {
        if (!cancelled) {
          setOneDriveConnected(false);
          setGoogleConnected(false);
        }
      }
    };
    void refreshCloud();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!browseOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (!browseRef.current?.contains(event.target as Node)) setBrowseOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBrowseOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [browseOpen]);

  useEffect(() => {
    if (!cloudMenuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (!cloudMenuRef.current?.contains(event.target as Node)) setCloudMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCloudMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [cloudMenuOpen]);

  const accept = config?.accept ?? FALLBACK_ACCEPT;
  const cloudConnected = oneDriveConnected || googleConnected;
  const busy =
    uploading ||
    cloudBusy ||
    job?.status === "running" ||
    queue.some((item) => item.status === "running" || item.status === "uploaded");

  const fetchCloudLink = async () => {
    const url = cloudUrl.trim();
    if (!url || cloudBusy) return;
    const source =
      cloudSource === "google" && googleConnected
        ? "google"
        : cloudSource === "onedrive" && oneDriveConnected
          ? "onedrive"
          : googleConnected
            ? "google"
            : "onedrive";
    setLocalError("");
    setCloudBusy(true);
    try {
      const listed =
        source === "google" ? await listGoogleDriveShareLink(url) : await listOneDriveShareLink(url);
      const files: File[] = [];
      const failures: string[] = [];
      for (const entry of listed) {
        try {
          files.push(
            source === "google"
              ? await downloadConnectedGoogleDriveFile(entry)
              : await downloadConnectedOneDriveFile(entry),
          );
        } catch (reason) {
          failures.push(`${entry.name}: ${reason instanceof Error ? reason.message : "download failed"}`);
        }
      }
      if (files.length) {
        setCloudUrl("");
        onAddFiles(files);
      }
      if (!files.length && !failures.length) {
        setLocalError(`No files were found in that ${source === "google" ? "Google Drive" : "OneDrive"} link.`);
      } else if (failures.length) {
        setLocalError(
          files.length
            ? `Loaded ${files.length} file(s). Skipped: ${failures.join("; ")}`
            : `Could not load files. ${failures.join("; ")}`,
        );
      }
    } catch (reason) {
      setLocalError(
        reason instanceof Error
          ? reason.message
          : `Could not fetch ${source === "google" ? "Google Drive" : "OneDrive"} documents.`,
      );
    } finally {
      setCloudBusy(false);
    }
  };
  const counts = useMemo(() => queueStatusCounts(queue), [queue]);
  const readyCount = queue.filter(
    (item) => item.status === "ready" && (item.file || item.stagedId) && !item.permanentlyFailed,
  ).length;
  const runningCount = queue.filter((item) => item.status === "running").length;
  const queuedCount = queue.filter((item) => item.status === "uploaded").length;
  const waitingCount = readyCount + queuedCount;
  const savableCount = queue.filter((item) => {
    if (item.saved) return false;
    if (item.status === "done") {
      return typeof item.documentId === "number" || (item.documentIds?.length ?? 0) > 0;
    }
    return item.status === "error" && Boolean(item.stagedId || item.batchId);
  }).length;
  const canSave = savableCount > 0 && !busy && !saving;

  const filteredQueue = useMemo(() => {
    const query = queueSearch.trim().toLowerCase();
    const next = queue.filter((item) => {
      if (!matchesQueueFilter(item, queueFilter)) return false;
      if (!query) return true;
      return queueItemName(item).toLowerCase().includes(query);
    });
    if (queueSort === "name") {
      return [...next].sort((a, b) =>
        queueItemName(a).localeCompare(queueItemName(b), undefined, { sensitivity: "base" }),
      );
    }
    return next;
  }, [queue, queueFilter, queueSearch, queueSort]);

  const extractedCount = counts.done;
  const progressPercent =
    counts.total === 0 ? 0 : Math.min(100, Math.round((extractedCount / counts.total) * 100));

  const allFilteredSelected =
    filteredQueue.length > 0 && filteredQueue.every((item) => selectedIds.has(item.id));

  const selectedRemovableIds = useMemo(
    () =>
      queue
        .filter(
          (item) =>
            selectedIds.has(item.id) &&
            item.status !== "running" &&
            item.status !== "uploaded",
        )
        .map((item) => item.id),
    [queue, selectedIds],
  );

  const virtualRange = useMemo(() => {
    const start = Math.max(0, Math.floor(queueScrollTop / QUEUE_ROW_HEIGHT) - QUEUE_OVERSCAN);
    const end = Math.min(
      filteredQueue.length,
      Math.ceil((queueScrollTop + queueViewportHeight) / QUEUE_ROW_HEIGHT) + QUEUE_OVERSCAN,
    );
    return { start, end };
  }, [filteredQueue.length, queueScrollTop, queueViewportHeight]);

  const visibleQueue = filteredQueue.slice(virtualRange.start, virtualRange.end);

  useEffect(() => {
    setQueueScrollTop(0);
    if (queueViewportRef.current) queueViewportRef.current.scrollTop = 0;
  }, [queueFilter, queueSearch, queueSort]);

  useEffect(() => {
    setSelectedIds((current) => {
      const alive = new Set(queue.map((item) => item.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (alive.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [queue]);

  const toggleSelect = (itemId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allFilteredSelected) {
        for (const item of filteredQueue) next.delete(item.id);
      } else {
        for (const item of filteredQueue) next.add(item.id);
      }
      return next;
    });
  };

  const deleteSelected = () => {
    if (!selectedRemovableIds.length) return;
    if (onRemoveMany) onRemoveMany(selectedRemovableIds);
    else selectedRemovableIds.forEach((id) => onRemove(id));
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of selectedRemovableIds) next.delete(id);
      return next;
    });
  };

  useEffect(() => {
    const viewport = queueViewportRef.current;
    if (!viewport) return;
    const syncHeight = () => {
      const next = Math.max(QUEUE_VIEWPORT_MIN_HEIGHT, Math.floor(viewport.clientHeight));
      setQueueViewportHeight((current) => (current === next ? current : next));
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [queue.length]);

  const requestExtractAll = () => {
    if (!readyCount) return;
    if (readyCount > 50) {
      const ok = window.confirm(
        `Extract ${readyCount} files? About 3 run at a time; the rest wait in the queue.`,
      );
      if (!ok) return;
    }
    onExtractAll();
  };

  const validate = (file: File) => {
    const ext = extensionOf(file.name);
    if (!accept.includes(ext)) return "Use a PDF, Word, Excel, text, or image file.";
    return "";
  };

  const take = (list: FileList | File[] | null, folder = false) => {
    setLocalError("");
    const incoming = [...(list ?? [])].filter((file) => !isIgnoredFile(file));
    const files = folder ? incoming.map(withFolderPath) : incoming;
    if (!files.length) {
      if (folder) setLocalError("That folder has no supported PDF, Word, Excel, text, or image files.");
      return;
    }
    const accepted: File[] = [];
    let skipped = 0;
    for (const file of files) {
      const reason = validate(file);
      if (reason) {
        skipped += 1;
        if (!folder) setLocalError(reason);
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length) onAddFiles(accepted);
    if (folder && !accepted.length) {
      setLocalError("That folder has no supported PDF, Word, Excel, text, or image files.");
    } else if (folder && skipped > 0) {
      setLocalError(`Added ${accepted.length} file${accepted.length === 1 ? "" : "s"}. Skipped ${skipped} unsupported file${skipped === 1 ? "" : "s"}.`);
    }
  };

  const takeRef = useRef(take);
  takeRef.current = take;

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest("input, textarea, select") || (target instanceof HTMLElement && target.isContentEditable))
      ) {
        return;
      }
      const files = filesFromTransfer(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      takeRef.current(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const message = localError || uploadError || liveError;
  const dismissMessage = () => {
    setLocalError("");
    onDismissError?.();
  };

  const renderBrowse = (label: string) => (
    <div className="browse-wrap" ref={browseRef}>
      <button
        type="button"
        className={`ingest-hero-browse${browseOpen ? " open" : ""}`}
        disabled={busy}
        aria-expanded={browseOpen}
        aria-haspopup="menu"
        onClick={() => setBrowseOpen((open) => !open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-10Z" />
        </svg>
        {label}
        <svg className="ingest-hero-browse-caret" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 6.2 8 10l4-3.8" />
        </svg>
      </button>
      {browseOpen ? (
        <div className="browse-dropdown" role="menu" aria-label="Browse options">
          <button
            type="button"
            role="menuitem"
            className="browse-dropdown-item"
            onClick={() => {
              setBrowseOpen(false);
              fileRef.current?.click();
            }}
          >
            <strong>Files</strong>
            <span>Any file type</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="browse-dropdown-item"
            onClick={() => {
              setBrowseOpen(false);
              imageRef.current?.click();
            }}
          >
            <strong>Images</strong>
            <span>JPG, PNG, WebP, GIF…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="browse-dropdown-item"
            onClick={() => {
              setBrowseOpen(false);
              folderRef.current?.click();
            }}
          >
            <strong>Folder</strong>
            <span>Includes subfolders</span>
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="ingest">
      {queue.length === 0 ? (
        <div
          className={dragOver ? "ingest-drop over" : "ingest-drop"}
          onDragEnter={(event) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(false);
            void filesFromDrop(event.dataTransfer)
              .then(({ files, folder }) => take(files, folder))
              .catch(() => setLocalError("Could not read that folder. Use Browse, then choose Folder."));
          }}
        >
          <div className={`ingest-hero${dragOver ? " over" : ""}`}>
            <Link
              className="ingest-template-chip"
              to="/templates"
              title={activeTemplate ? `Template in use: ${activeTemplate.name}` : "Choose a template"}
            >
              <span>{activeTemplate?.name ?? "Choose template"}</span>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6 3.5 10.5 8 6 12.5" />
              </svg>
            </Link>

            <div className="ingest-hero-main">
              <span className="ingest-hero-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <path d="M12 16V7" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" />
                  <path d="M8.2 10.2 12 6.4l3.8 3.8" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M6 16.5h12" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </span>
              <h2>Drop files or a folder</h2>
              <p className="ingest-hero-lead">Drag them anywhere on this card, or browse your device.</p>
              {renderBrowse("Browse files")}

              {cloudConnected ? (
                <form
                  className={`ingest-cloud-fetch${oneDriveConnected && googleConnected ? " has-source" : ""}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void fetchCloudLink();
                  }}
                >
                  {oneDriveConnected && googleConnected ? (
                    <div className="ingest-cloud-menu" ref={cloudMenuRef}>
                      <button
                        type="button"
                        className={`ingest-cloud-trigger${cloudMenuOpen ? " open" : ""}`}
                        aria-label="Cloud source"
                        aria-expanded={cloudMenuOpen}
                        aria-haspopup="listbox"
                        disabled={cloudBusy}
                        onClick={() => setCloudMenuOpen((open) => !open)}
                      >
                        <span className={`ingest-cloud-dot ${cloudSource}`} aria-hidden="true" />
                        <span>{cloudSource === "google" ? "Google Drive" : "OneDrive"}</span>
                        <svg viewBox="0 0 16 16" aria-hidden="true">
                          <path d="M4 6.2 8 10l4-3.8" />
                        </svg>
                      </button>
                      {cloudMenuOpen ? (
                        <div className="ingest-cloud-options" role="listbox" aria-label="Cloud source">
                          <button
                            type="button"
                            role="option"
                            aria-selected={cloudSource === "onedrive"}
                            className={cloudSource === "onedrive" ? "active" : undefined}
                            onClick={() => {
                              setCloudSource("onedrive");
                              setCloudMenuOpen(false);
                            }}
                          >
                            <span className="ingest-cloud-dot onedrive" aria-hidden="true" />
                            OneDrive
                          </button>
                          <button
                            type="button"
                            role="option"
                            aria-selected={cloudSource === "google"}
                            className={cloudSource === "google" ? "active" : undefined}
                            onClick={() => {
                              setCloudSource("google");
                              setCloudMenuOpen(false);
                            }}
                          >
                            <span className="ingest-cloud-dot google" aria-hidden="true" />
                            Google Drive
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  <input
                    type="url"
                    value={cloudUrl}
                    onChange={(event) => setCloudUrl(event.target.value)}
                    placeholder={
                      (cloudSource === "google" && googleConnected) || (!oneDriveConnected && googleConnected)
                        ? "Paste a Google Drive link"
                        : "Paste a OneDrive or SharePoint link"
                    }
                    aria-label="Cloud drive link"
                    disabled={cloudBusy}
                  />
                  <button
                    type="submit"
                    className="ingest-cloud-fetch-btn"
                    disabled={!cloudUrl.trim() || cloudBusy}
                    aria-label={cloudBusy ? "Fetching" : "Fetch files"}
                    title={cloudBusy ? "Fetching…" : "Fetch"}
                  >
                    {cloudBusy ? (
                      <span className="ingest-cloud-fetch-spin" aria-hidden="true" />
                    ) : (
                      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <path
                          d="M12 4.5v9M8.5 10 12 13.5 15.5 10"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <path
                          d="M5.5 16.5v1A2 2 0 0 0 7.5 19.5h9a2 2 0 0 0 2-2v-1"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                    )}
                  </button>
                </form>
              ) : (
                <Link className="ingest-connect-cloud" to={PATHS.SETTINGS_CONFIGURATIONS}>
                  Connect Cloud
                </Link>
              )}

              <ul className="ingest-types">
                {TYPE_CHIPS.map((type) => (
                  <li key={type}>{type}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      ) : null}

      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        accept={accept.join(",")}
        onChange={(event) => {
          take(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={imageRef}
        type="file"
        multiple
        hidden
        accept=".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif"
        onChange={(event) => {
          take(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          take(event.target.files, true);
          event.target.value = "";
        }}
      />

      {message && (
        <div className="ingest-toast" role="alert">
          <p>{message}</p>
          <button
            type="button"
            className="ingest-toast-close"
            aria-label="Dismiss notification"
            onClick={dismissMessage}
          >
            ×
          </button>
        </div>
      )}

      {queue.length > 0 && (
        <section className="ingest-board">
          <header className="docs-page-head">
            <div>
              <h1>Active upload queue</h1>
              <p>
                {counts.total} file{counts.total === 1 ? "" : "s"}
                {activeTemplate ? ` · Template ${activeTemplate.name}` : " · Choose a template to extract"}
              </p>
            </div>
            <div className="docs-head-actions">
              {savableCount > 0 && (
                <button type="button" className="ingest-tool" disabled={!canSave} onClick={onSave}>
                  {saving ? "Saving…" : "Save"}
                </button>
              )}
              <button
                type="button"
                className="ingest-tool solid docs-create-btn"
                disabled={!readyCount || busy}
                onClick={requestExtractAll}
              >
                Extract all ({readyCount || counts.total})
              </button>
            </div>
          </header>

          <div className="ingest-queue-progress-block" aria-live="polite">
            <div
              className="ingest-queue-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              aria-label="Extraction progress"
            >
              <span style={{ width: `${progressPercent}%` }} />
            </div>
            <div className="ingest-queue-progress-meta">
              <span>
                {extractedCount} of {counts.total} extracted
              </span>
              <span>
                {runningCount} running · {waitingCount} waiting
              </span>
            </div>
          </div>

          <div className="docs-toolbar ingest-board-toolbar">
            <label className="docs-search-wrap">
              <span className="docs-search-icon" aria-hidden="true">
                ⌕
              </span>
              <input
                className="docs-search-input"
                type="search"
                value={queueSearch}
                onChange={(event) => setQueueSearch(event.target.value)}
                placeholder="Search files…"
                aria-label="Search files by name"
              />
            </label>

            <label className="ingest-queue-sort">
              <span className="sr-only">Filter queue</span>
              <select
                value={queueFilter}
                onChange={(event) => setQueueFilter(event.target.value as QueueFilter)}
                aria-label="Filter queue by status"
              >
                {FILTER_OPTIONS.map((option) => {
                  const count =
                    option.id === "all"
                      ? counts.total
                      : option.id === "ready"
                        ? counts.ready
                        : option.id === "processing"
                          ? counts.processing
                          : option.id === "done"
                            ? counts.done
                            : counts.failed;
                  return (
                    <option key={option.id} value={option.id}>
                      {option.label} ({count})
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="ingest-queue-sort">
              <span className="sr-only">Sort queue</span>
              <select
                value={queueSort}
                onChange={(event) => setQueueSort(event.target.value as QueueSort)}
                aria-label="Sort queue"
              >
                <option value="added">Order added</option>
                <option value="name">Name A-Z</option>
              </select>
            </label>

            <div className="docs-head-actions">
              {selectedRemovableIds.length > 0 ? (
                <button
                  type="button"
                  className="ingest-tool danger"
                  onClick={deleteSelected}
                  aria-label={`Delete ${selectedRemovableIds.length} selected file${selectedRemovableIds.length === 1 ? "" : "s"}`}
                >
                  Delete selected ({selectedRemovableIds.length})
                </button>
              ) : null}
              {renderBrowse("Add files")}
              {!activeTemplate ? (
                <Link className="ingest-tool" to="/templates">
                  Choose template
                </Link>
              ) : null}
            </div>
          </div>

          <div className="ingest-queue docs-table-wrap">
            <div className="ingest-queue-table-head">
              <label className="ingest-queue-check">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  aria-label="Select all visible files"
                />
              </label>
              <span>File</span>
              <span>Actual</span>
              <span>Compressed</span>
              <span>Tokens</span>
              <span>Cost</span>
              <span>Status</span>
              <span>Action</span>
              <span className="sr-only">Remove</span>
            </div>

            <div
              className="ingest-queue-viewport"
              ref={queueViewportRef}
              onScroll={(event) => setQueueScrollTop(event.currentTarget.scrollTop)}
            >
              {filteredQueue.length === 0 ? (
                <p className="ingest-queue-empty">
                  {queue.length === 0
                    ? "No files in the queue yet."
                    : "No files match this search or filter."}
                </p>
              ) : (
                <ul
                  className="ingest-queue-list"
                  style={{
                    height: filteredQueue.length * QUEUE_ROW_HEIGHT,
                    position: "relative",
                  }}
                >
                  {visibleQueue.map((item, index) => {
                    const absoluteIndex = virtualRange.start + index;
                    return (
                      <QueueRow
                        key={item.id}
                        item={item}
                        busy={busy}
                        selected={selectedIds.has(item.id)}
                        onToggleSelect={toggleSelect}
                        onExtract={onExtract}
                        onInspect={onInspect}
                        onRemove={onRemove}
                        style={{
                          position: "absolute",
                          top: absoluteIndex * QUEUE_ROW_HEIGHT,
                          left: 0,
                          right: 0,
                          height: QUEUE_CARD_HEIGHT,
                        }}
                      />
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
