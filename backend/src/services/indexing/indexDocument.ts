import {
  attachIndexToDocument,
  findIndexByStagedKey,
  markIndexFailed,
  replaceChunks,
  upsertIndexingRow,
} from "../../db/documents/documentIndexDb.js";
import {
  officePlainText,
  pdfRowText,
  sniffImageExtension,
  textIsUsable,
} from "../extract/engine/read/documentText.js";
import { buildTextChunks, withPageMarkers } from "./chunker.js";
import { embedText } from "./embedder.js";

const extensionOf = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot).toLowerCase();
};

const normalizeText = (text: string) =>
  text
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/**
 * Parse decompressed bytes into cleaned text for indexing.
 * Images return empty text (vision path). All other formats must yield indexable text.
 */
export const parseDocumentText = async (input: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
}) => {
  const imageExt = sniffImageExtension(input.fileName, input.buffer);
  if (imageExt) return { text: "", kind: "image" as const };

  const ext = extensionOf(input.fileName);
  if (ext === ".txt" || ext === ".csv" || ext === ".md" || ext === ".json" || ext === ".xml") {
    const text = normalizeText(input.buffer.toString("utf8"));
    if (!text) throw new Error("The text file is empty and cannot be indexed.");
    return { text, kind: "text" as const };
  }
  if (ext === ".pdf") {
    const { text, pages } = await pdfRowText(input.buffer);
    if (!textIsUsable(text)) {
      throw new Error(
        "This PDF has no usable text layer (likely a scan). Indexing requires a text PDF, Word, Excel, or text file.",
      );
    }
    return {
      text: normalizeText(pages.length > 1 ? withPageMarkers(pages) : text),
      kind: "pdf" as const,
    };
  }

  const office = normalizeText(await officePlainText(input.buffer, ext));
  if (!office) {
    throw new Error(
      `No text could be extracted from "${input.fileName}" for indexing.`,
    );
  }
  return { text: office, kind: "office" as const };
};

/**
 * Index a decompressed document for template retrieval.
 * Fails hard when no chunks can be built — callers must not fall back to full-text Claude prompts.
 */
export const indexDecompressedDocument = async (input: {
  stagedKey: string;
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
  force?: boolean;
}) => {
  const existing = await findIndexByStagedKey(input.stagedKey);
  if (existing?.status === "ready" && !input.force && existing.chunk_count > 0) {
    return existing;
  }

  await upsertIndexingRow({
    stagedKey: input.stagedKey,
    fileName: input.fileName,
    mimeType: input.mimeType || "",
    status: "indexing",
  });

  try {
    const parsed = await parseDocumentText({
      buffer: input.buffer,
      fileName: input.fileName,
      mimeType: input.mimeType,
    });

    if (parsed.kind === "image") {
      throw new Error("Image files are handled by vision extraction, not text indexing.");
    }

    const chunks = buildTextChunks(parsed.text);
    if (!chunks.length) {
      throw new Error("Indexing produced no chunks from the document text.");
    }

    const indexRow = await upsertIndexingRow({
      stagedKey: input.stagedKey,
      fileName: input.fileName,
      mimeType: input.mimeType || "",
      status: "indexing",
    });

    await replaceChunks({
      indexId: indexRow.id,
      stagedKey: input.stagedKey,
      chunks: chunks.map((chunk) => ({
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        page: chunk.page,
        sheet: chunk.sheet,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
        tokenEstimate: chunk.tokenEstimate,
        embedding: embedText(chunk.content),
        metadata: {
          ...chunk.metadata,
          kind: parsed.kind,
        },
      })),
    });

    const ready = await findIndexByStagedKey(input.stagedKey);
    if (!ready || ready.status !== "ready" || ready.chunk_count < 1) {
      throw new Error("Index commit did not produce a ready chunk set.");
    }
    return ready;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markIndexFailed(input.stagedKey, message);
    throw error;
  }
};

export const bindIndexToSavedDocument = (stagedKey: string, documentId: number) =>
  attachIndexToDocument(stagedKey, documentId);
