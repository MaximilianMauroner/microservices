import type { ReviewRepository } from "./repository.js";

/** T3's public relay. An agent names the address, so the server calls nothing else. */
const RELAY = /^https:\/\/relay\.t3\.codes\/v1\/hooks\/[^\s?#]+$/;
const CALL_TIMEOUT_MS = 30_000;
/** For a short failure of the relay. It holds a call for a machine that is offline, so nothing has to wait here for that. */
const RETRY_MS = [5_000, 30_000, 120_000, 600_000];

export type ReviewDelivery = ReturnType<typeof startReviewDelivery>;
type Options = Readonly<{ fetch?: typeof fetch; retryMs?: readonly number[] }>;

/**
 * Starts the asking thread once Max can no longer take an answer or a dismissal back. The call holds no answer.
 * Nothing runs while no round waits, so the server can sleep. The rounds are in the database, so a start picks up
 * what a restart interrupted. T3 ignores a second call for the same round, so a repeat is safe.
 */
export function startReviewDelivery(reviews: Pick<ReviewRepository, "awaitingCall">, { fetch: send = fetch, retryMs = RETRY_MS }: Options = {}) {
  /** Rounds this process has called, and when to call them again. `Infinity` means never. */
  const calls = new Map<string, { attempts: number; at: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined, running: Promise<void> | undefined, again = false, closed = false;

  async function call(id: string, key: string, address: string): Promise<number> {
    const attempts = (calls.get(id)?.attempts ?? 0) + 1;
    const status = RELAY.test(address) ? await post(send, address, id) : "unsupported_address";
    const temporary = status === "unreachable" || status === 408 || status === 429 || (typeof status === "number" && status >= 500);
    const wait = temporary ? retryMs[attempts - 1] : undefined, at = wait === undefined ? Infinity : Date.now() + wait;
    calls.set(id, { attempts, at });
    // The address is a secret, so no log names it.
    const line = JSON.stringify({ event: status === 202 ? "review.thread_called" : "review.call_failed", key, status, attempts, ...(status === 202 ? {} : { retry: wait !== undefined }) });
    if (status === 202) console.info(line); else console.error(line);
    return at;
  }

  async function run() {
    let next = Infinity;
    try {
      const rounds = await reviews.awaitingCall(), read = Date.now();
      for (const id of calls.keys()) if (!rounds.some((round) => round.id === id)) calls.delete(id);
      const times = await Promise.all(rounds.map(({ id, key, callback, waitMs }) => {
        const at = Math.max(read + waitMs, calls.get(id)?.at ?? 0);
        return at > read ? at : call(id, key, callback);
      }));
      next = Math.min(next, ...times);
    } catch (error) {
      console.error(JSON.stringify({ event: "review.delivery_failed", errorType: error instanceof Error ? error.name : "UnknownError" }));
      next = Date.now() + retryMs[1]!;
    }
    if (!closed && next !== Infinity) timer = setTimeout(check, Math.max(0, next - Date.now()));
  }

  /** Looks for rounds to call. Call it after every Send and Dismiss. */
  function check(): void {
    if (closed) return;
    if (running) { again = true; return; }
    clearTimeout(timer);
    running = run().finally(() => {
      running = undefined;
      if (again) { again = false; check(); }
    });
  }

  check();
  return {
    check,
    async close() { closed = true; clearTimeout(timer); await running; }
  };
}

async function post(send: typeof fetch, address: string, id: string): Promise<number | "unreachable"> {
  try {
    const response = await send(address, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    await response.body?.cancel();
    return response.status;
  } catch { return "unreachable"; }
}
