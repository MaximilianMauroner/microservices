// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShortLinksManager } from "../../../products/links/ui.js";
import type { ShortLinkWithVisits } from "../../../products/links/domain.js";

const mocks = vi.hoisted(() => ({ rowRenders: 0, router: { invalidate: vi.fn() }, create: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => mocks.router }));
vi.mock("../../../products/links/server-functions.js", () => ({ createShortLink: mocks.create, updateShortLink: mocks.update, deleteShortLink: mocks.remove }));
vi.mock("../../../platform/ui/components/ui/toast.js", () => ({ toast: { add: vi.fn() } }));
// Every row draws exactly one chart, so counting charts counts row renders.
vi.mock("../../../products/links/visit-chart.js", () => ({ VisitChart: () => { mocks.rowRenders++; return null; } }));

const makeLinks = (count: number): ShortLinkWithVisits[] => Array.from({ length: count }, (_, index) => ({
  slug: `link-${index}`, targetUrl: `https://example.com/${index}`, note: `note ${index}`, enabled: true, clicks: 0,
  createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", recent: []
}));

let host: HTMLElement;
let root: Root;
const show = (links: ShortLinkWithVisits[]) => act(async () => root.render(<ShortLinksManager links={links} publicOrigin="https://tools.example" />));
const field = (name: "slug" | "target" | "note" | "publish-at") => document.querySelector<HTMLInputElement>(`#short-link-${name}`)!;
const values = () => [field("slug").value, field("target").value, field("note").value];
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === name)!;
const click = (name: string) => act(async () => button(name).click());
const submit = () => act(async () => document.querySelector("form")!.requestSubmit());
const type = (name: "slug" | "target" | "note" | "publish-at", value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(name), value);
  field(name).dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("does not re-render the rows while the dialog opens, is typed in, or closes", async () => {
  const links = makeLinks(10);
  await show(links);
  mocks.rowRenders = 0;
  await click("New link");
  for (const value of ["a", "ab", "abc"]) for (const name of ["slug", "target", "note"] as const) await type(name, value);
  expect(values()).toEqual(["abc", "abc", "abc"]);
  await click("Cancel");
  expect(mocks.rowRenders).toBe(0);
  await show(makeLinks(10));
  expect(mocks.rowRenders).toBe(10);
});

it("prefills Edit, warns about a changed address, and starts New empty afterwards", async () => {
  await show(makeLinks(2));
  await click("Edit /s/link-1");
  expect(document.body.textContent).toContain("Edit short link");
  expect(values()).toEqual(["link-1", "https://example.com/1", "note 1"]);
  expect(document.activeElement).toBe(field("slug"));
  expect(document.body.textContent).not.toContain("will stop working");
  await type("slug", "Renamed");
  expect(field("slug").value).toBe("renamed");
  expect(document.body.textContent).toContain("/s/link-1 will stop working.");
  await click("Cancel");
  expect(document.querySelector("form")).toBeNull();
  await click("New link");
  expect(document.body.textContent).toContain("New short link");
  expect(values()).toEqual(["", "", ""]);
});

it("never carries one link's draft over to another", async () => {
  await show(makeLinks(2));
  await click("Edit /s/link-0");
  await type("slug", "changed");
  await click("Edit /s/link-1");
  expect(values()).toEqual(["link-1", "https://example.com/1", "note 1"]);
});

it("keeps the draft when the list refreshes behind the dialog", async () => {
  await show(makeLinks(2));
  await click("Edit /s/link-0");
  await type("note", "half typed");
  await show(makeLinks(3));
  expect(values()).toEqual(["link-0", "https://example.com/0", "half typed"]);
});

it("keeps the draft when the connection drops, then saves it on retry", async () => {
  let drop!: (reason: Error) => void;
  mocks.update.mockImplementationOnce(() => new Promise((_, reject) => { drop = reject; }));
  mocks.update.mockResolvedValueOnce({ slug: "link-0" });
  await show(makeLinks(1));
  await click("Edit /s/link-0");
  await type("note", "typed offline");
  await submit();
  expect(button("Saving…").disabled).toBe(true);
  await act(async () => drop(new TypeError("Failed to fetch")));
  expect(document.querySelector("[role=alert]")?.textContent).toBeTruthy();
  expect(values()).toEqual(["link-0", "https://example.com/0", "typed offline"]);
  await submit();
  expect(mocks.update).toHaveBeenLastCalledWith({ data: { currentSlug: "link-0", slug: "link-0", targetUrl: "https://example.com/0", note: "typed offline", enabled: true } });
  expect(mocks.router.invalidate).toHaveBeenCalledOnce();
  expect(document.querySelector("form")).toBeNull();
});

it("saves the publish time typed in the dialog and shows it when editing again", async () => {
  mocks.update.mockResolvedValue({ slug: "link-0" });
  await show(makeLinks(1));
  await click("Edit /s/link-0");
  await type("publish-at", "2999-01-02T03:04");
  await submit();
  const publishAt = new Date("2999-01-02T03:04").toISOString();
  expect(mocks.update).toHaveBeenLastCalledWith({ data: expect.objectContaining({ currentSlug: "link-0", publishAt }) });

  await show([{ ...makeLinks(1)[0]!, publishAt }]);
  expect(document.body.textContent).toContain("Scheduled");
  await click("Edit /s/link-0");
  expect(field("publish-at").value).toBe("2999-01-02T03:04");
});
