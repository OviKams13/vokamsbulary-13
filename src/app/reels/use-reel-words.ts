"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { readDeviceReel } from "@/lib/offline/device-reels";
import { holdReelDownloads } from "@/lib/offline/reel-activity";
import { withCopyTexts } from "@/lib/offline/reel-derive";
import { downloadDeviceReel } from "@/lib/offline/reel-download";
import { type CopyState, getCopyState, subscribeCopy } from "@/lib/offline/store";
import { type ReelScope, type ReelWord, type ReelWordData, reelRoutes } from "@/lib/reels/data";

/** Where one word of the player is. */
export type WordState =
  | { kind: "loading" }
  | { kind: "preparing" }
  /** `local`: played from the reel saved on the device. */
  | { kind: "ready"; data: ReelWordData; local: boolean }
  | { kind: "failed"; error: string }
  | { kind: "missing" }
  /** Not on the device and not to be had now; `offline`: tried again once online. */
  | { kind: "absent"; offline: boolean };

type PrepareAnswer = {
  status: "ready" | "pending" | "busy" | "failed" | "missing";
  error?: string;
};

/** Another run holds the reel: ask again after this long. */
const BUSY_WAIT_MS = 5_000;
const NO_COPY: CopyState = { status: "loading" };

/** A state the change of connection made wrong: the word is opened again. */
function isStale(state: WordState | undefined, offline: boolean): boolean {
  if (state?.kind === "ready") return offline && !state.local;
  return state?.kind === "absent" && state.offline && !offline;
}

/**
 * The words of the player and their reels (16.2): the word on screen is
 * loaded, and the next one ahead. A reel saved on the device is always played
 * from it (online too). Otherwise it comes from the network, prepared first if
 * needed, one preparation at a time. Offline, and in the offline app, nothing
 * is ever prepared.
 */
export function useReelWords(
  scope: ReelScope,
  initialWords: ReelWord[],
  index: number,
  offline: boolean,
  copyMode: boolean,
) {
  const [words, setWords] = useState(initialWords);
  const [states, setStates] = useState<Record<string, WordState>>({});
  const copy = useSyncExternalStore(subscribeCopy, getCopyState, () => NO_COPY);
  const started = useRef(new Set<string>());
  /** Preparations run one after the other (one Claude call at a time). */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const queued = useRef(0);
  /** Downloads started ahead (the voices), stopped when the player closes. */
  const downloads = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    downloads.current = controller;
    return () => controller.abort();
  }, []);
  /** The object URLs of the saved voices, freed when the player closes. */
  const voices = useRef(new Map<string, string>());
  useEffect(() => {
    const urls = voices.current;
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const setState = useCallback((termId: string, state: WordState) => {
    setStates((current) => ({ ...current, [termId]: state }));
  }, []);

  const markReady = useCallback((termId: string) => {
    setWords((list) =>
      list.map((word) => (word.termId === termId ? { ...word, ready: true, failed: false } : word)),
    );
  }, []);

  /** From the device; false if the reel isn't saved on it. */
  const loadSaved = useCallback(
    async (termId: string): Promise<boolean> => {
      const saved = await readDeviceReel(termId).catch(() => null);
      if (!saved) return false;
      let url = voices.current.get(termId);
      if (!url) {
        url = URL.createObjectURL(new Blob([saved.audio], { type: "audio/mpeg" }));
        voices.current.set(termId, url);
      }
      setState(termId, { kind: "ready", data: { ...saved.data, audioUrl: url }, local: true });
      markReady(termId);
      return true;
    },
    [setState, markReady],
  );

  /** From the network. */
  const load = useCallback(
    async (termId: string): Promise<boolean> => {
      // The background download waits until this reel and its voice are here.
      const release = holdReelDownloads();
      let voice: Promise<unknown> = Promise.resolve();
      try {
        const response = await fetch(reelRoutes.word(termId), { cache: "no-store" });
        if (!response.ok) return false;
        const data = (await response.json()) as ReelWordData;
        setState(termId, { kind: "ready", data, local: false });
        markReady(termId);
        // Warm the browser cache for the voice.
        voice = fetch(data.audioUrl, { signal: downloads.current?.signal }).then((file) =>
          file.arrayBuffer(),
        );
        return true;
      } finally {
        void voice.catch(() => undefined).finally(release);
      }
    },
    [setState, markReady],
  );

  const run = useCallback(
    async (termId: string): Promise<boolean> => {
      /** Offline: opened again, from the device or once the connection is back. */
      const interrupted = () => {
        started.current.delete(termId);
        setState(termId, { kind: "loading" });
        return false;
      };
      setState(termId, { kind: "preparing" });
      const release = holdReelDownloads();
      try {
        for (;;) {
          if (!navigator.onLine) return interrupted();
          const response = await fetch(reelRoutes.prepare, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ termId }),
          });
          const answer = (await response.json().catch(() => null)) as PrepareAnswer | null;
          const status = answer?.status ?? "failed";
          if (status === "ready") {
            // The new reel is saved on the device too.
            void downloadDeviceReel(termId);
            return await load(termId);
          }
          if (status === "missing") {
            setState(termId, { kind: "missing" });
            return false;
          }
          if (status === "failed") {
            setState(termId, {
              kind: "failed",
              error: answer?.error ?? `The server answered ${response.status}.`,
            });
            return false;
          }
          if (status === "busy") await new Promise((done) => setTimeout(done, BUSY_WAIT_MS));
          // "pending": the next step right away.
        }
      } catch {
        if (!navigator.onLine) return interrupted();
        setState(termId, { kind: "failed", error: "The connection was lost." });
        return false;
      } finally {
        release();
      }
    },
    [load, setState],
  );

  /** A word ahead is prepared only when nothing else waits; the word on screen always queues. */
  const prepare = useCallback(
    (termId: string, ahead: boolean): Promise<boolean> => {
      if (ahead && queued.current > 0) return Promise.resolve(false);
      queued.current += 1;
      setState(termId, { kind: "preparing" });
      const result = queue.current
        .then(() => run(termId))
        .finally(() => {
          queued.current -= 1;
        });
      queue.current = result.catch(() => undefined);
      return result;
    },
    [run, setState],
  );

  const open = useCallback(
    async (word: ReelWord, ahead: boolean) => {
      if (started.current.has(word.termId)) return;
      started.current.add(word.termId);
      if (!ahead) setState(word.termId, { kind: "loading" });
      if (await loadSaved(word.termId)) return;
      // The offline app doesn't know which reels the server has: it just asks.
      if (navigator.onLine && (word.ready || copyMode)) {
        if (await load(word.termId).catch(() => false)) return;
      }
      if (!navigator.onLine || copyMode) {
        setState(word.termId, { kind: "absent", offline: !navigator.onLine });
        return;
      }
      const done = await prepare(word.termId, ahead);
      // A word ahead that couldn't start now (another preparation) is tried again later.
      if (!done && ahead && !word.ready) {
        started.current.delete(word.termId);
        setStates((list) => {
          if (list[word.termId]?.kind !== "preparing") return list;
          const rest = { ...list };
          delete rest[word.termId];
          return rest;
        });
      }
    },
    [copyMode, loadSaved, load, prepare, setState],
  );

  const current = words[index];
  const next = words[index + 1];
  const currentState = current ? states[current.termId] : undefined;

  // The word on screen.
  useEffect(() => {
    if (!current) return;
    const state = states[current.termId];
    const stale = isStale(state, offline);
    if (state && !stale && (state.kind !== "loading" || started.current.has(current.termId))) {
      return;
    }
    // Started from a timer: the state changes it makes are not part of this render.
    const timer = window.setTimeout(() => {
      if (stale) started.current.delete(current.termId);
      void open(current, false);
    });
    return () => window.clearTimeout(timer);
  }, [current, offline, open, states]);

  // The next word, ahead: loaded at once if ready, prepared once the current one plays.
  useEffect(() => {
    if (!next) return;
    const state = states[next.termId];
    const stale = isStale(state, offline);
    if (state && !stale) return;
    if (!next.ready && currentState?.kind !== "ready") return;
    const timer = window.setTimeout(() => {
      if (stale) started.current.delete(next.termId);
      void open(next, true);
    });
    return () => window.clearTimeout(timer);
  }, [next, offline, open, states, currentState?.kind]);

  // The list is read again from time to time: words prepared elsewhere become ready.
  useEffect(() => {
    if (offline) return;
    const timer = window.setInterval(async () => {
      const response = await fetch(reelRoutes.list(scope), { cache: "no-store" }).catch(() => null);
      if (!response?.ok) return;
      const { words: fresh } = (await response.json()) as { words: ReelWord[] };
      setWords((list) =>
        list.map((word) => {
          const update = fresh.find((item) => item.termId === word.termId);
          return update ? { ...word, ready: word.ready || update.ready } : word;
        }),
      );
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [scope, offline]);

  const stateOf = useCallback(
    (termId: string): WordState => {
      const state = states[termId];
      if (!state || isStale(state, offline)) return { kind: "loading" };
      if (state.kind === "ready" && state.local && copy.status === "ready") {
        return { ...state, data: withCopyTexts(state.data, copy.copy) };
      }
      return state;
    },
    [states, offline, copy],
  );

  const retry = useCallback((termId: string) => {
    started.current.delete(termId);
    setStates((list) => {
      const rest = { ...list };
      delete rest[termId];
      return rest;
    });
  }, []);

  return { words, stateOf, retry };
}
