import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPreviewSchedule } from "../../../products/documents/preview-schedule.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("refreshes once, soon after typing stops", () => {
  const refresh = vi.fn();
  const schedule = createPreviewSchedule(refresh, 5_000);
  for (let key = 0; key < 5; key += 1) { schedule.changed(); vi.advanceTimersByTime(100); }
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(refresh).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(60_000);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps refreshing a slow preview during typing without a pause", () => {
  const refresh = vi.fn();
  const schedule = createPreviewSchedule(refresh, 200);
  for (let key = 0; key < 8; key += 1) { schedule.changed(); vi.advanceTimersByTime(100); }
  expect(refresh).toHaveBeenCalledOnce();
});

it("follows every key when the preview is quick", () => {
  const refresh = vi.fn();
  const schedule = createPreviewSchedule(refresh, 5);
  for (let key = 0; key < 8; key += 1) { schedule.changed(); vi.advanceTimersByTime(100); }
  expect(refresh).toHaveBeenCalledTimes(8);
});

it("does nothing after it is canceled", () => {
  const refresh = vi.fn();
  const schedule = createPreviewSchedule(refresh, 5);
  schedule.changed();
  schedule.cancel();
  vi.advanceTimersByTime(1_000);
  expect(refresh).not.toHaveBeenCalled();
});
