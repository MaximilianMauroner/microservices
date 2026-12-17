import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { checksSummary, ToolsDirectory } from "../../../products/dashboard/ui/tools-directory.js";
import { privateSnapshot } from "./fixtures.js";

describe("Dashboard", () => {
  it("does not claim an all-clear when a tool could not be checked", () => {
    const html = renderToStaticMarkup(<ToolsDirectory snapshot={privateSnapshot} unavailable={["Money", "Forms"]} />);

    expect(html).not.toContain("Nothing needs you right now");
    expect(html).toContain("some tools could not be checked");
    expect(html).toContain("Could not check Money and Forms, so this list may be incomplete.");
  });

  it("counts published files instead of artifacts", () => {
    const html = renderToStaticMarkup(<ToolsDirectory snapshot={privateSnapshot} facts={{ artifacts: 142 }} />);

    expect(html).toMatch(/142<\/strong> published files/);
  });

  it("agrees the check summary with its count", () => {
    expect(checksSummary(3, 4)).toBe("1 check needs attention");
    expect(checksSummary(1, 4)).toBe("3 checks need attention");
    expect(checksSummary(1, 1)).toBe("1 of 1 check passing");
    expect(checksSummary(4, 4)).toBe("4 of 4 checks passing");
  });
});
