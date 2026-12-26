import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { feedbackRepository } from "../../../products/feedback/repository.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

describe.skipIf(!sql)("a response that two people see", () => {
  const db = sql!, repository = sql && feedbackRepository(sql, randomBytes(32)), id = randomUUID();
  const owner = { subject: `owner-${id}`, email: "owner@example.test" }, partner = { subject: `partner-${id}`, email: "partner@example.test" };

  beforeAll(async () => {
    await withVerifiedDisposableDatabase({
      readRelationKind: async () => (await db<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
      readValue: async () => (await db<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
    }, async () => {
      await db`insert into tools.feedback_forms (id, owner_subject, public_token, title, introduction, questions, status, created_at, updated_at)
        values (${id}, ${owner.subject}, ${id}, 'Workshop', '', '[]', 'active', now(), date_trunc('milliseconds', now()))`;
      await db`insert into tools.feedback_form_members ${db({ form_id: id, email: partner.email, added_at: new Date() })}`;
    });
  });
  afterAll(async () => { await db`delete from tools.feedback_forms where id = ${id}`; await db.end(); });

  it("keeps a finished follow-up when the other one marks the response reviewed", async () => {
    const form = (await repository!.getPublicForm(id))!, submission = await repository!.createSubmission(form, {});
    await db`update tools.feedback_submissions set follow_up_state = 'wanted' where id = ${submission.id}`;
    expect(await repository!.person(partner).getSubmission(submission.id)).toMatchObject({ reviewState: "unread", followUpState: "wanted" });
    expect(await repository!.person(owner).updateSubmission(submission.id, { followUpState: "done" })).toMatchObject({ reviewState: "unread", followUpState: "done" });
    expect(await repository!.person(partner).updateSubmission(submission.id, { reviewState: "reviewed" })).toMatchObject({ reviewState: "reviewed", followUpState: "done" });
    expect(await repository!.person({ subject: "stranger", email: "stranger@example.test" }).updateSubmission(submission.id, { followUpState: "wanted" })).toBeUndefined();
    expect(await repository!.person(owner).getSubmission(submission.id)).toMatchObject({ reviewState: "reviewed", followUpState: "done" });
  });
});
