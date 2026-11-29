import type { ReelWordData } from "@/lib/reels/data";

/**
 * The reels saved on the device (16.2), so they play offline. Browser only.
 *
 * IndexedDB, in its own database (`vk13-reels`), with two stores keyed by the
 * term id: `meta` (the version held, small: read to list what is on the device)
 * and `media` (the `GET /api/reels/<termId>` answer and the MP3 bytes). Both
 * are written in one transaction, so a reel is on the device completely or not
 * at all.
 *
 * The MP3 is kept as an `ArrayBuffer` (older WebKit versions lose or refuse
 * stored Blobs) and played from an object URL: the browser then seeks inside
 * the file by itself, with no Range request for the service worker to answer.
 */

const DB_NAME = "vk13-reels";
const META = "meta";
const MEDIA = "media";

export type DeviceReelMeta = {
  termId: string;
  audioPathname: string;
  updatedAt: string;
};

export type DeviceReel = { data: ReelWordData; audio: ArrayBuffer };

const NONE: ReadonlySet<string> = new Set();
let ids = NONE;
const listeners = new Set<() => void>();

function setIds(next: ReadonlySet<string>) {
  if (next.size === ids.size && [...next].every((id) => ids.has(id))) return;
  ids = next;
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: the term ids whose reel is on this device. */
export function subscribeDeviceReels(listener: () => void) {
  listeners.add(listener);
  // Read again for each new reader: another tab may have changed the store.
  void listDeviceReels().catch(() => undefined);
  return () => void listeners.delete(listener);
}

export function getDeviceReelIds(): ReadonlySet<string> {
  return ids;
}

export function noDeviceReelIds(): ReadonlySet<string> {
  return NONE;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(META);
      request.result.createObjectStore(MEDIA);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** One transaction; resolves once committed. A full device rejects with `QuotaExceededError`. */
async function run<T>(
  mode: IDBTransactionMode,
  work: (meta: IDBObjectStore, media: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction([META, MEDIA], mode);
      let result: T;
      work(transaction.objectStore(META), transaction.objectStore(MEDIA), (value) => {
        result = value;
      });
      transaction.oncomplete = () => resolve(result);
      // A failed request or commit always ends in an abort, with its error.
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

/** The version of every reel on the device. */
export async function listDeviceReels(): Promise<DeviceReelMeta[]> {
  const list = await run<DeviceReelMeta[]>("readonly", (meta, _media, done) => {
    const request = meta.getAll();
    request.onsuccess = () => done(request.result as DeviceReelMeta[]);
  });
  setIds(new Set(list.map((item) => item.termId)));
  return list;
}

/** One reel with its MP3, or null if it isn't on the device. */
export async function readDeviceReel(termId: string): Promise<DeviceReel | null> {
  const reel = await run<DeviceReel | undefined>("readonly", (_meta, media, done) => {
    const request = media.get(termId);
    request.onsuccess = () => done(request.result as DeviceReel | undefined);
  });
  return reel ?? null;
}

/** Grows with each wipe: a download started before it must not be saved after it. */
let generation = 0;

export function deviceReelsGeneration(): number {
  return generation;
}

export async function saveDeviceReel(
  version: DeviceReelMeta,
  reel: DeviceReel,
  startedIn: number,
): Promise<void> {
  if (startedIn !== generation) return;
  await run<void>("readwrite", (meta, media) => {
    media.put(reel, version.termId);
    meta.put(version, version.termId);
  });
  setIds(new Set(ids).add(version.termId));
}

export async function deleteDeviceReels(termIds: readonly string[]): Promise<void> {
  if (termIds.length === 0) return;
  await run<void>("readwrite", (meta, media) => {
    for (const termId of termIds) {
      meta.delete(termId);
      media.delete(termId);
    }
  });
  setIds(new Set([...ids].filter((id) => !termIds.includes(id))));
}

/** Every reel on this device (the access code is gone). */
export async function wipeDeviceReels(): Promise<void> {
  generation += 1;
  setIds(NONE);
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}
