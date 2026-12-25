import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ postgres: vi.fn() }));
vi.mock("postgres", () => ({ default: boundary.postgres }));
import { createMarkdownShareRepository } from "../../../products/documents/repository.js";
import { sourceSnapshot } from "../../../products/documents/protocol.js";

const now = Date.parse("2026-12-24T12:00:00Z");
const source = "x".repeat(200_000);
const stored: Record<string, unknown> = {
  token: "t", request_id: "r", request_hash: "h", owner_subject: "o", filename: "a.md", format: "markdown", created_at: String(now), updated_at: String(now),
  expires_at: String(now + 86_400_000), pinned: false, version: 0, history_floor: 0, content: sourceSnapshot(source), source,
};
const identity = { sessionId: "s", userId: "u", name: "Mint Badger 28" };
const beat = { user_id: "u", name: "Mint Badger 28", touched_at: String(now - 15_000), disconnected_at: null };

let presence: Record<string, unknown> | undefined;
let returned = 0;
let statements: string[] = [];
let transactions: unknown[] = [];

/** Answers a document read with only the columns that the statement names. */
function answer(statement: string): unknown[] {
  if (/^\s*(SELECT[^;]*FROM|UPDATE) tools\.markdown_documents/.test(statement)) {
    const columns = /SELECT ([^;]*?)\s+FROM/.exec(statement)?.[1] ?? "*";
    return [columns === "*" ? stored : Object.fromEntries(columns.split(",").map((column) => [column.trim(), stored[column.trim()]]))];
  }
  if (/^SELECT .* FROM tools\.markdown_presence WHERE token=\? AND session_id/.test(statement)) return presence ? [presence] : [];
  if (statement.startsWith("INSERT INTO tools.markdown_checkpoints")) return [{ id: "c", version: 0, created_at: now, created_by: "A", char_count: source.length }];
  return [];
}
class Query {
  constructor(readonly text: string) {}
  then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
    const rows = answer(this.text);
    statements.push(this.text);
    returned += JSON.stringify(rows).length;
    return Promise.resolve(rows).then(resolve, reject);
  }
}
const query = (strings: TemplateStringsArray, ...values: unknown[]) => new Query(strings.reduce((text, part, index) => {
  const value = values[index - 1];
  return text + (value instanceof Query ? value.text : "?") + part;
}));
const sql = Object.assign(query, {
  json: (value: unknown) => value,
  begin: async (...input: unknown[]) => { transactions.push(input.length > 1 ? input[0] : undefined); return (input.at(-1) as (tx: unknown) => unknown)(sql); },
});
const wakes = () => statements.filter((statement) => statement.includes("pg_notify")).length;

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  presence = beat;
  returned = 0;
  statements = [];
  transactions = [];
  boundary.postgres.mockReturnValue(sql);
  return () => { vi.useRealTimers(); };
});

describe("idle document viewers", () => {
  it("read no document text for a poll, a beat, a leave or a comparison", async () => {
    const repository = createMarkdownShareRepository("owned-test-database");
    expect(await repository.updates("t", 0)).toMatchObject({ version: 0, document: { token: "t", filename: "a.md", expiresAt: now + 86_400_000 } });
    await repository.touch("t", identity);
    await repository.leave("t", "s");
    await repository.compare("t", "a", "b").catch(() => {});
    expect(statements.filter((statement) => statement.includes("FROM tools.markdown_documents"))).toHaveLength(4);
    expect(returned).toBeLessThan(2_000);
  });

  it("reads the document and its steps from one snapshot", async () => {
    await createMarkdownShareRepository("owned-test-database").updates("t", 0);
    expect(transactions).toEqual(["isolation level repeatable read read only"]);
  });

  it("still locks the document for a beat", async () => {
    await createMarkdownShareRepository("owned-test-database").touch("t", identity);
    expect(statements[0]).toMatch(/FROM tools\.markdown_documents WHERE token=\? FOR UPDATE$/);
  });

  it("still loads the text to open, edit and checkpoint", async () => {
    const repository = createMarkdownShareRepository("owned-test-database");
    expect((await repository.open("t"))?.content).toEqual(stored.content);
    await repository.submit("t", { version: 0, clientId: "c", steps: [{ stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "y" }] } }] });
    expect(await repository.checkpoint("t", "A")).toMatchObject({ charCount: source.length });
  });

  it("records a routine beat without waking anyone", async () => {
    await createMarkdownShareRepository("owned-test-database").touch("t", identity);
    expect(statements.filter((statement) => statement.startsWith("INSERT INTO tools.markdown_presence"))).toHaveLength(1);
    expect(wakes()).toBe(0);
  });

  it.each([
    ["joins", undefined],
    ["returns after leaving", { ...beat, disconnected_at: String(now - 1_000) }],
    ["changes name", { ...beat, name: "Blue Finch 05" }],
    ["changes user", { ...beat, user_id: "other" }],
    ["returns after 45 seconds of silence", { ...beat, touched_at: String(now - 45_000) }],
  ])("wakes viewers when someone %s", async (_change, previous) => {
    presence = previous;
    await createMarkdownShareRepository("owned-test-database").touch("t", identity);
    expect(wakes()).toBe(1);
  });
});
