/**
 * Who goes first (16.2). While the browser prepares a reel, or the player loads
 * one from the network, the background download of reels waits, and a download
 * in progress is stopped (it starts again afterwards). Browser only.
 */

let holds = 0;
const onHold = new Set<() => void>();
let waiting: (() => void)[] = [];

/** Holds the background downloads until the returned function is called. */
export function holdReelDownloads(): () => void {
  holds += 1;
  for (const listener of onHold) listener();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds > 0) return;
    const resume = waiting;
    waiting = [];
    for (const go of resume) go();
  };
}

/** Resolves when nothing holds the downloads. */
export async function reelDownloadsAllowed(): Promise<void> {
  while (holds > 0) await new Promise<void>((resolve) => waiting.push(resolve));
}

/** Calls `listener` at each new hold (at once if there already is one). */
export function onReelDownloadsHeld(listener: () => void): () => void {
  onHold.add(listener);
  if (holds > 0) listener();
  return () => void onHold.delete(listener);
}
