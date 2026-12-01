import { createRequire } from "node:module";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { getDocumentProxy } from "unpdf";
import {
  IMAGE_MEDIA,
  MAX_PDF_PART_BYTES,
  MIN_USABLE_TEXT_CHARS,
  PDF_PART_PAGES,
} from "../shared/constants.js";

export { PDF_PART_PAGES };

/** Resolve image extension from name or file magic bytes. */
export const sniffImageExtension = (fileName: string, buffer: Buffer) => {
  const dot = fileName.lastIndexOf(".");
  const fromName = dot < 0 ? "" : fileName.slice(dot).toLowerCase();
  if (IMAGE_MEDIA[fromName]) return fromName;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return ".jpg";
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return ".png";
  }
  if (buffer.length >= 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
    return ".gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return ".webp";
  }
  return "";
};

const require = createRequire(import.meta.url);
const WordExtractor = require("word-extractor") as new () => {
  extract: (source: Buffer) => Promise<{ getBody: () => string }>;
};
const XLSX = require("xlsx") as {
  read: (
    data: Buffer,
    opts?: { type: string; cellDates?: boolean },
  ) => {
    SheetNames: string[];
    Sheets: Record<string, unknown>;
  };
  utils: {
    sheet_to_json: (
      sheet: unknown,
      opts: { header: number; defval: string; raw: boolean },
    ) => unknown[][];
  };
};

type PdfTextItem = {
  str: string;
  x: number;
  y: number;
  height: number;
};

const asText = (value: unknown) => {
  if (value === null || value === undefined) return "";
  return String(value).trim();
};

const decodeXml = (value: string) =>
  value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code)) return match;
      return String.fromCodePoint(code);
    })
    .replace(/&#(\d+);/g, (match, digits: string) => {
      const code = Number(digits);
      if (!Number.isFinite(code)) return match;
      return String.fromCodePoint(code);
    });

const isOleCompound = (buffer: Buffer) =>
  buffer.length >= 4 &&
  buffer[0] === 0xd0 &&
  buffer[1] === 0xcf &&
  buffer[2] === 0x11 &&
  buffer[3] === 0xe0;

const isZip = (buffer: Buffer) =>
  buffer.length >= 4 &&
  buffer[0] === 0x50 &&
  buffer[1] === 0x4b &&
  (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
  (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08);

const decodeHtmlBuffer = (buffer: Buffer) => {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.alloc(buffer.length - 2 - ((buffer.length - 2) % 2));
    for (let index = 2; index + 1 < buffer.length; index += 2) {
      swapped[index - 2] = buffer[index + 1] ?? 0;
      swapped[index - 1] = buffer[index] ?? 0;
    }
    return swapped.toString("utf16le");
  }
  const text = buffer.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) return text.slice(1);
  return text;
};

export const looksLikeHtml = (buffer: Buffer) => {
  if (isOleCompound(buffer) || isZip(buffer)) return false;
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return false;
  const head = decodeHtmlBuffer(buffer.subarray(0, Math.min(buffer.length, 1200)))
    .trim()
    .slice(0, 500)
    .toLowerCase();
  return (
    head.startsWith("<html") ||
    head.startsWith("<!doctype") ||
    head.startsWith("<!--") ||
    head.startsWith("<table") ||
    head.includes("<html")
  );
};

const cleanHtmlLine = (line: string) =>
  line
    .replace(/\u00a0/g, " ")
    .split("\t")
    .map((cell) => cell.replace(/[ \t]+/g, " ").trim())
    .filter((cell) => cell.length > 0)
    .join("\t");

const htmlCellText = (cell: string) =>
  decodeXml(cell.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const htmlRowLine = (rowHtml: string) =>
  rowHtml
    .split(/<t[dh]\b[^>]*>/i)
    .slice(1)
    .map((cell) => htmlCellText(cell.split(/<\/t[dh]>/i)[0] ?? ""))
    .filter((cell) => cell.length > 0)
    .join("\t");

export const htmlPlainText = (buffer: Buffer) => {
  let html = decodeHtmlBuffer(buffer)
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  let previous = "";
  while (html !== previous) {
    previous = html;
    html = html.replace(
      /<tr\b[^>]*>(?:(?!<tr\b)[\s\S])*?<\/tr>/gi,
      (row) => `\n${htmlRowLine(row)}\n`,
    );
  }
  const text = decodeXml(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|li|table|section)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );
  return text
    .split("\n")
    .map(cleanHtmlLine)
    .filter((line) => line.length > 0)
    .join("\n");
};

const linesFromItems = (items: PdfTextItem[]) => {
  const ordered = items
    .filter((item) => item.str.trim())
    .sort((left, right) => {
      const tolerance = Math.max(left.height, right.height, 2) * 0.5;
      if (Math.abs(left.y - right.y) > tolerance) return right.y - left.y;
      return left.x - right.x;
    });
  const rows: string[] = [];
  let cells: string[] = [];
  let currentY = Number.NaN;
  let lastX = 0;
  const flush = () => {
    const line = cells.join("\t").trim();
    if (line) rows.push(line);
    cells = [];
  };
  ordered.forEach((item) => {
    const text = item.str.trim();
    if (!text) return;
    const tolerance = Math.max(item.height, 2) * 0.5;
    if (Number.isNaN(currentY) || Math.abs(item.y - currentY) > tolerance) {
      flush();
      cells = [text];
      currentY = item.y;
      lastX = item.x;
      return;
    }
    if (item.x - lastX > 8) cells.push(text);
    else cells[cells.length - 1] = `${cells[cells.length - 1]} ${text}`.trim();
    lastX = item.x;
  });
  flush();
  return rows.join("\n");
};

export const textIsUsable = (text: string) =>
  text.replace(/\s/g, "").length >= MIN_USABLE_TEXT_CHARS;

export const excelPlainText = (buffer: Buffer) => {
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false });
  const lines: string[] = [];
  workbook.SheetNames.forEach((name) => {
    lines.push(`# ${name}`);
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], {
      header: 1,
      defval: "",
      raw: false,
    });
    rows.forEach((row) => {
      lines.push(row.map((cell) => asText(cell)).join("\t"));
    });
  });
  return lines.join("\n");
};

export const docxPlainText = async (buffer: Buffer) => {
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file("word/document.xml");
  if (!file) return "";
  const xml = await file.async("string");
  return decodeXml(
    xml
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<\/w:tr>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<\/w:tc>/g, "\t")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

export const docPlainText = async (buffer: Buffer) => {
  const extractor = new WordExtractor();
  const document = await extractor.extract(buffer);
  return document.getBody().trim();
};

export const officePlainText = async (buffer: Buffer, ext: string) => {
  // Never OCR/parse image binaries as Office/HTML text.
  if (IMAGE_MEDIA[ext] || sniffImageExtension(ext, buffer)) return "";
  if (looksLikeHtml(buffer)) return htmlPlainText(buffer);
  if (isZip(buffer)) {
    if (ext === ".xls" || ext === ".xlsx") return excelPlainText(buffer);
    if (ext === ".doc" || ext === ".docx") return docxPlainText(buffer);
    const zip = await JSZip.loadAsync(buffer);
    if (zip.file("word/document.xml")) return docxPlainText(buffer);
    if (zip.file("xl/workbook.xml")) return excelPlainText(buffer);
    return "";
  }
  if (ext === ".xls" || ext === ".xlsx") return excelPlainText(buffer);
  if (ext === ".docx") return docxPlainText(buffer);
  if (ext === ".doc" && isOleCompound(buffer)) return docPlainText(buffer);
  if (ext === ".doc") return htmlPlainText(buffer);
  return "";
};

type PdfJsTextItem = {
  str?: string;
  transform?: number[];
  height?: number;
};

const isPdfPasswordError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const name = error instanceof Error ? error.name : "";
  const code =
    typeof error === "object" && error && "code" in error
      ? Number((error as { code?: number }).code)
      : NaN;
  return (
    name === "PasswordException" ||
    code === 1 ||
    code === 2 ||
    /password/i.test(message)
  );
};

const openPdfProxy = async (buffer: Buffer) => {
  const data = new Uint8Array(buffer);
  try {
    // Empty password unlocks many “owner-password only” PDFs.
    return await getDocumentProxy(data, { password: "" });
  } catch (error) {
    if (!isPdfPasswordError(error)) throw error;
    try {
      return await getDocumentProxy(data);
    } catch (retryError) {
      if (isPdfPasswordError(retryError) || isPdfPasswordError(error)) {
        throw new Error(
          "This PDF is password-protected. Remove the password and upload it again.",
        );
      }
      throw retryError;
    }
  }
};

export const pdfRowText = async (
  buffer: Buffer,
  onPage?: (done: number, total: number) => Promise<void>,
) => {
  const pdf = await openPdfProxy(buffer);
  try {
    const total = pdf.numPages;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const items = content.items.flatMap((item) => {
          const row = item as PdfJsTextItem;
          const text = row.str ?? "";
          if (!text.trim()) return [];
          const transform = row.transform ?? [];
          return [
            {
              str: text,
              x: transform[4] ?? 0,
              y: transform[5] ?? 0,
              height: row.height ?? 0,
            },
          ];
        });
        const lines = linesFromItems(items);
        if (lines) pages.push(lines);
      } finally {
        page.cleanup?.();
      }
      if (onPage) await onPage(pageNumber, total);
    }
    return { pageCount: total, pages, text: pages.join("\n") };
  } catch (error) {
    if (isPdfPasswordError(error)) {
      throw new Error(
        "This PDF is password-protected. Remove the password and upload it again.",
      );
    }
    throw error;
  } finally {
    // Release pdf.js workers/resources — skipping this makes later PDFs much slower.
    try {
      await pdf.cleanup();
      await pdf.loadingTask.destroy();
    } catch {
      /* ignore */
    }
  }
};

const slicePdfPages = async (source: PDFDocument, start: number, end: number) => {
  const part = await PDFDocument.create();
  const indexes = Array.from({ length: end - start }, (_, offset) => start + offset);
  const pages = await part.copyPages(source, indexes);
  pages.forEach((page) => part.addPage(page));
  return Buffer.from(await part.save());
};

const collectPdfParts = async (
  source: PDFDocument,
  start: number,
  end: number,
  pageSize: number,
): Promise<Buffer[]> => {
  const count = end - start;
  if (count <= 0) return [];
  if (count > pageSize) {
    const parts: Buffer[] = [];
    for (let cursor = start; cursor < end; cursor += pageSize) {
      parts.push(...(await collectPdfParts(source, cursor, Math.min(end, cursor + pageSize), pageSize)));
    }
    return parts;
  }
  const bytes = await slicePdfPages(source, start, end);
  if (bytes.length <= MAX_PDF_PART_BYTES || count === 1) return [bytes];
  const mid = start + Math.ceil(count / 2);
  return [
    ...(await collectPdfParts(source, start, mid, pageSize)),
    ...(await collectPdfParts(source, mid, end, pageSize)),
  ];
};

/** Split a PDF into page groups that each stay under Claude's document size limit. */
export const splitPdfParts = async (buffer: Buffer, pageSize = PDF_PART_PAGES) => {
  const source = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const pageCount = source.getPageCount();
  if (pageCount === 0) return [];
  if (buffer.length <= MAX_PDF_PART_BYTES && pageCount <= pageSize) return [buffer];
  return collectPdfParts(source, 0, pageCount, pageSize);
};

const MAX_IMAGE_BYTES = 4_500_000;

/** Render one PDF page to a JPEG small enough for a vision request. Page numbers start at 1. */
export const renderPdfPageJpeg = async (buffer: Buffer, pageNumber: number) => {
  const { renderPageAsImage } = await import("unpdf");
  const png = Buffer.from(
    await renderPageAsImage(new Uint8Array(buffer), pageNumber, {
      canvasImport: () => import("@napi-rs/canvas"),
      scale: 1.25,
    }),
  );
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(png);
  let edge = 1800;
  let quality = 72;
  let jpeg = Buffer.alloc(0);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const scale = Math.min(1, edge / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = createCanvas(width, height);
    canvas.getContext("2d").drawImage(image, 0, 0, width, height);
    jpeg = Buffer.from(await canvas.encode("jpeg", quality));
    if (jpeg.length <= MAX_IMAGE_BYTES) return jpeg;
    edge = Math.round(edge * 0.75);
    quality = Math.max(40, quality - 8);
  }
  return jpeg;
};

export type PdfVisionPart = { buffer: Buffer; ext: ".pdf" | ".jpg" };

/** PDF pieces for Claude. A page that is still over 32 MB is sent as a JPEG. */
export const splitPdfForVision = async (buffer: Buffer): Promise<PdfVisionPart[]> => {
  const parts = await splitPdfParts(buffer);
  const vision: PdfVisionPart[] = [];
  for (const part of parts) {
    if (part.length <= MAX_PDF_PART_BYTES) {
      vision.push({ buffer: part, ext: ".pdf" });
      continue;
    }
    vision.push({ buffer: await renderPdfPageJpeg(part, 1), ext: ".jpg" });
  }
  return vision;
};
