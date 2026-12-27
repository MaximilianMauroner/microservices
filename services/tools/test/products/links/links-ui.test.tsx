// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShortLinksManager } from "../../../products/links/ui.js";
import type { ShortLinkWithVisits } from "../../../products/links/domain.js";

const mocks = vi.hoisted(() => ({ rowRenders: 0, router: { invalidate: vi.fn() }, create: vi.fn(), update: vi.fn(), setEnabled: vi.fn(), toast: vi.fn(), remove: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => mocks.router }));
vi.mock("../../../products/links/server-functions.js", () => ({ createShortLink: mocks.create, updateShortLink: mocks.update, setShortLinkEnabled: mocks.setEnabled, deleteShortLink: mocks.remove }));
vi.mock("../../../platform/ui/components/ui/toast.js", () => ({ toast: { add: mocks.toast } }));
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
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetAllMocks(); });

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
  expect(mocks.update).toHaveBeenLastCalledWith({ data: { currentSlug: "link-0", createdAt: "2026-12-01T00:00:00.000Z", slug: "link-0", targetUrl: "https://example.com/0", note: "typed offline" } });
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

it("sends only the switch, so an outdated page cannot clear a schedule set elsewhere", async () => {
  await show(makeLinks(1));
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Pause /s/link-0"]')!.click());
  expect(mocks.setEnabled).toHaveBeenCalledExactlyOnceWith({ data: { slug: "link-0", createdAt: "2026-12-01T00:00:00.000Z", enabled: false } });
  expect(mocks.update).not.toHaveBeenCalled();
});

it("sends the publish time only when it was changed, and null when it was removed", async () => {
  mocks.update.mockResolvedValue({ slug: "link-0" });
  await show([{ ...makeLinks(1)[0]!, publishAt: "2999-01-02T03:04:56.789Z" }]);
  await click("Edit /s/link-0");
  await type("note", "only the note");
  await submit();
  expect(mocks.update.mock.lastCall![0].data).toMatchObject({ note: "only the note", publishAt: undefined, enabled: undefined });
  await click("Edit /s/link-0");
  await type("publish-at", "");
  await submit();
  expect(mocks.update.mock.lastCall![0].data.publishAt).toBeNull();
});

it("drops the Scheduled badge when the publish time comes", async () => {
  vi.useFakeTimers({ now: new Date("2026-12-26T07:59:00Z") });
  await show([{ ...makeLinks(1)[0]!, publishAt: "2026-12-26T08:00:00.000Z" }, { ...makeLinks(2)[1]!, publishAt: "2027-06-01T08:00:00.000Z" }]);
  expect(document.body.textContent!.match(/Scheduled/g)).toHaveLength(2);
  await act(async () => vi.advanceTimersByTimeAsync(60_010));
  expect(document.body.textContent!.match(/Scheduled/g)).toHaveLength(1);
});

it("keeps a slow save's result out of another link's dialog", async () => {
  for (const outcome of ["saved", "failed"] as const) {
    let settle!: () => void;
    mocks.update.mockImplementationOnce(() => new Promise((resolve, reject) => { settle = () => outcome === "saved" ? resolve({ slug: "link-0" }) : reject(new TypeError("Failed to fetch")); }));
    await show(makeLinks(2));
    await click("Edit /s/link-0");
    await submit();
    await click("Cancel");
    await click("Edit /s/link-1");
    await type("note", "still typing");
    await act(async () => settle());
    expect(values()).toEqual(["link-1", "https://example.com/1", "still typing"]);
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(mocks.toast.mock.lastCall![0].type).toBe(outcome === "saved" ? "success" : "error");
    await click("Cancel");
  }
});

it("refuses a publish time that the clock change skips", async () => {
  await show(makeLinks(1));
  await click("Edit /s/link-0");
  await type("publish-at", "2027-03-28T02:30");
  // In a skipped hour the browser moves the moment, so its offset no longer leads back to the typed time.
  const offset = new Date("2027-03-28T02:30").getTimezoneOffset();
  const moved = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(offset - 60);
  await submit();
  moved.mockRestore();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("does not exist");
  expect(field("publish-at").value).toBe("2027-03-28T02:30");
  expect(mocks.update).not.toHaveBeenCalled();
});

it("says which link it deletes, so a reused address is not mistaken for it", async () => {
  await show(makeLinks(1));
  await click("Delete /s/link-0");
  await click("Delete link");
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({ data: { slug: "link-0", createdAt: "2026-12-01T00:00:00.000Z" } });
});

it("opens a new link with the address that the Android app shared, and creates nothing by itself", async () => {
  await act(async () => root.render(<ShortLinksManager links={[]} publicOrigin="https://tools.example" sharedUrl="https://example.com/shared?a=1" />));
  expect(document.body.textContent).toContain("New short link");
  expect(values()).toEqual(["", "https://example.com/shared?a=1", ""]);
  expect(mocks.create).not.toHaveBeenCalled();
});
