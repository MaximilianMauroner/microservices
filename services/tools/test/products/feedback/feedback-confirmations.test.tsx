// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedbackSubmission, PersonalFeedbackForm } from "../../../products/feedback/domain.js";

const api = vi.hoisted(() => ({ older: vi.fn(), share: vi.fn(), save: vi.fn(), leave: vi.fn(), deleteForm: vi.fn(), deleteResponse: vi.fn(), updateResponse: vi.fn(), rotate: vi.fn(), status: vi.fn(), navigate: vi.fn(), invalidate: vi.fn(), blocker: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useRouter: () => ({ invalidate: api.invalidate }), useNavigate: () => api.navigate, useBlocker: api.blocker }));
vi.mock("../../../platform/ui/components/app-shell.js", () => ({ AppShell: () => null }));
vi.mock("../../../products/feedback/server-functions.js", () => ({ getOlderFeedbackResponses: api.older, createFeedbackForm: vi.fn(), deleteFeedbackForm: api.deleteForm, deleteFeedbackSubmission: api.deleteResponse, duplicateFeedbackForm: vi.fn(), leaveFeedbackForm: api.leave, shareFeedbackForm: api.share, unshareFeedbackForm: vi.fn(), rotateFeedbackToken: api.rotate, setFeedbackFormStatus: api.status, updateFeedbackForm: api.save, updateFeedbackSubmission: api.updateResponse }));
import { FeedbackHome, FeedbackInbox, FeedbackResponsePage } from "../../../products/feedback/ui.js";
import { FeedbackFormPage } from "../../../products/feedback/form-page.js";

const form: PersonalFeedbackForm = { access: "owner", sharedWith: [], id: "form-1", publicToken: "token", language: "en", title: "Workshop", introduction: "Intro", questions: [], status: "active", createdAt: "2026-09-27T08:00:00.000Z", updatedAt: "2026-09-27T08:00:00.000Z", responseCount: 2, unreadCount: 2 };
const response: FeedbackSubmission = { id: "response-1", formId: form.id, formTitle: form.title, questionSnapshot: [], answers: { identity: "Alice" }, submittedAt: "2026-09-27T08:00:00.000Z", reviewState: "unread", followUpState: "none" };
const secondResponse = { ...response, id: "response-2", answers: { identity: "Bob" } };
const secondForm = { ...form, id: "form-2", title: "Other", responseCount: 3 };

function button(text: string, scope: ParentNode = document.body) {
  const found = Array.from(scope.querySelectorAll("button")).find((item) => item.textContent?.trim() === text);
  if (!found) throw new Error(`Button not found: ${text}`);
  return found;
}
function dialog() {
  const found = document.querySelector<HTMLElement>('[role="alertdialog"]');
  if (!found) throw new Error("Confirmation dialog not found");
  return found;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function menuItems() {
  await click(document.querySelector<HTMLElement>('[aria-label="More form actions"]')!);
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((item) => item.textContent?.trim());
}
async function menuAction(text: string) {
  if (!document.querySelector('[role="menuitem"]')) await menuItems();
  const found = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent?.trim() === text);
  if (!found) throw new Error(`Menu item not found: ${text}`);
  await click(found);
}
async function key(target: EventTarget, value: string) { await act(async () => target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }))); }

describe("feedback action confirmations", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.values(api).forEach((mock) => mock.mockReset().mockResolvedValue(undefined));
    api.save.mockResolvedValue(form);
    api.rotate.mockResolvedValue(form);
    api.updateResponse.mockImplementation(async ({ data }: { data: { submissionId: string } }) => ({ ...response, id: data.submissionId, ...data }));
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  it("confirms selected response deletion by keyboard and preserves partial failures", async () => {
    api.deleteResponse.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("The server is offline."));
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[response, secondResponse]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select response from Alice"]')!);
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select response from Bob"]')!);
    await key(document.body, "Delete");
    expect(dialog().textContent).toContain("Delete 2 selected responses?");
    expect(api.deleteResponse).not.toHaveBeenCalled();
    await click(button("Cancel", dialog()));
    expect(api.deleteResponse).not.toHaveBeenCalled();
    await click(button("Delete selected…", container));
    await click(button("Delete responses", dialog()));
    expect(api.deleteResponse).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("1 deleted. The server is offline.");
    expect(container.querySelector('[aria-label="Select response from Alice"]')).toBeNull();
    expect(container.querySelector('[aria-label="Select response from Bob"]')).not.toBeNull();
  });

  it("changes only what was pressed, and shows what the other person changed meanwhile", async () => {
    const wanted = { ...response, followUpState: "wanted" } as const;
    api.updateResponse.mockResolvedValue({ ...wanted, reviewState: "reviewed", followUpState: "done" });
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[wanted]} />));
    await click(button("All", container));
    await click(button("Mark reviewed", container));
    expect(api.updateResponse).toHaveBeenCalledWith({ data: { submissionId: response.id, reviewState: "reviewed" } });
    expect(button("Reopen follow-up", container)).toBeDefined();
    api.updateResponse.mockResolvedValue(undefined);
    await click(button("Reopen follow-up", container));
    expect(api.updateResponse).toHaveBeenLastCalledWith({ data: { submissionId: response.id, followUpState: "wanted" } });
    expect(container.textContent).toContain("This response no longer exists.");
    await act(async () => root.render(<FeedbackResponsePage submission={wanted} />));
    await click(button("Follow-up done", container));
    expect(api.updateResponse).toHaveBeenLastCalledWith({ data: { submissionId: response.id, followUpState: "done" } });
  });

  it("counts and deletes only selected responses still visible after a review", async () => {
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[response, secondResponse]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select response from Alice"]')!);
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select response from Bob"]')!);
    await click(button("Mark reviewed", container));
    expect(container.textContent).toContain("1 selected");
    await click(button("Delete selected…", container));
    expect(dialog().textContent).toContain("Delete 1 selected response?");
    await click(button("Delete responses", dialog()));
    expect(api.deleteResponse).toHaveBeenCalledTimes(1);
    expect(api.deleteResponse).toHaveBeenCalledWith({ data: { submissionId: "response-2" } });
  });

  it("confirms selected form deletion by keyboard and reports the number of responses", async () => {
    api.deleteForm.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("The server is offline."));
    await act(async () => root.render(<FeedbackHome forms={[form, secondForm]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select all forms"]')!);
    await key(document.body, "Delete");
    expect(dialog().textContent).toContain("5 responses");
    await click(button("Cancel", dialog()));
    expect(api.deleteForm).not.toHaveBeenCalled();
    await key(document.body, "Delete");
    await click(button("Delete forms", dialog()));
    expect(api.deleteForm).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("1 deleted. The server is offline.");
    expect(container.querySelector('[aria-label="Select Workshop"]')).toBeNull();
    expect(container.querySelector('[aria-label="Select Other"]')).not.toBeNull();
  });

  it("selects a range of forms with Shift", async () => {
    await act(async () => root.render(<FeedbackHome forms={[form, secondForm, { ...secondForm, id: "form-3", title: "Third" }]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select Workshop"]')!);
    await act(async () => container.querySelector<HTMLInputElement>('[aria-label="Select Third"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(container.textContent).toContain("3 selected");
  });

  it("opens the delete confirmation with the Delete key right after a checkbox click", async () => {
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[response]} />));
    const checkbox = container.querySelector<HTMLInputElement>('[aria-label="Select response from Alice"]')!;
    await click(checkbox);
    await key(checkbox, "Delete");
    expect(dialog().textContent).toContain("Delete 1 selected response?");
  });

  it("ignores the Delete shortcut in editable fields", async () => {
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[response]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select response from Alice"]')!);
    const input = document.createElement("input"); container.append(input);
    await key(input, "Delete");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(api.deleteResponse).not.toHaveBeenCalled();
    input.remove();
  });

  it("deletes only the selected forms the person created", async () => {
    await act(async () => root.render(<FeedbackHome forms={[form, { ...secondForm, access: "shared" }]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select all forms"]')!);
    await click(button("Delete selected…", container));
    expect(dialog().textContent).toContain("Delete 1 selected form?");
    expect(dialog().textContent).toContain("Forms shared with you stay");
    await click(button("Delete forms", dialog()));
    expect(api.deleteForm).toHaveBeenCalledExactlyOnceWith({ data: { formId: form.id } });
  });

  it("loads older responses even if the first page has no unread matches", async () => {
    const cursor = { id: response.id, submittedAt: response.submittedAt };
    api.older.mockResolvedValue({ submissions: [secondResponse] });
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[{ ...response, reviewState: "reviewed" }]} nextCursor={cursor} />));
    await click(button("Load older responses"));
    expect(api.older).toHaveBeenCalledWith({ data: { cursor } });
    expect(container.textContent).toContain("Bob");
    expect(container.textContent).not.toContain("Load older responses");
  });

  it("keeps a conflicting draft for comparison and only retries against the reviewed revision", async () => {
    const draft = { ...form, status: "draft" as const, questions: [{ id: "topic", kind: "long_text" as const, prompt: "Old question" }] };
    const newer = { ...draft, title: "Their title", updatedAt: "2026-09-27T12:00:00.000Z", questions: [{ ...draft.questions[0]!, prompt: "New question" }] };
    api.save.mockResolvedValueOnce({ conflict: newer });
    await act(async () => root.render(<FeedbackFormPage form={draft} submissions={[]} publicOrigin="https://example.test" />));
    const title = container.querySelector<HTMLInputElement>('input[placeholder="Enter a title"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "My title");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Publish"));
    expect(api.status).not.toHaveBeenCalled();
    await act(async () => root.render(<FeedbackFormPage form={newer} submissions={[]} publicOrigin="https://example.test" />));
    const comparison = container.querySelector('[aria-label="Compare changes"]')!;
    for (const text of ["My title", "Their title", "Old question", "New question"]) expect(comparison.textContent).toContain(text);
    expect(title.value).toBe("My title");
    expect(button("Save").disabled).toBe(true);
    await click(button("Keep editing my draft"));
    expect(api.save).toHaveBeenCalledTimes(1);
    await click(button("Save"));
    expect(api.save.mock.lastCall![0].data).toMatchObject({ title: "My title", expectedUpdatedAt: newer.updatedAt, questions: draft.questions });
  });

  it("saves against the version the edits started from, not a co-owner's newer save", async () => {
    const page = (current: PersonalFeedbackForm) => <FeedbackFormPage form={current} submissions={[]} publicOrigin="https://example.test" />;
    await act(async () => root.render(page(form)));
    const closed = { ...form, status: "closed" as const, updatedAt: "2026-09-27T09:00:00.000Z" };
    api.save.mockResolvedValue(closed);
    await act(async () => root.render(page(closed)));
    await act(async () => container.querySelector<HTMLFormElement>("#feedback-form-editor")!.requestSubmit());
    expect(api.save.mock.lastCall![0].data.expectedUpdatedAt).toBe(closed.updatedAt);
    await act(async () => root.render(page({ ...closed, title: "Renamed by a co-owner", updatedAt: "2026-09-27T10:00:00.000Z" })));
    await act(async () => container.querySelector<HTMLFormElement>("#feedback-form-editor")!.requestSubmit());
    expect(api.save.mock.lastCall![0].data).toMatchObject({ title: "Workshop", expectedUpdatedAt: closed.updatedAt });
  });

  it("saves the next change against the version its own save returned", async () => {
    api.save.mockResolvedValueOnce({ ...form, updatedAt: "2026-09-27T11:00:00.000Z" });
    await act(async () => root.render(<FeedbackFormPage form={form} submissions={[]} publicOrigin="https://example.test" />));
    await act(async () => container.querySelector<HTMLFormElement>("#feedback-form-editor")!.requestSubmit());
    await act(async () => container.querySelector<HTMLFormElement>("#feedback-form-editor")!.requestSubmit());
    expect(api.save.mock.lastCall![0].data.expectedUpdatedAt).toBe("2026-09-27T11:00:00.000Z");
  });

  it("shares with an account picked from the searchable list", async () => {
    await act(async () => root.render(<FeedbackFormPage form={{ ...form, sharedWith: ["sam@example.com"] }} shareCandidates={["alex@example.com", "robin@example.com", "sam@example.com"]} submissions={[]} publicOrigin="https://example.test" />));
    const search = container.querySelector<HTMLInputElement>('[aria-label="Account to share with"]')!;
    expect(button("Share", container).disabled).toBe(true);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { search.focus(); search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    await act(async () => { setter.call(search, "rob"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    const options = Array.from(document.querySelectorAll('[role="option"]')).map((option) => option.textContent);
    expect(options).toEqual(["robin@example.com"]);
    await click(document.querySelector<HTMLElement>('[role="option"]')!);
    await click(button("Share", container));
    expect(api.share).toHaveBeenCalledWith({ data: { formId: form.id, email: "robin@example.com" } });
  });

  it("explains when no account can receive the form", async () => {
    await act(async () => root.render(<FeedbackFormPage form={form} shareCandidates={[]} submissions={[]} publicOrigin="https://example.test" />));
    expect(container.textContent).toContain("No other accounts can open Forms");
    expect(container.querySelector('[aria-label="Account to share with"]')).toBeNull();
  });

  it("offers a person a shared form to leave instead of delete", async () => {
    await act(async () => root.render(<FeedbackFormPage form={{ ...form, access: "shared", sharedWith: ["friend@example.com"] }} submissions={[]} publicOrigin="https://example.test" />));
    expect(container.querySelector('[aria-label="Account to share with"]')).toBeNull();
    expect(await menuItems()).not.toContain("Delete form…");
    await menuAction("Leave form…");
    await click(button("Leave form", dialog()));
    expect(api.leave).toHaveBeenCalledWith({ data: { formId: form.id } });
    expect(api.deleteForm).not.toHaveBeenCalled();
    expect(api.navigate).toHaveBeenCalledWith({ to: "/feedback/forms" });
  });

  it("disables deletion and the shortcut while another action is pending", async () => {
    let finish!: () => void;
    api.deleteForm.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    await act(async () => root.render(<FeedbackHome forms={[form]} />));
    await click(container.querySelector<HTMLInputElement>('[aria-label="Select Workshop"]')!);
    await click(button("Delete selected…", container));
    await click(button("Delete forms", dialog()));
    expect(button("Delete selected…", container).disabled).toBe(true);
    await key(document.body, "Delete");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(api.deleteForm).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it("keeps the unsaved navigation blocker and permits navigation after deletion", async () => {
    await act(async () => root.render(<FeedbackFormPage form={form} submissions={[]} publicOrigin="https://example.test" />));
    const title = container.querySelector<HTMLInputElement>('input[placeholder="Enter a title"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(title, "Changed"); title.dispatchEvent(new Event("input", { bubbles: true })); });
    const options = api.blocker.mock.lastCall![0];
    expect(options.disabled).toBe(false);
    expect(options.enableBeforeUnload).toBe(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(options.shouldBlockFn()).toBe(true);
    await menuAction("Delete form…");
    await click(button("Delete form", dialog()));
    expect(options.shouldBlockFn()).toBe(false);
    confirm.mockRestore();
  });

  it("stores pending edits before publishing a draft", async () => {
    const order: string[] = [];
    api.save.mockImplementation(async () => { order.push("save"); return { ...form, status: "draft", title: "Changed", updatedAt: "2026-09-27T12:00:00.000Z" }; });
    api.status.mockImplementation(async () => { order.push("publish"); return { ...form, title: "Changed" }; });
    await act(async () => root.render(<FeedbackFormPage form={{ ...form, status: "draft" }} submissions={[]} publicOrigin="https://example.test" />));
    const title = container.querySelector<HTMLInputElement>('input[placeholder="Enter a title"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(title, "Changed"); title.dispatchEvent(new Event("input", { bubbles: true })); });
    await click(button("Publish", container));
    expect(order).toEqual(["save", "publish"]);
    expect(api.save.mock.lastCall![0].data.title).toBe("Changed");
    expect(api.status).toHaveBeenCalledWith({ data: { formId: form.id, status: "active", expectedUpdatedAt: "2026-09-27T12:00:00.000Z" } });
  });

  it("confirms form deletion and link rotation separately", async () => {
    await act(async () => root.render(<FeedbackFormPage form={form} submissions={[]} publicOrigin="https://example.test" />));
    await menuAction("Make new public link…");
    expect(dialog().textContent).toContain("current link stops working");
    await click(button("Cancel", dialog()));
    expect(api.rotate).not.toHaveBeenCalled();
    await menuAction("Make new public link…");
    await click(button("Make new link", dialog()));
    expect(api.rotate).toHaveBeenCalledWith({ data: { formId: form.id, expectedUpdatedAt: form.updatedAt } });
    await menuAction("Delete form…");
    expect(dialog().textContent).toContain("all 2 responses");
    await click(button("Cancel", dialog()));
    expect(api.deleteForm).not.toHaveBeenCalled();
    await menuAction("Delete form…");
    await click(button("Delete form", dialog()));
    expect(api.deleteForm).toHaveBeenCalledWith({ data: { formId: form.id } });
    expect(api.navigate).toHaveBeenCalledWith({ to: "/feedback/forms" });
  });

  it("confirms individual response deletion and shows errors", async () => {
    api.deleteResponse.mockRejectedValueOnce(new Error("The server is offline.")).mockResolvedValueOnce(undefined);
    await act(async () => root.render(<FeedbackResponsePage submission={response} />));
    await click(button("Delete permanently", container));
    await click(button("Cancel", dialog()));
    expect(api.deleteResponse).not.toHaveBeenCalled();
    await click(button("Delete permanently", container));
    await click(button("Delete response", dialog()));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("The server is offline.");
    expect(api.navigate).not.toHaveBeenCalled();
    await click(button("Delete permanently", container));
    await click(button("Delete response", dialog()));
    expect(api.deleteResponse).toHaveBeenCalledWith({ data: { submissionId: response.id } });
    expect(api.navigate).toHaveBeenCalledWith({ to: "/feedback/forms/$formId", params: { formId: form.id } });
  });

  it("replaces technical error text with a readable message", async () => {
    api.deleteResponse.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => root.render(<FeedbackResponsePage submission={response} />));
    await click(button("Delete permanently", container));
    await click(button("Delete response", dialog()));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("The change could not be saved. Check your connection and try again.");
  });
});
