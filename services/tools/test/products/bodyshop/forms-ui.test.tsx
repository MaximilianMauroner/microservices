// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SavedFood } from "../../../products/bodyshop/domain.js";
import { SETTING_DEFAULTS, SETTING_LABELS } from "../../../products/bodyshop/settings.js";

const run = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }), Link: () => null }));
vi.mock("../../../products/bodyshop/server-functions.js", () => ({ runBodyshopAction: run }));
vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));
vi.mock("../../../platform/ui/components/ui/toast.js", () => ({ toast: { add: vi.fn() } }));

const { FoodsPage, foodErrors } = await import("../../../products/bodyshop/ui/foods.js");
const { SettingsPage, sendWorkbook } = await import("../../../products/bodyshop/ui/settings.js");

const oats: SavedFood = { id: "food-1", name: "Oats", brand: "", amount: 100, unit: "g", nutrients: { kcal: 380, protein: 13, carbs: 60, fat: 7, fiber: 10 }, notes: "", fullSize: null, container: "", fullSizeNotes: "", source: "", sourceReference: "", verified: null, confidence: "", range: null, fiberRange: null, fiberNotes: "" };

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); document.body.innerHTML = ""; });

async function show(element: ReactElement, check: () => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(element));
    await check();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text)!;
const input = (label: string) => [...document.querySelectorAll("label")].find((node) => node.querySelector("span")?.textContent === label)!.querySelector("input")!;
async function type(target: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("saved food form", () => {
  it("names every malformed number field instead of saving it as empty", () => {
    const valid = { amount: "100", kcal: "380", protein: "", carbs: "", fat: "", fiber: "", range: "", fiberRange: "", fullAmount: "" };
    expect(Object.values(foodErrors(valid)).filter(Boolean)).toEqual([]);
    const errors = foodErrors({ ...valid, protein: "12g", fiber: "-1", range: "five", fiberRange: "900", fullAmount: "0", amount: "" });
    expect(errors).toMatchObject({
      protein: "Enter a number or leave it empty.", fiber: "Enter 0 or more, or leave it empty.", range: "Enter a number or leave it empty.",
      fiberRange: "Enter a percentage from 0 to 500, or leave it empty.", fullAmount: "Enter a size above 0, or leave it empty.",
      amount: "Enter the amount the values are for, above 0."
    });
    expect(errors.kcal).toBeUndefined();
  });

  it("blocks the save while a field holds a typo and describes the field with its error", () => show(<FoodsPage foods={[oats]} />, async () => {
    run.mockResolvedValue({});
    await act(async () => [...document.querySelectorAll("button")].find((node) => node.textContent?.includes("Oats"))!.click());
    const protein = input("Protein (g)");
    await type(protein, "13,5x");
    expect(button("Save").disabled).toBe(true);
    expect(protein.getAttribute("aria-invalid")).toBe("true");
    const note = document.getElementById(protein.getAttribute("aria-describedby")!);
    expect(note?.textContent).toBe("Enter a number or leave it empty.");
    expect(document.body.textContent).toContain("Fix the marked fields to save.");

    await type(protein, "13,5");
    expect(protein.getAttribute("aria-invalid")).toBeNull();
    expect(button("Save").disabled).toBe(false);
    await act(async () => button("Save").click());
    expect(run).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "food.save", id: "food-1", nutrients: expect.objectContaining({ protein: 13.5 }) }) });
  }));

  it("links a hint to its control", () => show(<FoodsPage foods={[]} />, async () => {
    await act(async () => button("New food").click());
    const range = input("Range ± %");
    expect(document.getElementById(range.getAttribute("aria-describedby")!)?.textContent).toBe("5 for a label, 25 for a guess.");
    expect(range.getAttribute("aria-invalid")).toBeNull();
  }));
});

describe("profile", () => {
  const data = {
    settings: SETTING_DEFAULTS, labels: SETTING_LABELS, rows: [], imports: [],
    profile: { birthday: "1990-05-01", sex: null }
  } as unknown as Parameters<typeof SettingsPage>[0]["data"];

  it("warns before import about weights on a day without food", async () => {
    const { previewImport } = await import("../../../products/bodyshop/service.js");
    const { HEADERS, workbook, row } = await import("./workbook-fixture.js");
    const sheets = Object.fromEntries(Object.entries(HEADERS).map(([name, headers]) => [name, [[...headers]]]));
    const bytes = workbook({ ...sheets,
      Weight: [[...HEADERS.Weight], ...[80, 82].map((kg) => row("Weight", { Date: 46287, "Weight (kg)": kg }))],
      "Food Log": [[...HEADERS["Food Log"]], row("Food Log", { Date: 46288, Meal: "Snack", Food: "Cake", Amount: 30, Unit: "g", Calories: 98 })]
    });
    const scope = {
      imports: async () => [], changedImports: async () => ({ records: 0, edits: 0 }),
      native: async (kind: string) => kind === "weight" ? [{ day: "2026-09-22", kg: 80 }] : []
    } as unknown as Parameters<typeof previewImport>[0];
    const preview = await previewImport(scope, bytes, "test.xlsx", new Date("2026-09-24T12:00:00Z"));
    expect(preview.errors).toEqual([]);
    const fetchPreview = vi.fn(async () => Response.json(preview));
    vi.stubGlobal("fetch", fetchPreview);
    await show(<SettingsPage data={data} />, async () => {
      const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(picker, "files", { value: [new File([], "test.xlsx")] });
      await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(document.body.textContent).toContain("1 weight in Bodyshop");
      expect(fetchPreview).toHaveBeenCalledTimes(1);
      expect(preview.overlap).toEqual({ weights: 1, entries: 0, days: ["2026-09-22"] });
    });
  });

  it("does not save the birthday while the height is not a number", () => show(<SettingsPage data={data} />, async () => {
    run.mockResolvedValue({});
    const saveProfile = () => [...document.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === "You")!.querySelector<HTMLButtonElement>("button:not([role=radio])")!;
    await type(input("Birthday"), "1991-05-01");
    await type(input("Height in cm"), "18O");
    expect(saveProfile().disabled).toBe(true);
    expect(input("Height in cm").getAttribute("aria-invalid")).toBe("true");
    expect(document.body.textContent).toContain("Enter your height in cm, between 50 and 260.");
    expect(document.body.textContent).toContain("Fix the height to save.");

    await type(input("Height in cm"), "180");
    expect(saveProfile().disabled).toBe(false);
    await act(async () => saveProfile().click());
    expect(run).toHaveBeenNthCalledWith(1, { data: { type: "profile.update", birthday: "1991-05-01", sex: null } });
    expect(run).toHaveBeenNthCalledWith(2, { data: { type: "settings.update", values: { heightCm: 180 } } });
  }));
});

describe("workbook upload", () => {
  const form = () => new FormData();

  it("explains a network failure instead of showing the browser's error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(sendWorkbook("/api/bodyshop/import/preview", form())).rejects.toThrow("Bodyshop could not reach the server. Check the connection, then choose the file again.");
  });

  it("keeps the server's workbook check and hides technical bodies", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "invalid", message: "The workbook has no Daily sheet." }), { status: 400 })));
    await expect(sendWorkbook("/x", form())).rejects.toThrow("The workbook has no Daily sheet.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 })));
    await expect(sendWorkbook("/x", form())).rejects.toThrow("The workbook could not be read. Download it again as Microsoft Excel (.xlsx) and choose it here.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "authentication_required" }), { status: 401 })));
    await expect(sendWorkbook("/x", form())).rejects.toThrow("Your session ended. Sign in again, then choose the file again.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not json", { status: 200 })));
    await expect(sendWorkbook("/x", form())).rejects.toThrow("The server's answer could not be read. Choose the file again.");
  });
});

it.each([false, true])("accepts corrected HealthKit sleep unless edited manually (manual=%s)", async (manual) => {
  const { TodayPage } = await import("../../../products/bodyshop/ui/today.js");
  const { fillHealthCheckIns, updateDay } = await import("../../../products/bodyshop/service.js");
  const day = "2026-09-22";
  let saved: Awaited<ReturnType<typeof updateDay>> | undefined;
  const scope = {
    exclusive: (work: (value: unknown) => Promise<void>) => work(scope),
    list: async () => saved ? [saved] : [],
    save: async ([change]: { record: Awaited<ReturnType<typeof updateDay>> }[]) => { saved = change!.record; }
  } as unknown as Parameters<typeof updateDay>[0];
  const sync = (sleep: number) => fillHealthCheckIns(scope, [{ day, sleep, sleepProvider: "healthkit" }]);
  await sync(7);
  const data = { day, today: day, checkIn: saved, entries: [], foods: [], templates: [], weights: [],
    targets: { kcal: 2000, protein: 100, carbs: 200, fat: 80, fiber: 25 } } as unknown as Parameters<typeof TodayPage>[0]["data"];
  await show(<TodayPage data={data} />, async () => {
    run.mockResolvedValue({});
    await act(async () => button("Check in: training, sleep, hunger").click());
    await type(input("Training"), "Run");
    if (manual) await type(input("Sleep (h)"), "6");
    await act(async () => button("Save check-in").click());
    const { type: _, ...patch } = run.mock.calls[0]![0].data;
    await updateDay(scope, patch);
    await sync(8);
    expect(saved).toMatchObject({ training: "Run", sleep: manual ? 6 : 8, sleepProvider: manual ? null : "healthkit" });
    expect(patch).toEqual({ day, training: "Run", ...(manual ? { sleep: 6 } : {}) });
  });
});
