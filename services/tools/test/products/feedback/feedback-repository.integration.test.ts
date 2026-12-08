import postgres from "postgres";
import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { FEEDBACK_TEMPLATE } from "../../../products/feedback/domain.js";
import { feedbackRepository } from "../../../products/feedback/repository.js";
import { requireLoopbackPostgres } from "../../harness/postgres.ts";

const databaseUrl = process.env.TEST_DATABASE_URL ? requireLoopbackPostgres(process.env.TEST_DATABASE_URL) : undefined;
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.feedback_submissions, tools.feedback_forms cascade`; });
});

afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("Feedback form duplication", () => {
  it("copies the saved content into a new draft with its own link and no responses", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32));
    const owner = repository.owner("owner-subject");
    const created = await owner.createForm({ language: "de" });
    await owner.updateForm(created.id, { language: "de", title: "Abend", introduction: "Wie war es?", questions: FEEDBACK_TEMPLATE });
    const original = (await owner.setFormStatus(created.id, "active"))!;
    await repository.createSubmission(original, { identity: "Alex" });

    const copy = await owner.duplicateForm(original.id);

    expect(copy).toMatchObject({ language: "de", title: "Abend (Kopie)", introduction: "Wie war es?", questions: FEEDBACK_TEMPLATE, status: "draft", responseCount: 0 });
    expect(copy!.id).not.toBe(original.id);
    expect(copy!.publicToken).not.toBe(original.publicToken);
    expect(await repository.getPublicForm(copy!.publicToken)).toBeUndefined();
    expect((await owner.getForm(original.id))?.responseCount).toBe(1);
  });

  it("keeps the copied title within the title limit and refuses another person's form", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32));
    const owner = repository.owner("owner-subject");
    const created = await owner.createForm({ language: "en" });
    await owner.updateForm(created.id, { language: "en", title: "x".repeat(120), introduction: "Intro", questions: FEEDBACK_TEMPLATE });

    const copy = await owner.duplicateForm(created.id);

    expect(copy!.title).toBe(`${"x".repeat(111)} (copy)`);
    expect(await repository.owner("someone-else").duplicateForm(created.id)).toBeUndefined();
    expect(await owner.listForms()).toHaveLength(2);
  });
});
