import { useSyncExternalStore } from "react";

let count: number | undefined;
const listeners = new Set<() => void>();

/** The open Reviews page tells the sidebar how many reviews wait, because it refreshes without loading its route again. */
export function setWaitingCount(next: number | undefined) {
  count = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useWaitingCount = () => useSyncExternalStore(subscribe, () => count, () => undefined);
