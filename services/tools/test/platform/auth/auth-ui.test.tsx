import { expect, it } from "vitest";
import { consentDestination } from "../../../app/routes/consent.js";

it("discloses the actual redirect host in OAuth consent", () => {
  expect(consentDestination("https://evil.example/callback")).toBe("evil.example");
  expect(consentDestination("not a url")).toBeUndefined();
});
