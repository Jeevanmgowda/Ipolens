import { useSyncExternalStore } from 'react';

/**
 * Deletes with an undo window. The record disappears from the page at once, but the request is
 * only sent when the window closes, so undo never has to recreate anything (a removed PAN
 * could not be: the server never returns the full number). Leaving the page sends what is
 * pending straight away.
 */

export const UNDO_WINDOW_MS = 6000;

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  send: () => Promise<void>;
}

const pending = new Map<string, Pending>();
let hidden: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function setHidden(change: (ids: Set<string>) => void): void {
  const next = new Set(hidden);
  change(next);
  hidden = next;
  listeners.forEach((notify) => notify());
}

/** `run` must use fetch keepalive so it survives the page being closed; it returns whether the delete worked. */
export function scheduleDelete(id: string, run: () => Promise<boolean>): { undo: () => void } {
  const send = async () => {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(id);
    // On failure the record is shown again; on success it stays hidden until the list has reloaded without it.
    const deleted = await run().catch(() => false);
    if (!deleted) setHidden((ids) => ids.delete(id));
  };
  pending.set(id, { timer: setTimeout(send, UNDO_WINDOW_MS), send });
  setHidden((ids) => ids.add(id));
  return {
    undo: () => {
      const entry = pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(id);
      setHidden((ids) => ids.delete(id));
    },
  };
}

/** Sends every pending delete now, e.g. before adding a record the server would still see as a duplicate. */
export async function flushPendingDeletes(): Promise<void> {
  await Promise.all([...pending.values()].map((entry) => entry.send()));
}

/** For lists fetched outside React state that must not offer a record that is about to go. */
export function isHidden(id: string): boolean {
  return hidden.has(id);
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => void flushPendingDeletes());

const NONE: ReadonlySet<string> = new Set();

/** Ids to leave out of lists: deleted, or waiting for their undo window to close. */
export function useHiddenIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => hidden,
    () => NONE
  );
}
