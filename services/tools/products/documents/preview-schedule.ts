/** A pause this long counts as "stopped typing", however slow the preview is. */
const LONGEST_PAUSE_MS = 300;

/**
 * Decides when the preview follows the source. A refresh waits for a pause as long as the last refresh took.
 * Without a pause it still runs after four times that, so typing keeps most of the main thread and the preview never stalls.
 */
export function createPreviewSchedule(refresh: () => void, firstCost: number) {
  let cost = firstCost;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changedAt: number | undefined;
  const run = () => {
    timer = changedAt = undefined;
    const startedAt = performance.now();
    refresh();
    cost = performance.now() - startedAt;
  };
  return {
    changed() {
      const now = performance.now();
      changedAt ??= now;
      clearTimeout(timer);
      timer = setTimeout(run, Math.max(0, Math.min(cost, LONGEST_PAUSE_MS, changedAt + 4 * cost - now)));
    },
    cancel() {
      clearTimeout(timer);
      timer = changedAt = undefined;
    },
  };
}
