import type { PlatformRuntime } from "../../../app/runtime.js";
import postgres from "postgres";
import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { FEEDBACK_TEMPLATE } from "./form-fixture.js";
import { FeedbackValidationError } from "../../../products/feedback/domain.js";
import { exportFeedbackForm } from "../../../products/feedback/private-handler.js";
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
  }, async () => {
    await sql`truncate tools.feedback_form_members, tools.feedback_submissions, tools.feedback_forms, tools.people cascade`;
    await sql`insert into tools.people (id, email, invited_at) values ('7e7e2c55-1f9e-4d7c-9a51-6a2b5f0a1c01', 'friend@example.com', now()), ('7e7e2c55-1f9e-4d7c-9a51-6a2b5f0a1c02', 'kitchen-only@example.com', now())`;
    await sql`insert into tools.product_grants (person_id, product_id, granted_at) values ('7e7e2c55-1f9e-4d7c-9a51-6a2b5f0a1c01', 'feedback', now()), ('7e7e2c55-1f9e-4d7c-9a51-6a2b5f0a1c02', 'kitchen', now())`;
  });
});

afterAll(async () => { await sql?.end(); });

const creator = { subject: "owner-subject", email: "owner@example.com" };
const friend = { subject: "friend-subject", email: "Friend@Example.com" };

describe.skipIf(!sql)("Feedback form duplication", () => {
  it("copies the saved content into a new draft with its own link and no responses", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32));
    const owner = repository.person(creator);
    const created = await owner.createForm({ language: "de" });
    await owner.updateForm(created.id, { language: "de", title: "Abend", introduction: "Wie war es?", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: created.updatedAt });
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
    const owner = repository.person(creator);
    const created = await owner.createForm({ language: "en" });
    await owner.updateForm(created.id, { language: "en", title: "x".repeat(120), introduction: "Intro", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: created.updatedAt });

    const copy = await owner.duplicateForm(created.id);

    expect(copy!.title).toBe(`${"x".repeat(111)} (copy)`);
    expect(await repository.person(friend).duplicateForm(created.id)).toBeUndefined();
    expect(await owner.listForms()).toHaveLength(2);
  });
});

describe.skipIf(!sql)("Shared feedback forms", () => {
  it("serializes two editors even ahead of the clock and rejects stale publication and rotated links", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32));
    const owner = repository.person(creator);
    const created = await owner.createForm({ language: "en" });
    await owner.shareForm(created.id, friend.email);
    await sql!`update tools.feedback_forms set updated_at = '2099-01-01 10:00:00.123456+00' where id = ${created.id}`;
    const base = (await owner.getForm(created.id))!;
    const edits = await Promise.allSettled([owner, repository.person(friend)].map((editor, index) =>
      editor.updateForm(base.id, { ...base, title: `Title ${index}`, questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: base.updatedAt })));
    const saved = (await owner.getForm(base.id))!;
    expect(edits.filter(edit => edit.status === "fulfilled")).toHaveLength(1);
    expect(edits.find(edit => edit.status === "rejected")?.reason).toMatchObject({ code: "form_changed", current: { title: saved.title } });
    expect(saved.updatedAt).toBe("2099-01-01T10:00:00.124Z");
    await expect(owner.setFormStatus(base.id, "active", base.updatedAt)).rejects.toMatchObject({ code: "form_changed" });
    const active = (await owner.setFormStatus(base.id, "active", saved.updatedAt))!;
    const rotated = (await owner.rotateToken(base.id, active.updatedAt))!;
    expect(rotated.updatedAt).toBe("2099-01-01T10:00:00.126Z");
    expect(await repository.getPublicForm(active.publicToken)).toBeUndefined();
    await expect(repository.createSubmission(active, { identity: "Old link" })).rejects.toMatchObject({ code: "form_changed" });
    expect(await repository.getPublicForm(rotated.publicToken)).toMatchObject({ id: base.id });
  });

  it("pages encrypted ties without gaps after a deletion, rechecks access and exports all historical answers", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32));
    const owner = repository.person(creator);
    const created = await owner.createForm({ language: "en" });
    const draft = (await owner.updateForm(created.id, { ...created, title: "Survey", introduction: "How was it?", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: created.updatedAt }))!;
    const active = (await owner.setFormStatus(created.id, "active", draft.updatedAt))!;
    await owner.shareForm(created.id, friend.email);
    for (let i = 0; i < 53; i++) await repository.createSubmission(active, { identity: `Guest ${i}` });
    await owner.updateForm(active.id, { ...active, questions: [FEEDBACK_TEMPLATE[0]], expectedUpdatedAt: active.updatedAt });
    await sql!`update tools.feedback_submissions set submitted_at = '2026-01-01 10:00:00.123456+00'`;
    const reviewer = repository.person(friend);
    const first = await reviewer.submissionPage();
    expect(first.submissions).toHaveLength(50);
    const all = await owner.listSubmissions(active.id);
    const request = new Request(`https://example.test/api/feedback/forms/${active.id}/export`);
    const download = await exportFeedbackForm({
      request, params: { formId: active.id },
      context: { request, principal: { ...friend, role: "member", products: ["feedback"] }, runtime: { feedback: repository } as PlatformRuntime },
    });
    const csv = await download.text();
    expect(csv.split("\r\n")).toHaveLength(55);
    for (let i = 0; i < 53; i++) expect(csv).toContain(`"Guest ${i}"`);
    await owner.deleteSubmission(first.nextCursor!.id);
    const last = await reviewer.submissionPage(active.id, first.nextCursor);
    expect([...first.submissions, ...last.submissions]).toEqual(all);
    expect(last.nextCursor).toBeUndefined();
    await owner.unshareForm(active.id, friend.email);
    expect((await reviewer.submissionPage(active.id, first.nextCursor)).submissions).toEqual([]);
  });

  it("lets a co-owner edit the form and manage its responses, but only the creator can delete or reshare it", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32), "admin@example.com");
    const owner = repository.person(creator);
    const coOwner = repository.person(friend);
    const created = await owner.createForm({ language: "en" });
    const shared = await owner.shareForm(created.id, " FRIEND@example.com ");
    expect(shared).toMatchObject({ access: "owner", sharedWith: ["friend@example.com"] });

    const seen = (await coOwner.listForms()).map((form) => [form.id, form.access]);
    expect(seen).toEqual([[created.id, "shared"]]);
    expect((await coOwner.getForm(created.id))?.sharedWith).toEqual([]);
    const edited = await coOwner.updateForm(created.id, { language: "en", title: "Retro", introduction: "How did it go?", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: created.updatedAt });
    const active = (await coOwner.setFormStatus(created.id, "active"))!;
    const submission = await repository.createSubmission(active, { identity: "Guest" });
    expect((await coOwner.listRecentSubmissions(10)).map((item) => item.id)).toEqual([submission.id]);
    expect(await coOwner.updateSubmission(submission.id, { reviewState: "reviewed", followUpState: "none" })).toMatchObject({ reviewState: "reviewed" });
    expect((await owner.getSubmission(submission.id))?.reviewState).toBe("reviewed");

    await expect(owner.updateForm(created.id, { language: "en", title: "Stale", introduction: "Old", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: created.updatedAt })).rejects.toThrow(FeedbackValidationError);
    expect((await owner.getForm(created.id))?.title).toBe(edited?.title);

    expect(await coOwner.shareForm(created.id, "admin@example.com")).toBeUndefined();
    expect(await coOwner.deleteForm(created.id)).toBe(false);
    const copy = await coOwner.duplicateForm(created.id);
    expect(copy).toMatchObject({ access: "owner", sharedWith: [] });
    expect(await owner.getForm(copy!.id)).toBeUndefined();

    expect(await coOwner.unshareForm(created.id, "friend@example.com")).toBe(true);
    expect(await coOwner.getForm(created.id)).toBeUndefined();
    expect(await coOwner.getSubmission(submission.id)).toBeUndefined();
    expect((await owner.getForm(created.id))?.responseCount).toBe(1);
  });

  it("shares only with people who can open Forms, and lets the creator remove them", async () => {
    const repository = feedbackRepository(sql!, randomBytes(32), "admin@example.com");
    const owner = repository.person(creator);
    const created = await owner.createForm({ language: "en" });

    await sql!`update tools.feedback_forms set updated_at = '2026-12-01 10:00:00.123456+00' where id = ${created.id}`;
    const stored = (await owner.getForm(created.id))!;
    const saved = (await owner.updateForm(created.id, { language: "en", title: "Saved", introduction: "Intro", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: stored.updatedAt }))!;
    expect(saved.title).toBe("Saved");
    expect((await owner.updateForm(created.id, { language: "en", title: "Saved again", introduction: "Intro", questions: FEEDBACK_TEMPLATE, expectedUpdatedAt: saved.updatedAt }))?.title).toBe("Saved again");

    expect(await owner.shareCandidates()).toEqual(["admin@example.com", "friend@example.com"]);
    expect(await repository.person(friend).shareCandidates()).toEqual(["admin@example.com"]);
    await expect(owner.shareForm(created.id, "kitchen-only@example.com")).rejects.toThrow("cannot open Forms");
    await expect(owner.shareForm(created.id, "stranger@example.com")).rejects.toThrow("cannot open Forms");
    await expect(owner.shareForm(created.id, "owner@example.com")).rejects.toThrow("already have access");
    expect((await owner.shareForm(created.id, "admin@example.com"))?.sharedWith).toEqual(["admin@example.com"]);
    expect((await owner.shareForm(created.id, "friend@example.com"))?.sharedWith).toEqual(["admin@example.com", "friend@example.com"]);

    expect(await repository.person({ subject: "admin-subject", email: "admin@example.com" }).unshareForm(created.id, "friend@example.com")).toBe(false);
    expect(await owner.unshareForm(created.id, "friend@example.com")).toBe(true);
    expect(await repository.person(friend).getForm(created.id)).toBeUndefined();
  });
});
