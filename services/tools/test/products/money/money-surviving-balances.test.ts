import { describe, expect, it } from "vitest";
import { REVOLUT_CASH_FORMAT, REVOLUT_SAVINGS_FORMAT, SPARKASSE_CASH_FORMAT } from "../../../products/money/money-import-domain.js";
import { survivingBalances, type SurvivingBalanceRow } from "../../../products/money/money-surviving-balances.js";

const row = (sourceRow: number, openingMinor: number, balanceMinor: number, extra: Partial<SurvivingBalanceRow> = {}): SurvivingBalanceRow => ({
  importId: "a", format: REVOLUT_SAVINGS_FORMAT, ownRowNumbers: false, accountId: "cash", date: "2026-01-31",
  observedAt: new Date("2026-01-31T12:00:00Z"), sourceRow, openingMinor, balanceMinor, currency: "EUR", ...extra
});
const values = (...rows: SurvivingBalanceRow[]) => survivingBalances(rows).map((item) => item.balance?.valueMinor);

describe("balances of the statements that stay", () => {
  it("follows the movements when the row numbers come from different files", () => {
    expect(values(row(9, 0, 10), row(2, 10, 30), row(8, 30, 5))).toEqual([5]);
  });

  it("keeps the file's own order when all rows are its own, newest first for Sparkasse", () => {
    const own = { ownRowNumbers: true };
    expect(values(row(2, 0, 10, own), row(3, 10, 0, own))).toEqual([0]);
    expect(values(row(17, 10, 0, { ...own, format: SPARKASSE_CASH_FORMAT }), row(18, 0, 10, { ...own, format: SPARKASSE_CASH_FORMAT }))).toEqual([0]);
  });

  it("uses the Sparkasse booking order, not the value date", () => {
    const early = { format: SPARKASSE_CASH_FORMAT, observedAt: new Date("2026-01-30T12:00:00Z") };
    expect(values(row(18, 0, 10, { format: SPARKASSE_CASH_FORMAT }), row(17, 10, 15, early))).toEqual([15]);
  });

  it("decides a day that cancels out from the day before, and otherwise not at all", () => {
    const day = [row(5, 3, 13), row(2, 13, 3)];
    expect(values(...day)).toEqual([undefined]);
    expect(values(row(4, 0, 3, { date: "2026-01-30" }), ...day)).toEqual([3, 3]);
    expect(values(row(4, 0, 99, { date: "2026-01-30" }), ...day)).toEqual([99, undefined]);
  });

  it("does not guess when the movements do not connect", () => {
    expect(values(row(2, 0, 10), row(3, 50, 60))).toEqual([undefined]);
    expect(values(row(2, 0, 10), row(3, 50, 60), row(4, 60, 50))).toEqual([undefined]);
  });

  it("takes the later moment, then the newer import, and lets a later moment settle an open one", () => {
    const at = (hour: number) => ({ format: REVOLUT_CASH_FORMAT, observedAt: new Date(`2026-01-31T${hour}:00:00Z`) });
    const b = { importId: "b" };
    expect(values(row(2, 0, 150, at(15)), row(2, 0, 100, { ...at(10), ...b }))).toEqual([150]);
    expect(values(row(2, 0, 150, at(15)), row(2, 0, 160, { ...at(15), ...b }))).toEqual([160]);
    const open = [row(2, 0, 10, at(10)), row(3, 10, 0, at(10))];
    expect(values(...open, row(2, 0, 100, { ...at(11), ...b }))).toEqual([100]);
    expect(values(...open, row(2, 0, 100, { ...at(9 + 1), ...b }))).toEqual([100]);
  });
});
