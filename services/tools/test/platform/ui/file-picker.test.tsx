// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FilePicker } from "../../../platform/ui/components/file-picker.js";

afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("shows a labelled button and the chosen file name instead of the browser's file control", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onChoose = vi.fn();
  await act(async () => root.render(<FilePicker label="Choose workbook" emptyText="No workbook chosen" onChoose={onChoose} />));
  const button = host.querySelector("button")!;
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(button.textContent).toContain("Choose workbook");
  expect(input.tabIndex).toBe(-1);
  expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("No workbook chosen");

  const click = vi.spyOn(input, "click").mockImplementation(() => undefined);
  button.click();
  expect(click).toHaveBeenCalledOnce();

  const file = new File(["x"], "Eating.xlsx");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(onChoose).toHaveBeenCalledWith(file);

  await act(async () => root.render(<FilePicker label="Choose workbook" fileName="Eating.xlsx" onChoose={onChoose} />));
  expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("Eating.xlsx");
  await act(async () => root.unmount());
});
