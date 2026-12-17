import { describe, expect, it, vi } from "vitest";

vi.mock("../../../products/kitchen/server-functions.js", () => ({ runKitchenAction: vi.fn() }));
vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({}), Link: () => null, useHydrated: () => true, useRouterState: () => undefined }));

const { messageOf } = await import("../../../products/kitchen/ui/kit.js");
const { KitchenError } = await import("../../../products/kitchen/domain.js");

/** What a server function error looks like in the browser: a plain Error with the server's own properties copied over. */
function fromServer(message: string, code: string): Error {
  return Object.assign(new Error(message), { name: "KitchenError", code });
}

describe("kitchen error messages", () => {
  it.each([
    ["not_found", "Das gibt es in der Küche nicht mehr. Lade die Seite neu und versuche es dann erneut."],
    ["forbidden", "Diese Änderung kannst du nicht machen."],
    ["invalid", "Prüfe deine Eingabe und versuche es dann erneut."],
    ["conflict", "Das passt nicht zu dem, was schon in der Küche ist. Prüfe es und versuche es dann erneut."]
  ])("shows German text for the %s code", (code, message) => {
    expect(messageOf(fromServer("Some English sentence.", code), "de")).toBe(message);
  });

  it("keeps the server's own sentence for English readers", () => {
    expect(messageOf(new KitchenError("Pasta already has Salt.", "conflict"), "en")).toBe("Pasta already has Salt.");
  });

  it("uses the English code message when the server's sentence is technical", () => {
    expect(messageOf(fromServer("TypeError: x is undefined", "not_found"), "en")).toBe("This is no longer in the kitchen. Reload the page, then try again.");
  });

  it.each([
    ["an unknown code", fromServer("Something new happened.", "rate_limited")],
    ["a database code", fromServer("duplicate key value violates unique constraint", "23505")],
    ["no code", new Error("Kitchen runtime is unavailable.")],
    ["a non-error", "boom"]
  ])("falls back to the German generic message for %s", (_, error) => {
    expect(messageOf(error, "de")).toBe("Prüfe die Verbindung und versuche es dann erneut.");
  });
});
