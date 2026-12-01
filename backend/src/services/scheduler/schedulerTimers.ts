import { requeueInterruptedJobs } from "../../db/scheduler/cloudSchedulerDb.js";
import { scanAllWatchedFolders } from "./cloudScanner.js";
import { runDueSchedulerJobs } from "./cloudJobRunner.js";
import { ensureSchedulerTempDir } from "./localStore.js";

const HOUR_MS = 60 * 60 * 1000;
/** Check due jobs often so near-term schedules start quickly. */
const DUE_POLL_MS = 15_000;

let scanTimer: NodeJS.Timeout | null = null;
let dueTimer: NodeJS.Timeout | null = null;
let started = false;
let dueRunning = false;

const runScanSafe = async (label: string) => {
  try {
    const summary = await scanAllWatchedFolders();
    const registered = summary.reduce(
      (sum, row) => sum + ("registered" in row && row.ok ? row.registered : 0),
      0,
    );
    if (registered > 0) {
      console.info(`Cloud scheduler scan (${label}): registered ${registered} new file(s).`);
    }
  } catch (error) {
    console.error(
      `Cloud scheduler scan failed (${label}):`,
      error instanceof Error ? error.message : error,
    );
  }
};

const runDueSafe = async () => {
  if (dueRunning) return;
  dueRunning = true;
  try {
    // Recover jobs abandoned by a crash / long hang (workers do not survive restarts).
    const recovered = await requeueInterruptedJobs({ staleSeconds: 20 * 60 });
    if (recovered.length) {
      console.info(`Cloud scheduler: requeued ${recovered.length} interrupted job(s).`);
    }
    const results = await runDueSchedulerJobs();
    const done = results.filter((row) => row.ok).length;
    if (done > 0) {
      console.info(`Cloud scheduler runner: completed ${done} job(s).`);
    }
  } catch (error) {
    console.error(
      "Cloud scheduler runner failed:",
      error instanceof Error ? error.message : error,
    );
  } finally {
    dueRunning = false;
  }
};

/** Run due jobs ASAP (e.g. right after a user schedules a near-term time). */
export const kickDueRunner = () => {
  void runDueSafe();
};

export const startSchedulerTimers = async () => {
  if (started) return;
  started = true;
  await ensureSchedulerTempDir();

  // Any "running" rows from the previous process are orphans — put them back in the queue.
  const recovered = await requeueInterruptedJobs({ forceAll: true });
  if (recovered.length) {
    console.info(`Cloud scheduler: recovered ${recovered.length} orphaned running job(s) after restart.`);
  }

  // Initial scan shortly after boot, then hourly.
  setTimeout(() => void runScanSafe("startup"), 15_000);
  scanTimer = setInterval(() => void runScanSafe("hourly"), HOUR_MS);
  // First due pass soon after boot, then every 15s.
  setTimeout(() => void runDueSafe(), 2_000);
  dueTimer = setInterval(() => void runDueSafe(), DUE_POLL_MS);

  if (scanTimer.unref) scanTimer.unref();
  if (dueTimer.unref) dueTimer.unref();
  console.info("Cloud scheduler timers started (hourly scan, 15s due runner).");
};

export const stopSchedulerTimers = () => {
  if (scanTimer) clearInterval(scanTimer);
  if (dueTimer) clearInterval(dueTimer);
  scanTimer = null;
  dueTimer = null;
  started = false;
};
