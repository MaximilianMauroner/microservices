// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BalanceForm } from "../../../products/money/money-balance-form.js";

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("refuses two copied cells before the field turns them into one amount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<BalanceForm accountId="cash" value={50} onDone={() => undefined} />));
  const paste = async (text: string) => {
    const event = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } });
    await act(async () => { document.querySelector("[name=value]")!.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect(await paste("1.234,56\n")).toBe(false);
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(await paste("12\n345")).toBe(true);
  expect(document.querySelector("[role=alert]")!.textContent).toContain("more than one amount");
  expect(document.querySelector<HTMLInputElement>("[name=value]")!.value).toBe("");
  await act(async () => root.unmount());
});
