import { createWorker } from "tesseract.js";
import { sniffImageExtension } from "../../extract/engine/read/documentText.js";
import { IMAGE_MEDIA } from "../../extract/engine/shared/constants.js";
import type { SourceAdapter, TextSpan } from "../types.js";

type OcrWord = {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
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

/** OCR image bytes into percent-of-page text spans for source highlighting. */
const ocrImageSpans = async (buffer: Buffer): Promise<TextSpan[]> => {
  const { width, height } = await imageSize(buffer);
  const worker = await createWorker("eng", 1, {
    logger: () => undefined,
  });
  try {
    const {
      data: { words, text },
    } = await worker.recognize(buffer);
    const spans: TextSpan[] = [];
    let cursor = 0;

    for (const word of (words ?? []) as OcrWord[]) {
      const value = (word.text ?? "").trim();
      if (!value) continue;
      if (typeof word.confidence === "number" && word.confidence < 35) continue;
      const box = word.bbox;
      if (!box) continue;

      const left = Math.min(box.x0, box.x1);
      const top = Math.min(box.y0, box.y1);
      const right = Math.max(box.x0, box.x1);
      const bottom = Math.max(box.y0, box.y1);
      const x = Math.max(0, Math.min(100, (left / width) * 100));
      const y = Math.max(0, Math.min(100, (top / height) * 100));
      const w = Math.max(0.6, Math.min(100 - x, ((right - left) / width) * 100));
      const h = Math.max(0.7, Math.min(100 - y, ((bottom - top) / height) * 100));
      const start = cursor;
      const end = start + value.length;
      cursor = end + 1;

      spans.push({
        page: 1,
        text: value,
        start,
        end,
        x,
        y,
        w,
        h,
      });
    }

    if (!spans.length) {
      const fallback = (text ?? "").trim();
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
