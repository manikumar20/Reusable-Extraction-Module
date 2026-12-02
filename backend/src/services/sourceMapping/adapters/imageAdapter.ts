import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorker, type Block } from "tesseract.js";
import { sniffImageExtension } from "../../extract/engine/read/documentText.js";
import { IMAGE_MEDIA } from "../../extract/engine/shared/constants.js";
import type { SourceAdapter, TextSpan } from "../types.js";

const MIN_WORD_CONFIDENCE = 15;
const MAX_PARAGRAPH_WINDOW = 5;

const findLocalLangPath = () => {
  const candidates = [
    process.cwd(),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "eng.traineddata"))) {
      return dir;
    }
  }
  return null;
};

const imageSize = async (buffer: Buffer) => {
  try {
    const { loadImage } = await import("@napi-rs/canvas");
    const image = await loadImage(buffer);
    return {
      width: Math.max(1, image.width || 1),
      height: Math.max(1, image.height || 1),
    };
  } catch {
    return { width: 1, height: 1 };
  }
};

const toPercentBox = (
  bbox: { x0: number; y0: number; x1: number; y1: number },
  width: number,
  height: number,
) => {
  const left = Math.min(bbox.x0, bbox.x1);
  const top = Math.min(bbox.y0, bbox.y1);
  const right = Math.max(bbox.x0, bbox.x1);
  const bottom = Math.max(bbox.y0, bbox.y1);
  const x = Math.max(0, Math.min(100, (left / width) * 100));
  const y = Math.max(0, Math.min(100, (top / height) * 100));
  const w = Math.max(0.4, Math.min(100 - x, ((right - left) / width) * 100));
  const h = Math.max(0.5, Math.min(100 - y, ((bottom - top) / height) * 100));
  return { x, y, w, h };
};

const joinSpans = (partsSource: TextSpan[]): TextSpan => {
  const parts: TextSpan[] = [];
  const chunks: string[] = [];
  let cursor = 0;
  for (const part of partsSource) {
    if (chunks.length) {
      chunks.push(" ");
      cursor += 1;
    }
    const start = cursor;
    chunks.push(part.text);
    cursor += part.text.length;
    parts.push({ ...part, start, end: cursor });
  }
  const xs = parts.map((p) => p.x ?? 0);
  const ys = parts.map((p) => p.y ?? 0);
  const rights = parts.map((p) => (p.x ?? 0) + (p.w ?? 0));
  const bottoms = parts.map((p) => (p.y ?? 0) + (p.h ?? 0));
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    page: 1,
    text: chunks.join(""),
    start: 0,
    end: cursor,
    x,
    y,
    w: Math.max(0.4, Math.min(100 - x, Math.max(...rights) - x)),
    h: Math.max(0.5, Math.min(100 - y, Math.max(...bottoms) - y)),
    parts,
  };
};

const spansFromBlocks = (blocks: Block[] | null | undefined, width: number, height: number): TextSpan[] => {
  const spans: TextSpan[] = [];
  let cursor = 0;

  for (const block of blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      const paragraphLines: TextSpan[][] = [];

      for (const line of paragraph.lines ?? []) {
        const lineWords: TextSpan[] = [];
        for (const word of line.words ?? []) {
          const value = (word.text ?? "").trim();
          if (!value) continue;
          if (typeof word.confidence === "number" && word.confidence < MIN_WORD_CONFIDENCE) {
            continue;
          }
          if (!word.bbox) continue;
          const box = toPercentBox(word.bbox, width, height);
          const start = cursor;
          const end = start + value.length;
          cursor = end + 1;
          const wordSpan: TextSpan = {
            page: 1,
            text: value,
            start,
            end,
            ...box,
          };
          spans.push(wordSpan);
          lineWords.push(wordSpan);
        }

        if (lineWords.length > 1) {
          spans.push(joinSpans(lineWords));
        }
        if (lineWords.length) {
          paragraphLines.push(lineWords);
        }
      }

      // Multi-line windows within the same paragraph for wrapped values/descriptions.
      for (let size = 2; size <= Math.min(MAX_PARAGRAPH_WINDOW, paragraphLines.length); size += 1) {
        for (let startIdx = 0; startIdx + size <= paragraphLines.length; startIdx += 1) {
          const windowWords = paragraphLines.slice(startIdx, startIdx + size).flat();
          if (windowWords.length > 1) {
            spans.push(joinSpans(windowWords));
          }
        }
      }
    }
  }

  return spans;
};

/** OCR image bytes into percent-of-page text spans for source highlighting. */
const ocrImageSpans = async (buffer: Buffer): Promise<TextSpan[]> => {
  const { width, height } = await imageSize(buffer);
  const localLangPath = findLocalLangPath();
  const worker = await createWorker(
    "eng",
    1,
    localLangPath
      ? { langPath: localLangPath, gzip: false, logger: () => undefined }
      : { logger: () => undefined },
  );
  try {
    const { data } = await worker.recognize(buffer, undefined, {
      blocks: true,
      text: true,
    });
    const spans = spansFromBlocks(data.blocks, width, height);

    if (!spans.length) {
      const fallback = (data.text ?? "").trim();
      if (fallback) {
        spans.push({
          page: 1,
          text: fallback,
          start: 0,
          end: fallback.length,
          x: 2,
          y: 2,
          w: 96,
          h: 4,
        });
      }
    }

    return spans;
  } finally {
    await worker.terminate().catch(() => undefined);
  }
};

/** Images: OCR glyphs into percent boxes so extracted values can be highlighted. */
export const imageAdapter: SourceAdapter = {
  id: "image",
  canHandle: ({ fileName, mimeType, buffer }) => {
    const lower = fileName.toLowerCase();
    const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".")) : "";
    return Boolean(
      IMAGE_MEDIA[ext] ||
        (mimeType ?? "").toLowerCase().startsWith("image/") ||
        sniffImageExtension(fileName, buffer),
    );
  },
  extractSpans: async ({ buffer }) => {
    if (!buffer?.length) return [];
    try {
      return await ocrImageSpans(buffer);
    } catch {
      return [];
    }
  },
};
