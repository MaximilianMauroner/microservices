import { describe, expect, it } from "vitest";
import { parseEuroAmount } from "../../../products/money/money-amount-input.js";

describe("parseEuroAmount", () => {
  it.each([
    ["1234", "1234"],
    ["1.234,56", "1234.56"],
    ["1.234", "1234"],
    ["12,5", "12.5"],
    ["12.50", "12.50"],
    ["250,00", "250.00"],
    ["1,234.56", "1234.56"],
    ["−42,10", "-42.10"],
    ["-0", "0"],
    [" 1 234 € ", "1234"],
    ["007", "7"],
  ])("reads %j as %j", (input, expected) => {
    expect(parseEuroAmount(input)).toBe(expected);
  });

  it.each(["", "abc", "1.2.3", "12,345,6", "1,2,3", "12.345,678", "1..2", "--5", "12,"])("rejects %j instead of guessing", (input) => {
    expect(parseEuroAmount(input)).toBeUndefined();
  });
});
