import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import type { DaySummary } from "../../../products/bodyshop/domain.js";
import { IMPORT_SHEETS, planImport, reconcile } from "../../../products/bodyshop/import/plan.js";
import { type Cell, readWorkbook, type Sheet } from "../../../products/bodyshop/import/workbook.js";
import { entryNutrients } from "../../../products/bodyshop/model/day.js";
import { eatingWorkbook, HEADERS, row, workbook } from "./workbook-fixture.js";

vi.mock("fflate", { spy: true });

const plan = (bytes: Uint8Array) => planImport(readWorkbook(bytes, IMPORT_SHEETS));

describe("Bodyshop workbook import", () => {
  it.each(["1", "true"])("rejects date1904=%s before previewing shifted dates", (flag) => {
    const files = unzipSync(eatingWorkbook());
    const xml = strFromU8(files["xl/workbook.xml"]!);
    const withEpoch = (value: string) => zipSync({
      ...files, "xl/workbook.xml": strToU8(xml.replace("<sheets>", `<workbookPr date1904="${value}"/><sheets>`)),
    });
    expect(plan(withEpoch("0")).records.weight[0]?.record.day).toBe("2026-09-22");
    expect(() => plan(withEpoch(flag))).toThrow(/1904 date system/);
  });

  it("turns every source row into a record, with dates, ranges, comments, and aliases read the way the sheet shows them", () => {
    const result = plan(eatingWorkbook());
    expect(result.errors).toEqual([]);
    expect(Object.fromEntries(Object.entries(result.records).map(([kind, list]) => [kind, list.length]))).toEqual({ food: 2, entry: 2, template: 2, weight: 1, checkin: 1, allocation: 0, setting: 1 });

    const [butter, cake] = result.records.entry.map((one) => one.record);
    expect(butter).toMatchObject({ day: "2026-09-22", meal: "Breakfast", amount: 14, range: 0.05, notes: "Comment on Ref fiber: Label says 0 g fiber." });
    expect(entryNutrients(butter!).kcal).toBeCloseTo(100.24);
    expect(result.records.entry[0]!.source).toBe("Food Log!2");

    // Typed totals become the entry's own snapshot, so the day keeps the values the sheet showed.
    expect(cake).toMatchObject({ range: 0.35, fiberRange: 0.35, reference: { amount: 30, unit: "g", nutrients: { kcal: 97.8, protein: 2.1 } } });
    expect(entryNutrients(cake!).kcal).toBeCloseTo(97.8);
    expect(result.warnings.map((note) => note.source)).toContain("Food Log!3");

    const [savedButter, semmel] = result.records.food.map((one) => one.record);
    expect(savedButter).toMatchObject({ fullSize: { amount: 250, unit: "g" }, container: "pack", verified: "2026-10-01" });
    expect(semmel!.verified).toBeNull();
    expect(result.warnings.some((note) => note.source === "Foods!3" && note.message.includes("about October"))).toBe(true);

    expect(result.records.template[0]!.record).toMatchObject({ aliases: ["normal breakfast", "usual breakfast"], quantity: "Variable", effectiveFrom: "2026-09-17" });
    expect(result.records.checkin[0]!.record).toMatchObject({ reported: "Complete", override: null, steps: 8000 });
  });

  it("stops on a missing sheet or column and names it", () => {
    const result = plan(workbook({ "Food Log": [HEADERS["Food Log"].filter((header) => header !== "Meal"), row("Food Log", {})] }));
    expect(result.errors.map((note) => note.message)).toEqual(expect.arrayContaining([`The column "Meal" is missing.`, `The sheet "Foods" is missing.`]));
  });

  it("refuses calendar days that do not exist and names the row", () => {
    const templates = (day: string) => plan(workbook({ "Meal Templates": [[...HEADERS["Meal Templates"]], row("Meal Templates", { Template: "Lunch", "Food / alias": "Rice", Meal: "Lunch", "Effective from": day })] }));
    for (const day of ["2026-02-30", "2026-02-29", "2026-13-01", "2026-00-10"]) {
      const result = templates(day);
      expect(result.records.template, day).toEqual([]);
      expect(result.errors).toContainEqual({ source: "Meal Templates!2", message: "The effective date is not a date." });
    }
    expect(templates("2028-02-29").records.template[0]!.record.effectiveFrom).toBe("2028-02-29");
  });

  it("stops on a second check-in for the same day and names both rows", () => {
    const result = plan(workbook({ "Check-ins": [[...HEADERS["Check-ins"]],
      row("Check-ins", { Date: 46287, "Completion override": "Complete" }), row("Check-ins", { Date: 46288 }), row("Check-ins", { Date: "2026-09-22", "Completion override": "Partial" })] }));
    expect(result.errors).toContainEqual({ source: "Check-ins!4", message: "Check-ins!2 is already the check-in for 2026-09-22. Keep one row for each day." });
    expect(result.records.checkin.map((one) => one.source)).toEqual(["Check-ins!2", "Check-ins!3"]);
  });

  it.each(["../comments/comment1.xml", "/xl/comments/comment1.xml"])("reads comments where other programs store them: %s", (target) => {
    const { "xl/comments1.xml": part, ...files } = unzipSync(eatingWorkbook());
    const relations = "xl/worksheets/_rels/sheet1.xml.rels";
    files[relations] = strToU8(strFromU8(files[relations]!).replace("../comments1.xml", target));
    const moved = zipSync({ ...files, "xl/comments/comment1.xml": part! });
    expect(readWorkbook(moved, IMPORT_SHEETS).get("Food Log")!.comments).toEqual(new Map([["AA2", "Label says 0 g fiber."]]));
  });

  it("counts workbook metadata and worksheets against one extraction limit", async () => {
    const bytes = workbook({ Weight: [HEADERS.Weight] });
    // Report large sizes to the real filter without allocating large XML files.
    const { unzipSync: unzip } = await vi.importActual<typeof import("fflate")>("fflate");
    await vi.mocked(unzipSync).withImplementation((data, options) => unzip(data, {
      filter: (file) => options!.filter!({ ...file, originalSize: 60 * 1024 * 1024 }),
    }), () => {
      expect(() => readWorkbook(bytes, [])).not.toThrow();
      expect(() => readWorkbook(bytes, ["Weight"])).toThrow(expect.objectContaining({ code: "too_large" }));
    });
  });

  it("refuses a file that is not a workbook", () => {
    expect(() => plan(new TextEncoder().encode("Date,Food\n2026-11-03,Apple"))).toThrow("not a readable xlsx workbook");
  });

  it("names each day and value where Bodyshop and the sheet differ", () => {
    const summary = { day: "2026-09-22", kcal: 200, protein: 10, carbs: 20, fat: 5, fiber: null, low: { kcal: null, protein: null, carbs: null, fat: null, fiber: null }, high: { kcal: null, protein: null, carbs: null, fat: null, fiber: null }, check: "Review Food Log checks", status: "Complete", basis: "", entries: 2, coverage: 0.5, evidence: "" } as DaySummary;
    const values = { kcal: 200.004, protein: 12, carbs: 20, fat: 5, fiber: null, kcalLow: null, kcalHigh: null, proteinLow: null, proteinHigh: null, carbsLow: null, carbsHigh: null, fatLow: null, fatHigh: null, fiberLow: null, fiberHigh: null, status: "Complete", check: "Review Food Log checks", entries: 2, coverage: 0.5 };
    const result = reconcile({ sheetDays: [{ day: "2026-09-22", values }], sheetWeights: [{ day: "2026-09-22", actual: 104.2, trend: 104.2 }] }, [summary], [{ day: "2026-09-22", actual: 104.2, trend: 104.1 }]);
    expect(result.differences).toEqual([{ day: "2026-09-22", field: "protein", sheet: 12, bodyshop: 10 }]);
    expect(result).toMatchObject({ days: 1, matchingDays: 0, weights: 1, matchingWeights: 0 });
    expect(result.weightDifferences).toEqual([{ day: "2026-09-22", field: "trend weight", sheet: 104.2, bodyshop: 104.1 }]);
  });

  describe("comments", () => {
    const text = (value: string): Cell => ({ value, type: "str", formula: false });
    /** A Settings sheet with `rows` data rows. `Notes` heads two columns, as a careless copy would leave it. */
    const settings = (rows: number, comments: ReadonlyMap<string, string>): Sheet => ({ name: "Settings", comments, rows: new Map([
      [1, new Map([["A", text("Setting")], ["B", text("Value")], ["C", text("Unit")], ["D", text("Notes")], ["E", text("Notes")]])],
      ...Array.from({ length: rows }, (_, index) => [index + 2, new Map([["A", text(`Setting ${index}`)], ["E", text(index % 3 ? "" : "Typed note")]])] as const)
    ]) });
    const notes = (sheet: Sheet) => planImport(new Map([["Settings", sheet]])).records.setting.map((one) => one.record.notes);

    /** The reference: scan every comment for each row. */
    function reference(sheet: Sheet, row: number): string {
      const names = new Map([...sheet.rows.get(1)!].map(([column, cell]) => [cell.value, column]));
      const headers = new Map([...names].map(([name, column]) => [column, name]));
      return [...sheet.comments].filter(([ref]) => Number(/\d+/.exec(ref)?.[0]) === row)
        .map(([ref, value]) => `Comment on ${headers.get(/^[A-Z]+/.exec(ref)?.[0] ?? "") ?? ref}: ${value}`).join("\n");
    }

    it("keeps every comment's text and file order, as a scan per row did", () => {
      let seed = 20261225;
      const pick = (count: number) => Math.floor((seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32 * count);
      for (let round = 0; round < 40; round += 1) {
        const refs = ["A", "B", "D", "E", "ZZ", "a", "$A$", "", "A0"];
        const comments = new Map(Array.from({ length: pick(80) }, (_, index) => [`${refs[pick(refs.length)]}${pick(8) ? pick(24) : ""}`, pick(6) ? `Note ${index}\nsecond line` : ""]));
        const sheet = settings(20, comments);
        expect(notes(sheet)).toEqual(Array.from({ length: 20 }, (_, index) => [index % 3 ? "" : "Typed note", reference(sheet, index + 2)].filter(Boolean).join("\n")));
      }
    });

    it("reads the comments once, however many rows there are", () => {
      let reads = 0;
      class Counted extends Map<string, string> {
        override [Symbol.iterator]() { reads += 1; return super[Symbol.iterator](); }
      }
      const comments = new Counted(Array.from({ length: 500 }, (_, index) => [`A${index + 2}`, `Note ${index}`]));
      reads = 0;
      expect(notes(settings(500, comments))[499]).toBe("Comment on Setting: Note 499");
      expect(reads).toBe(1);
    });
  });
});
