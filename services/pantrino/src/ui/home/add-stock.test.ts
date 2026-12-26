import { expect, it, vi } from "vitest";
import { freshLocalKitchen } from "../../sync/local";
import { project } from "../../sync/project";
import type { QueuedAction } from "../../sync/model";
import { AddStockSheet } from "./sheets";

const id = "00000000-0000-4000-8000-000000000001";
vi.mock("react", () => ({
  useRef: () => ({ current: false }), useEffect: () => undefined,
  useState: (initial: unknown) => [initial],
}));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("lucide-react-native", () => ({ Plus: "Plus" }));
vi.mock("../kit", () => ({
  Sheet: "Sheet", Button: "Button", Field: "Field", T: "T", SearchField: "SearchField",
  byGroup: () => [],
}));
vi.mock("../language", () => ({ useLanguage: () => "en", useText: (text: { en: unknown }) => text.en }));
vi.mock("../theme", () => ({ useColors: () => ({}) }));

it("preserves the displayed unit when a pantry addition replays after a unit change", async () => {
  const react = await import("react");
  const state = vi.spyOn(react, "useState");
  const sync = freshLocalKitchen(() => id, "2026-12-23");
  const rice = { id, name: "Rice", unit: "g" as const, section: "", otherGroups: [], notes: "", recipeCount: 0,
    nutrition: { kcal: null, protein: null, carbs: null, fat: null } };
  const kitchen = { ...sync.kitchens[0]!, ingredients: [rice] };
  state.mockReturnValueOnce([{ type: "existing", id }, vi.fn()]).mockReturnValueOnce(["", vi.fn()]).mockReturnValueOnce(["500", vi.fn()]);
  const change = vi.fn<(action: QueuedAction) => void>();
  const sheet = AddStockSheet({ ...sync, kitchen, change, onClose: vi.fn() });
  sheet.props.footer.props.onPress();
  const action = change.mock.calls[0]![0];
  const changed = { ...kitchen, ingredients: [{ ...rice, unit: "can" as const }] };
  const replay = project({ ...sync, kitchens: [changed] }, [{ action, kitchenId: id, clientActionId: id, seq: 1, queuedAt: "2026-12-23T12:00:00Z" }]);
  expect(replay.kitchens[0]!.stock).toEqual([]);
  expect(action).toMatchObject({ type: "stock.add", amount: 500, unit: "g" });
});
