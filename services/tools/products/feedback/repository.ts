import { createHash, randomBytes, randomUUID } from "node:crypto";
import type postgres from "postgres";
import type { Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { createFeedbackEncryption } from "./encryption.js";
import {
  type FeedbackFollowUpState,
  type FeedbackForm,
  type FeedbackLanguage,
  type FeedbackFormStatus,
  type FeedbackPerson,
  type FeedbackQuestion,
  type FeedbackReviewState,
  type FeedbackSubmission,
  type FeedbackShareDays,
  type PersonalFeedbackForm,
  type SharedFeedbackResponse,
  type SubmissionCursor,
  type SubmissionPage,
  FeedbackValidationError,
  FeedbackConflict,
  wantsFeedbackFollowUp
} from "./domain.js";

type FormRow = { id: string; public_token: string; language: FeedbackLanguage; title: string; introduction: string; questions: unknown; status: FeedbackFormStatus; created_at: Date; updated_at: Date; response_count: number; unread_count: number };
type PersonalFormRow = FormRow & { owner_subject: string; shared_with: string[] };
type SubmissionRow = { id: string; form_id: string; form_title: string; question_snapshot: unknown; answers: unknown; submitted_at: Date; review_state: FeedbackReviewState; follow_up_state: FeedbackFollowUpState };
type SharedResponseRow = { id: string; form_title: string; language: FeedbackLanguage; question_snapshot: unknown; answers: unknown; submitted_at: Date; share_expires_at: Date };
export type CreatedFeedbackSubmission = Readonly<{ id: string; shareToken?: string; shareExpiresAt?: string }>;

export interface FeedbackRepository {
  /** Reads and changes only the forms this person created or that were shared with them, and their responses. */
  person(who: FeedbackPerson): FeedbackPersonRepository;
  getPublicForm(token: string): Promise<FeedbackForm | undefined>;
  createSubmission(form: FeedbackForm, answers: Readonly<Record<string, string>>, shareDays?: FeedbackShareDays): Promise<CreatedFeedbackSubmission>;
  getSharedResponse(token: string): Promise<SharedFeedbackResponse | undefined>;
  readiness(): Promise<void>;
  close(): Promise<void>;
}

export interface FeedbackPersonRepository {
  listForms(): Promise<readonly PersonalFeedbackForm[]>;
  createForm(input: { language: FeedbackLanguage }): Promise<PersonalFeedbackForm>;
  /** Copies the saved content into a new unshared draft that this person owns, with its own public link and no responses. */
  duplicateForm(id: string): Promise<PersonalFeedbackForm | undefined>;
  getForm(id: string): Promise<PersonalFeedbackForm | undefined>;
  /** Refuses the change when someone saved the form after `expectedUpdatedAt`, so one editor cannot silently overwrite another. */
  updateForm(id: string, input: { language: FeedbackLanguage; title: string; introduction: string; questions: readonly FeedbackQuestion[]; expectedUpdatedAt: string }): Promise<PersonalFeedbackForm | undefined>;
  setFormStatus(id: string, status: FeedbackFormStatus, expectedUpdatedAt?: string): Promise<PersonalFeedbackForm | undefined>;
  rotateToken(id: string, expectedUpdatedAt?: string): Promise<PersonalFeedbackForm | undefined>;
  /** Only the creator can delete a form. */
  deleteForm(id: string): Promise<boolean>;
  /** Lets the creator give another person who can open Forms full access to the form and its responses. */
  shareForm(id: string, email: string): Promise<PersonalFeedbackForm | undefined>;
  /** The creator can remove anyone. Everyone else can only remove themselves. */
  unshareForm(id: string, email: string): Promise<boolean>;
  /** Emails of the other accounts that can open Forms, which are the only ones a form can be shared with. */
  shareCandidates(): Promise<readonly string[]>;
  listSubmissions(formId: string): Promise<readonly FeedbackSubmission[]>;
  listRecentSubmissions(limit: number): Promise<readonly FeedbackSubmission[]>;
  submissionPage(formId?: string, cursor?: SubmissionCursor): Promise<SubmissionPage>;
  getSubmission(id: string): Promise<FeedbackSubmission | undefined>;
  /** Changes only what `input` names. Someone who shares the form can have changed the other one meanwhile. */
  updateSubmission(id: string, input: { reviewState?: FeedbackReviewState; followUpState?: FeedbackFollowUpState }): Promise<FeedbackSubmission | undefined>;
  deleteSubmission(id: string): Promise<boolean>;
}

export function createPostgresFeedbackRepository(databaseUrl: string, options: { readOnly?: boolean; encryptionKey: Buffer; adminEmail: string }): FeedbackRepository {
  return feedbackRepository(connectPostgres(databaseUrl, { max: 3, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }), options.encryptionKey, options.adminEmail);
}

/** `adminEmail` names the admin, who can open Forms without a grant and so can receive shared forms. */
export function feedbackRepository(sql: Sql, key: Buffer, adminEmail?: string): FeedbackRepository {
  const encryption = createFeedbackEncryption(key);
  const formSelect = sql`select f.id, f.public_token, f.language, f.title, f.introduction, f.questions, f.status, f.created_at, f.updated_at,
    count(s.id)::int as response_count, count(s.id) filter (where s.review_state = 'unread')::int as unread_count
    from tools.feedback_forms f left join tools.feedback_submissions s on s.form_id = f.id`;
  const submissionSelect = sql`select s.id, s.form_id, f.title as form_title, s.question_snapshot, s.answers, s.submitted_at, s.submitted_at::text as cursor_time, s.review_state, s.follow_up_state
    from tools.feedback_submissions s join tools.feedback_forms f on f.id = s.form_id`;
  return {
    person(who) {
      const email = who.email.toLowerCase();
      const visible = sql`(f.owner_subject = ${who.subject} or f.id in (select form_id from tools.feedback_form_members where email = ${email}))`;
      const visibleForms = sql`select f.id from tools.feedback_forms f where ${visible}`;
      const members = sql`coalesce((select array_agg(m.email order by m.email) from tools.feedback_form_members m where m.form_id = f.id), '{}') as shared_with`;
      const personalSelect = sql`select f.id, f.public_token, f.language, f.title, f.introduction, f.questions, f.status, f.created_at, f.updated_at, f.owner_subject,
        count(s.id)::int as response_count, count(s.id) filter (where s.review_state = 'unread')::int as unread_count,
        ${members}
        from tools.feedback_forms f left join tools.feedback_submissions s on s.form_id = f.id`;
      const personal = (row: PersonalFormRow): PersonalFeedbackForm => ({ ...formFromRow(row), access: row.owner_subject === who.subject ? "owner" : "shared", sharedWith: row.shared_with.filter((member) => member !== email) });
      async function changeForm(id: string, changes: postgres.PendingQuery<postgres.Row[]>, expectedUpdatedAt?: string) {
        const expected = expectedUpdatedAt ?? (await getForm(id))?.updatedAt;
        if (!expected) return undefined;
        const [row] = await sql<PersonalFormRow[]>`update tools.feedback_forms f set ${changes},
          updated_at = greatest(date_trunc('milliseconds', clock_timestamp()), date_trunc('milliseconds', f.updated_at) + interval '1 millisecond')
          where f.id = ${id} and ${visible}
          and date_trunc('milliseconds', f.updated_at) = ${new Date(expected)}
          returning f.*, ${members},
            (select count(*)::int from tools.feedback_submissions where form_id = f.id) as response_count,
            (select count(*)::int from tools.feedback_submissions where form_id = f.id and review_state = 'unread') as unread_count`;
        if (row) return personal(row);
        const current = await getForm(id);
        if (current) throw new FeedbackConflict(current);
        return undefined;
      }
      async function getForm(id: string) {
        const [row] = await sql<PersonalFormRow[]>`${personalSelect} where f.id = ${id} and ${visible} group by f.id`;
        return row ? personal(row) : undefined;
      }
      return {
        async listForms() {
          const rows = await sql<PersonalFormRow[]>`${personalSelect} where ${visible} group by f.id order by f.updated_at desc`;
          return rows.map(personal);
        },
        async createForm(input) {
          const now = new Date();
          const id = randomUUID();
          await sql`insert into tools.feedback_forms (id, owner_subject, public_token, language, title, introduction, questions, status, created_at, updated_at)
            values (${id}, ${who.subject}, ${publicToken()}, ${input.language}, '', '', ${sql.json([])}, 'draft', ${now}, ${now})`;
          return required(await this.getForm(id));
        },
        async duplicateForm(id) {
          const now = new Date();
          const [row] = await sql<{ id: string }[]>`insert into tools.feedback_forms (id, owner_subject, public_token, language, title, introduction, questions, status, created_at, updated_at)
            select ${randomUUID()}, ${who.subject}, ${publicToken()}, language,
              case when title = '' then '' else left(title, 111) || case when language = 'de' then ' (Kopie)' else ' (copy)' end end,
              introduction, questions, 'draft', ${now}, ${now}
            from tools.feedback_forms f where f.id = ${id} and ${visible}
            returning id`;
          return row ? this.getForm(row.id) : undefined;
        },
        getForm,
        updateForm(id, input) {
          return changeForm(id, sql`language = ${input.language}, title = ${input.title}, introduction = ${input.introduction}, questions = ${sql.json([...input.questions])}`, input.expectedUpdatedAt);
        },
        setFormStatus(id, status, expectedUpdatedAt) {
          return changeForm(id, sql`status = ${status}`, expectedUpdatedAt);
        },
        rotateToken(id, expectedUpdatedAt) {
          return changeForm(id, sql`public_token = ${publicToken()}`, expectedUpdatedAt);
        },
        async deleteForm(id) {
          const rows = await sql<{ id: string }[]>`delete from tools.feedback_forms where id = ${id} and owner_subject = ${who.subject} returning id`;
          return rows.length === 1;
        },
        async shareForm(id, rawEmail) {
          const invitee = rawEmail.trim().toLowerCase();
          if (invitee === email) throw new FeedbackValidationError("invalid_email", "You already have access to this form.");
          const [form] = await sql<{ id: string }[]>`select id from tools.feedback_forms where id = ${id} and owner_subject = ${who.subject}`;
          if (!form) return undefined;
          if (!(await this.shareCandidates()).includes(invitee)) throw new FeedbackValidationError("share_not_allowed", "This person cannot open Forms yet. Ask the admin to give them Forms access first.");
          await sql`insert into tools.feedback_form_members (form_id, email, added_at) values (${id}, ${invitee}, ${new Date()}) on conflict do nothing`;
          return this.getForm(id);
        },
        async shareCandidates() {
          const rows = await sql<{ email: string }[]>`select p.email from tools.people p join tools.product_grants g on g.person_id = p.id and g.product_id = 'feedback'`;
          const emails = new Set(rows.map((row) => row.email));
          if (adminEmail) emails.add(adminEmail.toLowerCase());
          emails.delete(email);
          return [...emails].sort();
        },
        async unshareForm(id, rawEmail) {
          const target = rawEmail.trim().toLowerCase();
          const rows = await sql<{ email: string }[]>`delete from tools.feedback_form_members m where m.form_id = ${id} and m.email = ${target}
            and (${target === email} or m.form_id in (select id from tools.feedback_forms where owner_subject = ${who.subject})) returning m.email`;
          return rows.length === 1;
        },
        async listSubmissions(formId) {
          const rows = await sql<SubmissionRow[]>`${submissionSelect} where s.form_id = ${formId} and f.id in (${visibleForms}) order by s.submitted_at desc, s.id desc`;
          return rows.map((row) => submissionFromRow(row, encryption));
        },
        async listRecentSubmissions(limit) {
          const rows = await sql<SubmissionRow[]>`${submissionSelect} where f.id in (${visibleForms}) order by s.submitted_at desc, s.id desc limit ${Math.max(1, Math.min(200, limit))}`;
          return rows.map((row) => submissionFromRow(row, encryption));
        },
        async submissionPage(formId, cursor) {
          const limit = 50;
          const rows = await sql<(SubmissionRow & { cursor_time: string })[]>`${submissionSelect}
            where f.id in (${visibleForms})
            ${formId === undefined ? sql`` : sql`and s.form_id = ${formId}`}
            ${cursor ? sql`and (s.submitted_at, s.id) < (${cursor.submittedAt}::text::timestamptz, ${cursor.id}::uuid)` : sql``}
            order by s.submitted_at desc, s.id desc limit ${limit + 1}`;
          const last = rows[limit - 1];
          return {
            submissions: rows.slice(0, limit).map((row) => submissionFromRow(row, encryption)),
            nextCursor: last && rows.length > limit ? { submittedAt: last.cursor_time, id: last.id } : undefined,
          };
        },
        async getSubmission(id) {
          const [row] = await sql<SubmissionRow[]>`${submissionSelect} where s.id = ${id} and f.id in (${visibleForms})`;
          return row ? submissionFromRow(row, encryption) : undefined;
        },
        async updateSubmission(id, input) {
          await sql`update tools.feedback_submissions set review_state = coalesce(${input.reviewState ?? null}, review_state), follow_up_state = coalesce(${input.followUpState ?? null}, follow_up_state) where id = ${id} and form_id in (${visibleForms})`;
          return this.getSubmission(id);
        },
        async deleteSubmission(id) {
          const rows = await sql<{ id: string }[]>`delete from tools.feedback_submissions where id = ${id} and form_id in (${visibleForms}) returning id`;
          return rows.length === 1;
        }
      };
    },
    async getPublicForm(token) {
      const [row] = await sql<FormRow[]>`${formSelect} where f.public_token = ${token} and f.status = 'active' group by f.id`;
      return row ? formFromRow(row) : undefined;
    },
    async createSubmission(form, answers, shareDays) {
      const id = randomUUID();
      const shareToken = shareDays ? randomBytes(32).toString("base64url") : undefined;
      const shareExpiresAt = shareDays ? new Date(Date.now() + shareDays * 86_400_000) : undefined;
      const encryptedSnapshot = encryption.encrypt(form.questions, id, "question_snapshot");
      const encryptedAnswers = encryption.encrypt(answers, id, "answers");
      const inserted = await sql`insert into tools.feedback_submissions (id, form_id, question_snapshot, answers, submitted_at, review_state, follow_up_state, share_token_hash, share_expires_at)
        select ${id}, ${form.id}, ${sql.json(encryptedSnapshot)}, ${sql.json(encryptedAnswers)}, ${new Date()}, 'unread', ${wantsFeedbackFollowUp(form.questions, answers) ? "wanted" : "none"}, ${shareToken ? hashShareToken(shareToken) : null}, ${shareExpiresAt ?? null}
        from tools.feedback_forms f where f.id = ${form.id} and f.public_token = ${form.publicToken} and f.status = 'active'
          and date_trunc('milliseconds', f.updated_at) = ${new Date(form.updatedAt)} for share returning id`;
      if (!inserted.length) throw new FeedbackValidationError("form_changed", "This form changed. Open the latest link and try again.");
      return { id, ...(shareToken && shareExpiresAt ? { shareToken, shareExpiresAt: shareExpiresAt.toISOString() } : {}) };
    },
    async getSharedResponse(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
      const [row] = await sql<SharedResponseRow[]>`select s.id, f.title as form_title, f.language, s.question_snapshot, s.answers, s.submitted_at, s.share_expires_at
        from tools.feedback_submissions s join tools.feedback_forms f on f.id = s.form_id
        where s.share_token_hash = ${hashShareToken(token)} and s.share_expires_at > ${new Date()}`;
      return row ? { formTitle: row.form_title, language: row.language, questionSnapshot: encryption.decrypt<FeedbackQuestion[]>(row.question_snapshot, row.id, "question_snapshot"), answers: encryption.decrypt<Record<string, string>>(row.answers, row.id, "answers"), submittedAt: row.submitted_at.toISOString(), expiresAt: row.share_expires_at.toISOString() } : undefined;
    },
    async readiness() { await sql`select 1 from tools.feedback_forms limit 1`; },
    async close() { await sql.end(); }
  };
}

function publicToken() { return randomBytes(24).toString("base64url"); }
function hashShareToken(token: string) { return createHash("sha256").update(token).digest("hex"); }
function required<T>(value: T | undefined): T { if (!value) throw new Error("Feedback record was not found after mutation."); return value; }
function formFromRow(row: FormRow): FeedbackForm { return { id: row.id, publicToken: row.public_token, language: row.language ?? "en", title: row.title, introduction: row.introduction, questions: row.questions as FeedbackQuestion[], status: row.status, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), responseCount: row.response_count, unreadCount: row.unread_count }; }
function submissionFromRow(row: SubmissionRow, encryption: ReturnType<typeof createFeedbackEncryption>): FeedbackSubmission { return { id: row.id, formId: row.form_id, formTitle: row.form_title, questionSnapshot: encryption.decrypt<FeedbackQuestion[]>(row.question_snapshot, row.id, "question_snapshot"), answers: encryption.decrypt<Record<string, string>>(row.answers, row.id, "answers"), submittedAt: row.submitted_at.toISOString(), reviewState: row.review_state, followUpState: row.follow_up_state }; }
