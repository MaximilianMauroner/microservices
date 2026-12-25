import { diffArrays } from "diff";

export type DiffRow = {
  kind: "added" | "removed" | "unchanged";
  value: string;
  oldLine: number | null;
  newLine: number | null;
};

const FULL = 0xffffffff;
/** Elementary operations between two pauses: well under a millisecond on a fast machine. */
const WORK_PER_PAUSE = 50_000;
/** Up to this many edits the library is quick; its cost grows with the square of the edits. */
const MAX_LIBRARY_EDITS = 100;

const sourceLines = (source: string) => source.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * A shortest line diff. It pauses at every `yield`, so the caller can keep the page responsive or
 * abandon the work. Lines that only one side has cannot match, so only shared lines are compared.
 */
export function* diffRowSteps(older: string, newer: string): Generator<void, DiffRow[]> {
  const before = sourceLines(older);
  const after = sourceLines(newer);
  const inAfter = new Set(after);
  const ids = new Map<string, number>();
  for (const line of before) if (inAfter.has(line) && !ids.has(line)) ids.set(line, ids.size);
  const shared = (lines: string[]) => lines.flatMap((line, index) => ids.has(line) ? [index] : []);
  const sharedBefore = shared(before);
  const sharedAfter = shared(after);
  yield;
  const matches = yield* matchLines(
    Int32Array.from(sharedBefore, (index) => ids.get(before[index]!)!),
    Int32Array.from(sharedAfter, (index) => ids.get(after[index]!)!),
    ids.size,
  );
  yield;

  const rows: DiffRow[] = [];
  let oldAt = 0;
  let newAt = 0;
  const text = (line: string) => line.endsWith("\n") ? line.slice(0, -1) : line;
  const changedUntil = (oldEnd: number, newEnd: number) => {
    for (; oldAt < oldEnd; oldAt++) {
      rows.push({ kind: "removed", value: text(before[oldAt]!), oldLine: oldAt + 1, newLine: null });
    }
    for (; newAt < newEnd; newAt++) {
      rows.push({ kind: "added", value: text(after[newAt]!), oldLine: null, newLine: newAt + 1 });
    }
  };
  matches.forEach((match, index) => {
    if (match === -1) return;
    changedUntil(sharedBefore[index]!, sharedAfter[match]!);
    rows.push({ kind: "unchanged", value: text(before[oldAt]!), oldLine: ++oldAt, newLine: ++newAt });
  });
  changedUntil(before.length, after.length);
  return rows;
}

/** result[i] is the index in `b` matched to a[i], or -1. */
function* matchLines(a: Int32Array, b: Int32Array, lineCount: number): Generator<void, Int32Array> {
  const parts = diffArrays(Array.from(a), Array.from(b), { maxEditLength: MAX_LIBRARY_EDITS });
  if (!parts) return yield* matchMovedLines(a, b, lineCount);
  const matches = new Int32Array(a.length).fill(-1);
  let i = 0;
  let j = 0;
  for (const { added, removed, count } of parts) {
    if (!added && !removed) for (let k = 0; k < count; k++) matches[i + k] = j + k;
    if (!added) i += count;
    if (!removed) j += count;
  }
  return matches;
}

/**
 * The same for heavily edited or reordered text: a longest common subsequence. Compares 32 lines at a time (Hyyrö) and splits in halves to stay small in
 * memory (Hirschberg). Pauses regularly.
 */
function* matchMovedLines(a: Int32Array, b: Int32Array, lineCount: number): Generator<void, Int32Array> {
  const matches = new Int32Array(a.length).fill(-1);
  // For each line, a chain of (word, mask) entries saying where it occurs in the current range of `a`.
  const head = new Int32Array(lineCount).fill(-1), tail = new Int32Array(lineCount);
  const word = new Int32Array(a.length), mask = new Int32Array(a.length), next = new Int32Array(a.length);
  let work = 0;

  /** lengths[i]: longest match between the first i lines of the range of `a` and all of the range of `b`. */
  function* prefixLengths(aAt: number, n: number, bAt: number, m: number, step: 1 | -1): Generator<void, Int32Array> {
    let entries = 0;
    for (let i = 0; i < n; i++) head[a[aAt + step * i]!] = -1;
    for (let i = 0; i < n; i++) {
      const line = a[aAt + step * i]!, last = tail[line]!;
      if (head[line] !== -1 && word[last] === i >>> 5) {
        mask[last]! |= 1 << (i & 31);
        continue;
      }
      word[entries] = i >>> 5;
      mask[entries] = 1 << (i & 31);
      next[entries] = -1;
      if (head[line] === -1) head[line] = entries;
      else next[last] = entries;
      tail[line] = entries++;
    }
    const open = new Uint32Array((n + 31) >>> 5).fill(FULL);
    for (let j = 0; j < m; j++) {
      work += matchRow(open, head[b[bAt + step * j]!]!, word, mask, next);
      if (work > WORK_PER_PAUSE) {
        work = 0;
        yield;
      }
    }
    for (let i = 0; i < n; i++) head[a[aAt + step * i]!] = -1;
    const lengths = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) lengths[i + 1] = lengths[i]! + (open[i >>> 5]! >>> (i & 31) & 1 ^ 1);
    work += n;
    return lengths;
  }

  const ranges: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  for (let range = ranges.pop(); range; range = ranges.pop()) {
    let [aLo, aHi, bLo, bHi] = range;
    while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) matches[aLo++] = bLo++;
    while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) matches[--aHi] = --bHi;
    const n = aHi - aLo, half = (bHi - bLo) >>> 1;
    if (n === 0 || bLo === bHi) continue;
    if (half === 0) {
      const at = a.subarray(aLo, aHi).indexOf(b[bLo]!);
      if (at !== -1) matches[aLo + at] = bLo;
      continue;
    }
    const first = yield* prefixLengths(aLo, n, bLo, half, 1);
    const second = yield* prefixLengths(aHi - 1, n, bHi - 1, bHi - bLo - half, -1);
    let split = 0;
    for (let i = 1; i <= n; i++) {
      if (first[i]! + second[n - i]! > first[split]! + second[n - split]!) split = i;
    }
    if (first[split]! > 0) ranges.push([aLo, aLo + split, bLo, bLo + half]);
    if (second[n - split]! > 0) ranges.push([aLo + split, aHi, bLo + half, bHi]);
  }
  return matches;
}

/** Applies one line to the row of still-open positions and returns the words touched. */
function matchRow(open: Uint32Array, entry: number, word: Int32Array, mask: Int32Array, next: Int32Array): number {
  let carry = 0, at = 0, work = 1;
  for (; ; entry = next[entry]!) {
    const end = entry === -1 ? open.length : word[entry]!;
    for (; carry && at < end; at++, work++) {
      const bits = open[at]!;
      if (bits !== FULL) {
        open[at] = bits | (bits + 1);
        carry = 0;
      }
    }
    if (entry === -1) return work;
    const bits = open[end]!, here = mask[entry]!, sum = bits + ((bits & here) >>> 0) + carry;
    open[end] = sum | (bits & ~here);
    carry = sum > FULL ? 1 : 0;
    at = end + 1; work++;
  }
}
