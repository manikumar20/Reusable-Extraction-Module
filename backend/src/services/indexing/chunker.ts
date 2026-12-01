/** Split normalized document text into meaningful, overlapping chunks for indexing. */

export type TextChunk = {
  chunkIndex: number;
  content: string;
  page: number | null;
  sheet: string | null;
  charStart: number;
  charEnd: number;
  tokenEstimate: number;
  metadata: Record<string, unknown>;
};

const TARGET_CHARS = 1_800;
const OVERLAP_CHARS = 220;
const PAGE_MARKER = /^\[\[page=(\d+)\]\]\s*$/i;
const SHEET_MARKER = /^#\s+(.+)\s*$/;

const estimateTokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

const flushChunk = (
  chunks: TextChunk[],
  buffer: string[],
  meta: { page: number | null; sheet: string | null; charStart: number },
  charEnd: number,
) => {
  const content = buffer.join("\n").trim();
  if (!content) return;
  chunks.push({
    chunkIndex: chunks.length,
    content,
    page: meta.page,
    sheet: meta.sheet,
    charStart: meta.charStart,
    charEnd,
    tokenEstimate: estimateTokens(content),
    metadata: {
      page: meta.page,
      sheet: meta.sheet,
    },
  });
};

/**
 * Build searchable chunks from cleaned document text.
 * Honours optional `[[page=N]]` markers and Excel `# SheetName` section headers.
 */
export const buildTextChunks = (rawText: string): TextChunk[] => {
  const text = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!text) return [];

  const lines = text.split("\n");
  const chunks: TextChunk[] = [];
  let buffer: string[] = [];
  let bufferChars = 0;
  let page: number | null = null;
  let sheet: string | null = null;
  let charCursor = 0;
  let chunkStart = 0;

  const startMeta = () => ({ page, sheet, charStart: chunkStart });

  for (const line of lines) {
    const pageMatch = PAGE_MARKER.exec(line.trim());
    if (pageMatch) {
      if (buffer.length) {
        flushChunk(chunks, buffer, startMeta(), charCursor);
        buffer = [];
        bufferChars = 0;
      }
      page = Number(pageMatch[1]);
      charCursor += line.length + 1;
      chunkStart = charCursor;
      continue;
    }

    const sheetMatch = SHEET_MARKER.exec(line);
    if (sheetMatch && !line.includes("\t")) {
      if (buffer.length) {
        flushChunk(chunks, buffer, startMeta(), charCursor);
        buffer = [];
        bufferChars = 0;
      }
      sheet = sheetMatch[1]!.trim();
      charCursor += line.length + 1;
      chunkStart = charCursor;
      buffer.push(line);
      bufferChars = line.length;
      continue;
    }

    if (!buffer.length) chunkStart = charCursor;
    if (bufferChars + line.length > TARGET_CHARS && buffer.length) {
      flushChunk(chunks, buffer, startMeta(), charCursor);
      const overlap: string[] = [];
      let overlapSize = 0;
      for (let i = buffer.length - 1; i >= 0 && overlapSize < OVERLAP_CHARS; i -= 1) {
        overlap.unshift(buffer[i]!);
        overlapSize += buffer[i]!.length + 1;
      }
      buffer = overlap;
      bufferChars = overlapSize;
      chunkStart = Math.max(0, charCursor - overlapSize);
    }

    buffer.push(line);
    bufferChars += line.length + 1;
    charCursor += line.length + 1;
  }

  if (buffer.length) flushChunk(chunks, buffer, startMeta(), charCursor);

  // Soft-normalize page markers into content for PDFs that lack markers: keep as-is.
  return chunks;
};

/** Inject page markers into joined PDF page text for chunk metadata. */
export const withPageMarkers = (pages: string[]) =>
  pages
    .map((pageText, index) => `[[page=${index + 1}]]\n${pageText}`.trim())
    .filter(Boolean)
    .join("\n\n");
