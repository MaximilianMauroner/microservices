import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMoneyImport } from "../../../products/money/money-import-domain.js";

const header = "Type\tProduct\tStarted Date\tCompleted Date\tDescription\tAmount\tFee\tCurrency\tState\tBalance";
const parse = (times: readonly string[]) => parseMoneyImport(Buffer.from([header,
  ...times.map((time) => `Transfer\tCurrent\t${time}\t${time}\tTop up\t10\t0\tEUR\tCOMPLETED\t10`)].join("\n")));

const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** The reference: check both offsets for every single time, earliest instant first. */
function reference(time: string): string {
  const [year, month, day, hour, minute, second] = time.split(/[- :]/).map(Number) as [number, number, number, number, number, number];
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  for (const offset of [2, 1]) {
    const instant = new Date(local - offset * 3_600_000);
    const part = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    if (`${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}:${part.second}` === time) return instant.toISOString();
  }
  return "Row 2 has a nonexistent Europe/Berlin time in Started Date.";
}

function actual(time: string): string {
  try { return parse([time]).transactions[0]!.occurredAt; } catch (error) { return (error as Error).message; }
}

const text = (millis: number) => new Date(millis).toISOString().slice(0, 19).replace("T", " ");

afterEach(() => { vi.restoreAllMocks(); });

describe("Berlin statement times", () => {
  it("reads the repeated October hour as summer time and rejects the skipped March hour", () => {
    expect(["2026-10-25 01:59:59", "2026-10-25 02:00:00", "2026-10-25 02:59:59", "2026-10-25 03:00:00"].map(actual))
      .toEqual(["2026-10-24T23:59:59.000Z", "2026-10-25T00:00:00.000Z", "2026-10-25T00:59:59.000Z", "2026-10-25T02:00:00.000Z"]);
    expect(["2026-03-29 01:59:59", "2026-03-29 02:00:00", "2026-03-29 02:59:59", "2026-03-29 03:00:00"].map(actual))
      .toEqual(["2026-03-29T00:59:59.000Z", ...Array(2).fill("Row 2 has a nonexistent Europe/Berlin time in Started Date."), "2026-03-29T01:00:00.000Z"]);
  });

  it("matches a check of every time around each kind of clock change", () => {
    const changes = ["0100-01-02", "1893-04-01", "1916-04-30", "1916-05-01", "1916-10-01", "1940-04-01", "1945-04-02", "1945-05-24", "1945-09-24", "1945-11-18",
      "1946-04-14", "1946-10-07", "1947-04-06", "1947-05-11", "1947-06-29", "1947-10-05", "1948-04-18", "1949-10-02", "1979-04-01",
      "1980-04-06", "1980-09-28", "1995-03-26", "1995-09-24", "1996-03-31", "1996-10-27", "2026-03-29", "2026-10-25", "9999-12-30"];
    const times = changes.flatMap((date) => [-1, 0, 1].flatMap((day) => Array.from({ length: 48 }, (_, half) =>
      text(Date.parse(`${date}T00:00:00Z`) + day * 86_400_000 + half * 1_800_000 + (half % 3) * 29_000))));
    expect(times.map(actual)).toEqual(times.map(reference));
  });

  it("matches a check of every time on 3,000 random times", () => {
    let seed = 20261225;
    const random = () => (seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
    const from = Date.UTC(1890, 0, 1);
    const times = Array.from({ length: 3_000 }, () => text(from + Math.floor(random() * (Date.UTC(2100, 0, 1) - from) / 1_000) * 1_000));
    expect(times.map(actual)).toEqual(times.map(reference));
  });

  it("checks the time zone per day, not per row", () => {
    const format = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const day = Date.UTC(2031, 6, 1);
    parse(Array.from({ length: 2_000 }, (_, row) => text(day + (row % 10) * 86_400_000 + row * 1_000)));
    expect(format.mock.calls.length).toBeLessThanOrEqual(10 * 4);
  });

  it("stays correct after a file with more days than the cache holds", () => {
    const start = Date.UTC(2040, 0, 1, 12);
    const times = Array.from({ length: 5_000 }, (_, day) => text(start + day * 86_400_000));
    const parsed = parse([...times, ...times]).transactions.map((row) => row.occurredAt);
    const expected = times.map(reference);
    expect(parsed).toEqual([...expected, ...expected]);
  });
});
