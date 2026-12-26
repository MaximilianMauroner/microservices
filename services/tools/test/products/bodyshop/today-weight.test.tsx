// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { WeightReading } from "../../../products/bodyshop/domain.js";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }), Link: ({ children }: { children: unknown }) => children }));
vi.mock("../../../products/bodyshop/server-functions.js", () => ({ runBodyshopAction: vi.fn() }));
const { DayPanel } = await import("../../../products/bodyshop/ui/today.js");

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

async function weightCard(readings: readonly [number, WeightReading["source"]][]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const weights = readings.map(([kg, source], index) => ({ id: `w${index}`, day: "2026-12-20", time: null, kg, source }));
  await act(async () => root.render(<DayPanel data={{ day: "2026-12-20", weights, checkIn: null, summary: null } as never} onCheckIn={() => undefined} />));
  const card = document.querySelector('[aria-label="Weight"]')!, result = { title: card.querySelector("h2")!.textContent, value: card.querySelector("h2")!.nextElementSibling!.textContent, readings: card.querySelector("ul")?.textContent ?? null };
  await act(async () => root.unmount());
  return result;
}

it("shows what was measured, without estimates", async () => {
  expect(await weightCard([[80, "Reported"], [82, "Estimated"]] as never)).toEqual({ title: "Weight", value: "80.0 kg", readings: "80.0 kg ×82.0 kg estimated ×" });
  expect(await weightCard([[80, "Reported"], [81, "Reported"], [90, "Estimated"]] as never)).toMatchObject({ title: "Day average", value: "80.5 kg" });
  expect(await weightCard([[82, "Estimated"]] as never)).toEqual({ title: "Weight", value: "Not weighed", readings: "82.0 kg estimated ×" });
});
