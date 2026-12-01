import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../uploads/scheduler");

export const schedulerTempDir = () => rootDir;

export const ensureSchedulerTempDir = async () => {
  await fs.mkdir(rootDir, { recursive: true });
};

const safeName = (name: string) =>
  path
    .basename(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 180) || "file";

export const writeCompressedSchedulerFile = async (jobId: string, fileName: string, gzip: Buffer) => {
  await ensureSchedulerTempDir();
  const target = path.join(rootDir, `${jobId}-${safeName(fileName)}.gz`);
  await fs.writeFile(target, gzip);
  return target;
};

const isInsideTemp = (localPath: string) => {
  const resolved = path.resolve(localPath);
  const relative = path.relative(rootDir, resolved);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
};

export const readSchedulerFile = async (localPath: string) => {
  if (!isInsideTemp(localPath)) {
    throw new Error("Invalid scheduler file path.");
  }
  return fs.readFile(path.resolve(localPath));
};

export const deleteSchedulerFile = async (localPath: string | null | undefined) => {
  if (!localPath || !isInsideTemp(localPath)) return;
  await fs.unlink(path.resolve(localPath)).catch(() => undefined);
};
