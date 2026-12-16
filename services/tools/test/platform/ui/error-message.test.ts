import { describe, expect, it } from "vitest";
import { safeErrorMessage } from "../../../platform/ui/lib/error-message.js";

const fallback = "Check the connection, then try again.";

describe("safeErrorMessage", () => {
  it("passes a server's own sentence through", () => {
    expect(safeErrorMessage(new Error("This kitchen does not exist."), fallback)).toBe("This kitchen does not exist.");
    expect(safeErrorMessage(new Error("Recipes or stock use Rice in g. Say how much g one piece holds, so those amounts change too."), fallback))
      .toBe("Recipes or stock use Rice in g. Say how much g one piece holds, so those amounts change too.");
    expect(safeErrorMessage("Choose an .xlsx file. Download the sheet as Microsoft Excel (.xlsx) first.", fallback))
      .toBe("Choose an .xlsx file. Download the sheet as Microsoft Excel (.xlsx) first.");
  });

  it("reads the first issue of a JSON validation list and the message of a JSON body", () => {
    expect(safeErrorMessage(new Error(JSON.stringify([{ code: "custom", message: "Enter more than 0 servings.", path: ["servings"] }])), fallback)).toBe("Enter more than 0 servings.");
    expect(safeErrorMessage(new Error(JSON.stringify({ error: "conflict", message: "The workbook changed since the check." })), fallback)).toBe("The workbook changed since the check.");
  });

  it("replaces technical text with the fallback", () => {
    for (const raw of [
      new TypeError("Failed to fetch"),
      new Error("fetch failed"),
      new Error("NetworkError when attempting to fetch resource."),
      new Error("Load failed"),
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
      new SyntaxError("Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"),
      new Error("Cannot read properties of undefined (reading 'id')."),
      new Error("relation \"kitchen_recipes\" does not exist"),
      new Error("duplicate key value violates unique constraint \"kitchen_pkey\"."),
      new Error("Expected number, received nan"),
      new Error(JSON.stringify([{ code: "invalid_type", message: "Expected number, received null" }])),
      new Error("Request failed with status code 502."),
      new Error("Something broke.\n    at run (/app/server.js:10:5)"),
      new Error("x".repeat(400) + "."),
      new Error(""),
      new Error("{}"),
      undefined,
      null,
      42,
      { message: "An object is not an error." }
    ]) {
      expect(safeErrorMessage(raw, fallback), String(raw)).toBe(fallback);
    }
  });

  it("keeps server sentences that quote names people chose", () => {
    for (const message of [
      'No saved food named "Null Bar". Save it first, then log it.',
      "Yoghurt [Billa] is used in 2 recipes. Remove it from them first.",
      "The pasted schema is not a JSON object with a version.",
    ]) {
      expect(safeErrorMessage(new Error(message), "fallback")).toBe(message);
    }
  });
});
