// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedFeedbackResponse } from "../../../products/feedback/domain.js";
import { FeedbackConfirmationPage, SharedFeedbackResponsePage } from "../../../products/feedback/public-page.js";
import { LocalDateTime } from "../../../products/feedback/local-date-time.js";
import { displayFeedbackAnswer } from "../../../products/feedback/answer-display.js";
import { formatDateTime } from "../../../platform/ui/lib/format-date.js";

const submittedAt = "2026-09-23T12:00:00.000Z";
const expiresAt = "2026-09-30T12:00:00.000Z";
const shared: SharedFeedbackResponse = {
  formTitle: "Feedback",
  language: "en",
  questionSnapshot: [
    { id: "comfort", kind: "choice", prompt: "How was it?", options: ["good", "bad"], optionLabels: ["Felt good", "Felt bad"] },
    { id: "plain", kind: "choice", prompt: "Plain choice?", options: ["Yes", "No"] },
    { id: "notes", kind: "long_text", prompt: "Notes" },
  ],
  answers: { comfort: "good", "details:comfort": "I felt welcome", plain: "No", notes: "Lovely evening" },
  submittedAt,
  expiresAt,
};

describe("public feedback dates", () => {
  it("renders the fixed format on the server", () => {
    const html = renderToString(<LocalDateTime value={submittedAt} language="de" />);
    expect(html).toContain(formatDateTime(submittedAt, "de"));
    expect(html).toContain(`dateTime="${submittedAt}"`);
    const page = renderToString(<SharedFeedbackResponsePage response={shared} />);
    expect(page).toContain(formatDateTime(submittedAt, "en"));
    expect(page).toContain(formatDateTime(expiresAt, "en"));
  });

  it("hydrates without a mismatch and then shows the viewer's local time in the form language", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { hydrateRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    container.innerHTML = renderToString(<LocalDateTime value={submittedAt} language="de" />);
    document.body.append(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => { root = hydrateRoot(container, <LocalDateTime value={submittedAt} language="de" />, { onRecoverableError: (error) => { throw error; } }); });
    const local = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(submittedAt));
    expect(container.textContent).toBe(local);
    expect(errors).not.toHaveBeenCalled();
    await act(async () => root?.unmount());
    errors.mockRestore();
    container.remove();
    vi.unstubAllGlobals();
  });
});

describe("shared response answers", () => {
  it("shows choice labels instead of stored values and keeps the explanation", () => {
    const html = renderToString(<SharedFeedbackResponsePage response={shared} />);
    expect(html).toContain("Felt good");
    expect(html).not.toMatch(/>good</);
    expect(html).toContain(">No<");
    expect(html).toContain("Additional context");
    expect(html).toContain("I felt welcome");
  });

  it("labels the explanation in German", () => {
    const html = renderToString(<SharedFeedbackResponsePage response={{ ...shared, language: "de" }} />);
    expect(html).toContain("Weitere Erläuterung");
    expect(html).toContain("Felt good");
    expect(html).toContain(formatDateTime(submittedAt, "de"));
  });

  it("leaves text answers and unknown choice values unchanged", () => {
    expect(displayFeedbackAnswer(shared.questionSnapshot[2]!, "good")).toBe("good");
    expect(displayFeedbackAnswer(shared.questionSnapshot[0]!, "removed")).toBe("removed");
    expect(displayFeedbackAnswer(shared.questionSnapshot[0]!, undefined)).toBeUndefined();
  });
});

describe("response link copy button", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const writeText = vi.fn<(text: string) => Promise<void>>();
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    writeText.mockReset();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  function button() { return Array.from(container.querySelectorAll("button")).find((item) => /cop|kopier/i.test(item.textContent ?? ""))!; }
  async function render(locale: "en" | "de") { await act(async () => root.render(<FeedbackConfirmationPage locale={locale} shareUrl="/feedback/share/token" shareExpiresAt={expiresAt} />)); }

  it("shows Copied and resets after two seconds", async () => {
    writeText.mockResolvedValue(undefined);
    await render("en");
    await act(async () => button().click());
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/feedback/share/token`);
    expect(button().textContent).toBe("Copied");
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(button().textContent).toBe("Copy link");
  });

  it("explains a failure and keeps the link selectable", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await render("en");
    await act(async () => button().click());
    expect(button().textContent).toBe("Copy link");
    expect(container.textContent).toContain("Copy failed. Select the link and copy it.");
    const input = container.querySelector("input")!;
    expect(input.readOnly).toBe(true);
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input || input.selectionEnd === input.value.length).toBe(true);
  });

  it("localizes the failure message in German", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await render("de");
    await act(async () => button().click());
    expect(container.textContent).toContain("Kopieren fehlgeschlagen. Markiere den Link und kopiere ihn.");
  });
});
