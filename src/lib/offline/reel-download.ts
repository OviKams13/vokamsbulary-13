import { type ReelManifestEntry, type ReelWordData, reelRoutes } from "@/lib/reels/data";

import {
  type DeviceReelMeta,
  deleteDeviceReels,
  deviceReelsGeneration,
  listDeviceReels,
  readDeviceReel,
  saveDeviceReel,
} from "./device-reels";
import { onReelDownloadsHeld, reelDownloadsAllowed } from "./reel-activity";

/**
 * The automatic download of the reels (16.2): while the app is open and online,
 * every ready reel the device doesn't hold (or holds in an older version) is
 * saved on it, one at a time, and reels the server no longer has are removed.
 * On the server it only reads: no Claude call, no voice call, nothing written.
 * Browser only.
 *
 * It runs after each refresh of the offline copy (opening, page change,
 * connection back, app on screen again), and as soon as a reel becomes ready.
 * It waits while a reel is prepared or loaded by the player. A full device
 * stops it quietly: what is there stays, the rest plays from the network.
 */

/** A request without an answer for this long is given up. */
const TIMEOUT_MS = 60_000;
/** This many failed reels in a row: the run stops (a later one tries again). */
const MAX_FAILURES = 3;
const PERSIST_KEY = "vk13-reels-persist";
const LOCK = "vk13-reel-download";

type Outcome = "saved" | "current" | "failed" | "offline" | "full";

/** The device refused a reel for lack of space: no more downloads until room is made. */
let full = false;
let running: Promise<void> | null = null;
let again = false;

/** Brings the device's reels up to date. One run at a time; never throws. */
export function syncDeviceReels(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await runSync().catch(() => undefined);
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

/** One reel that has just become ready: saved at once. Never throws. */
export async function downloadDeviceReel(termId: string): Promise<void> {
  if (full) return;
  const entry = (await readManifest())?.find((item) => item.termId === termId);
  if (entry?.ready) await download(entry).catch(() => undefined);
}

async function runSync() {
  if (!navigator.onLine) return;
  askToKeepStorage();
  const manifest = await readManifest();
  if (!manifest) return;

  const held = new Map((await listDeviceReels()).map((item) => [item.termId, item]));
  const known = new Set(manifest.map((entry) => entry.termId));
  const gone = [...held.keys()].filter((termId) => !known.has(termId));
  await deleteDeviceReels(gone);
  if (gone.length > 0) full = false;

  let failures = 0;
  for (const entry of manifest) {
    if (full) return;
    if (!entry.ready || isSame(held.get(entry.termId), entry)) continue;
    const outcome = await download(entry);
    if (outcome === "offline" || outcome === "full") return;
    failures = outcome === "failed" ? failures + 1 : 0;
    if (failures >= MAX_FAILURES) return;
  }
}

async function readManifest(): Promise<ReelManifestEntry[] | null> {
  if (!navigator.onLine) return null;
  try {
    const response = await fetch(reelRoutes.device, {
      cache: "no-store",
      credentials: "same-origin",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // 401: the offline copy's refresh deletes everything on this device.
    if (!response.ok) return null;
    const { reels } = (await response.json()) as { reels: ReelManifestEntry[] };
    return Array.isArray(reels) ? reels : null;
  } catch {
    return null;
  }
}

function isSame(held: DeviceReelMeta | undefined, entry: ReelManifestEntry): boolean {
  return held?.audioPathname === entry.audioPathname && held?.updatedAt === entry.updatedAt;
}

/** Downloads one reel when nothing holds the downloads; stopped by a hold, then started again. */
async function download(entry: ReelManifestEntry): Promise<Outcome> {
  for (;;) {
    await reelDownloadsAllowed();
    if (!navigator.onLine) return "offline";
    const controller = new AbortController();
    let held = false;
    let timer = 0;
    let unsubscribe: () => void = () => undefined;
    const outcome = await oneAtATime(() => {
      // Watched from here: waiting for the lock counts neither as time nor as a download.
      unsubscribe = onReelDownloadsHeld(() => {
        held = true;
        controller.abort();
      });
      timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
      return fetchAndSave(entry, controller.signal);
    }).finally(() => {
      window.clearTimeout(timer);
      unsubscribe();
    });
    if (!held || outcome === "saved" || outcome === "current") return outcome;
  }
}

async function fetchAndSave(entry: ReelManifestEntry, signal: AbortSignal): Promise<Outcome> {
  const { termId, audioPathname, updatedAt } = entry;
  if (signal.aborted || !audioPathname) return "failed";
  const generation = deviceReelsGeneration();
  try {
    const held = (await listDeviceReels()).find((item) => item.termId === termId);
    if (isSame(held, entry)) return "current";

    const options: RequestInit = { cache: "no-store", priority: "low", signal };
    const response = await fetch(reelRoutes.word(termId), options);
    if (!response.ok) return "failed";
    const data = (await response.json()) as ReelWordData;

    // Same voice file as the one held (only the rest changed): kept.
    let audio =
      held?.audioPathname === audioPathname ? (await readDeviceReel(termId))?.audio : undefined;
    if (!audio) {
      const file = await fetch(data.audioUrl, options);
      if (!file.ok) return "failed";
      audio = await file.arrayBuffer();
    }

    await saveDeviceReel({ termId, audioPathname, updatedAt }, { data, audio }, generation);
    return "saved";
  } catch (error) {
    if (error instanceof DOMException && error.name === "QuotaExceededError") {
      full = true;
      return "full";
    }
    // `fetch` rejects with a TypeError when the network fails.
    return error instanceof TypeError ? "offline" : "failed";
  }
}

/** One download at a time, across the tabs of this device where the browser allows it. */
let chain: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> =>
    "locks" in navigator ? await navigator.locks.request(LOCK, task) : await task();
  const result = chain.then(run, run);
  chain = result.catch(() => undefined);
  return result;
}

/** Asks the browser, once per device, not to clear what the app stores. */
function askToKeepStorage() {
  try {
    if (!navigator.storage?.persist || localStorage.getItem(PERSIST_KEY)) return;
    localStorage.setItem(PERSIST_KEY, "1");
    void navigator.storage.persist().catch(() => undefined);
  } catch {
    // Storage blocked (private window…): nothing to keep.
  }
}
