import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startReviewDelivery } from "../../../products/reviews/delivery.js";

const callback = "https://relay.t3.codes/v1/hooks/id/secret";
type Waiting = { id: string; key: string; callback: string; waitMs: number };
let rounds: (Omit<Waiting, "waitMs"> & { until: number })[], delivery: ReturnType<typeof startReviewDelivery> | undefined;
const logs: string[] = [];
const awaitingCall = vi.fn(async (): Promise<Waiting[]> => rounds.map(({ until, ...round }) => ({ ...round, waitMs: Math.max(0, until - Date.now()) })));
const answered = (id: string, address = callback) => { rounds.push({ id, key: `app:${id}`, callback: address, until: Date.now() + 15_000 }); };
const replies = (...statuses: (number | Error)[]) => vi.fn<typeof fetch>(async () => {
  const status = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
  if (status instanceof Error) throw status;
  return new Response(null, { status });
});

beforeEach(() => {
  vi.useFakeTimers(); rounds = []; logs.length = 0; awaitingCall.mockClear();
  for (const level of ["info", "error"] as const) vi.spyOn(console, level).mockImplementation((line) => { logs.push(String(line)); });
});
afterEach(async () => { await delivery?.close(); delivery = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });

it("calls the thread once, when the answer can no longer be taken back", async () => {
  const send = replies(202);
  delivery = startReviewDelivery({ awaitingCall }, { fetch: send });
  await vi.advanceTimersByTimeAsync(0);
  answered("one"); delivery.check();
  await vi.advanceTimersByTimeAsync(14_000);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toBe(callback);
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({ id: "one" });
  // The agent has not read it yet. Another answer must not call this thread again.
  answered("two"); delivery.check();
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(send).toHaveBeenCalledTimes(2);
});

it("does not call for an answer that was taken back", async () => {
  const send = replies(202);
  delivery = startReviewDelivery({ awaitingCall }, { fetch: send });
  answered("one"); delivery.check();
  await vi.advanceTimersByTimeAsync(5_000);
  rounds = [];
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).not.toHaveBeenCalled();
});

it("leaves the database alone while nothing waits, so the server can sleep", async () => {
  delivery = startReviewDelivery({ awaitingCall }, { fetch: replies(202) });
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(awaitingCall).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("picks up at a start what a restart interrupted", async () => {
  const send = replies(202);
  answered("one");
  await vi.advanceTimersByTimeAsync(60_000);
  delivery = startReviewDelivery({ awaitingCall }, { fetch: send });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
});

it("tries a short failure again, but not a webhook that is gone", async () => {
  const send = replies(new Error("reset"), 503, 202);
  answered("one");
  delivery = startReviewDelivery({ awaitingCall }, { fetch: send });
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(send).toHaveBeenCalledTimes(3);
  await delivery.close(); rounds = []; answered("two");
  const gone = replies(404);
  delivery = startReviewDelivery({ awaitingCall }, { fetch: gone });
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(gone).toHaveBeenCalledTimes(1);
});

it("gives up on a relay that stays down, and recovers from a database error", async () => {
  const send = replies(503);
  awaitingCall.mockRejectedValueOnce(new Error("down"));
  answered("one");
  delivery = startReviewDelivery({ awaitingCall }, { fetch: send });
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(send).toHaveBeenCalledTimes(5);
  expect(vi.getTimerCount()).toBe(0);
});

it("calls only T3's relay, and logs no address", async () => {
  const send = replies(202);
  answered("one", "https://relay.t3.codes.evil.example/v1/hooks/id/secret"); answered("two", "https://machine.tail.ts.net/api/hooks/id/secret"); answered("three");
  delivery = startReviewDelivery({ awaitingCall }, { fetch: send });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send.mock.calls.map(([address]) => address)).toEqual([callback]);
  expect(logs).toHaveLength(3);
  expect(logs.join()).not.toContain("secret");
});
