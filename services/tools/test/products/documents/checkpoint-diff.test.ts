import { diffLines } from "diff";
import { expect, it } from "vitest";
import { diffRowSteps, type DiffRow } from "../../../products/documents/checkpoint-diff.js";

function run(older: string, newer: string): { rows: DiffRow[]; pauses: number } {
  const steps = diffRowSteps(older, newer);
  for (let pauses = 0; ; pauses++) {
    const step = steps.next();
    if (step.done) return { rows: step.value, pauses };
  }
}

function randomizer(seed: number) {
  return (below: number) => (seed = (seed * 48271) % 2147483647) % below;
}

function shuffled(lines: string[], random: (below: number) => number): string[] {
  const result = [...lines];
  for (let i = result.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

const withoutFinalNewline = (text: string) => text.endsWith("\n") ? text.slice(0, -1) : text;

/** Both texts can be read back from the rows, and every row carries the right line numbers. */
function expectFaithful(rows: DiffRow[], older: string, newer: string) {
  const old = rows.filter((row) => row.kind !== "added");
  const current = rows.filter((row) => row.kind !== "removed");
  expect(old.map((row) => row.value).join("\n")).toBe(withoutFinalNewline(older));
  expect(current.map((row) => row.value).join("\n")).toBe(withoutFinalNewline(newer));
  expect(old.map((row) => row.oldLine)).toEqual(old.map((_, index) => index + 1));
  expect(current.map((row) => row.newLine)).toEqual(current.map((_, index) => index + 1));
  expect(rows.every((row) => (row.oldLine === null) === (row.kind === "added") && (row.newLine === null) === (row.kind === "removed"))).toBe(true);
}

const changed = (rows: DiffRow[]) => rows.filter((row) => row.kind !== "unchanged").length;
const shortest = (older: string, newer: string) =>
  diffLines(older, newer).reduce((sum, part) => sum + (part.added || part.removed ? part.count : 0), 0);

it("reproduces both texts with the fewest changed lines, for small random texts", () => {
  const random = randomizer(7);
  for (let i = 0; i < 1500; i++) {
    const letters = 1 + random(10);
    const text = () => Array.from({ length: random(30) }, () => "abcdefghij"[random(letters)]! + (random(9) ? "" : "\r")).join("\n") + (random(3) ? "" : "\n");
    const older = text();
    const newer = random(2) ? text() : older.split("\n").flatMap((line) => random(6) ? [line] : random(2) ? [] : [line, "new"]).join("\n");
    const { rows } = run(older, newer);
    expectFaithful(rows, older, newer);
    expect(changed(rows)).toBe(shortest(older, newer));
  }
});

it("does the same for reordered texts too different for the library's quick path", () => {
  const random = randomizer(11);
  for (let i = 0; i < 25; i++) {
    const variety = [3, 40, 1000][i % 3]!;
    const lines = Array.from({ length: 200 + random(200) }, () => random(4) ? `line ${random(variety)}` : "");
    const older = lines.join("\n");
    const newer = shuffled(lines, random).join("\n") + (i % 2 ? "\n" : "");
    const { rows } = run(older, newer);
    expect(changed(rows)).toBeGreaterThan(100);
    expectFaithful(rows, older, newer);
    expect(changed(rows)).toBe(shortest(older, newer));
  }
});

it.each([["", ""], ["", "a"], ["a\n", "a"], ["a", "a\nb"], ["a\n\n", "a\n"], ["\n", ""]])(
  "treats trailing newlines and empty texts as before: %j to %j",
  (older, newer) => {
    const { rows } = run(older, newer);
    const expected = diffLines(older, newer).flatMap((part) => {
      const lines = part.value.split("\n");
      if (lines.at(-1) === "") lines.pop();
      return lines.map((value) => ({ kind: part.added ? "added" : part.removed ? "removed" : "unchanged", value }));
    });
    expect(rows.map(({ kind, value }) => ({ kind, value }))).toEqual(expected);
  },
);

it("stays cheap when every line of a large document moved", () => {
  const random = randomizer(3);
  const lines = Array.from({ length: 8000 }, (_, i) => i % 2 ? "" : `Paragraph ${i}`);
  const older = lines.join("\n");
  const newer = shuffled(lines, random).join("\n");
  const { rows, pauses } = run(older, newer);
  expectFaithful(rows, older, newer);
  // One pause per 50,000 operations. A quadratic line-by-line search needs over a thousand.
  expect(pauses).toBeGreaterThan(2);
  expect(pauses).toBeLessThan(150);
});
