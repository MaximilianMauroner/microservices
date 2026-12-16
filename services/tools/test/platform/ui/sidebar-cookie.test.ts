import { describe, expect, it } from "vitest";
import { readSidebarCookie } from "../../../platform/ui/components/ui/sidebar.js";

describe("readSidebarCookie", () => {
  it("reads the saved sidebar choice among other cookies", () => {
    expect(readSidebarCookie("theme=dark; sidebar_state=false; other=1")).toBe(false);
    expect(readSidebarCookie("sidebar_state=true")).toBe(true);
  });

  it("returns undefined when nothing usable was saved", () => {
    expect(readSidebarCookie("")).toBeUndefined();
    expect(readSidebarCookie("sidebar_state=maybe")).toBeUndefined();
    expect(readSidebarCookie("my_sidebar_state=false")).toBeUndefined();
  });
});
