import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { createFeedbackEncryption } from "./encryption.js";
import {
  type FeedbackFollowUpState,
  type FeedbackForm,
  type FeedbackLanguage,
  type FeedbackInboxForm,
  type FeedbackInboxQuery,
  type FeedbackFormStatus,
  type FeedbackQuestion,
  type FeedbackReviewState,
  type FeedbackSubmission,
  type FeedbackShareDays,
  type SharedFeedbackResponse,
  wantsFeedbackFollowUp
} from "./domain.js";

type FormRow = { id: string; public_token: string; language: FeedbackLanguage; title: string; introduction: string; questions: unknown; status: FeedbackFormStatus; created_at: Date; updated_at: Date; response_count: number; unread_count: number };
type SubmissionRow = { id: string; form_id: string; form_title: string; question_snapshot: unknown; answers: unknown; submitted_at: Date; review_state: FeedbackReviewState; follow_up_state: FeedbackFollowUpState };
type SharedResponseRow = { id: string; form_title: string; language: FeedbackLanguage; question_snapshot: unknown; answers: unknown; submitted_at: Date; share_expires_at: Date };
export type CreatedFeedbackSubmission = Readonly<{ id: string; shareToken?: string; shareExpiresAt?: string }>;

export interface FeedbackRepository {
  /** Reads and changes only the forms and responses of one person. */
  owner(subject: string): FeedbackOwnerRepository;
  getPublicForm(token: string): Promise<FeedbackForm | undefined>;
  createSubmission(form: FeedbackForm, answers: Readonly<Record<string, string>>, questionSnapshot?: readonly FeedbackQuestion[], shareDays?: FeedbackShareDays): Promise<CreatedFeedbackSubmission>;
  getSharedResponse(token: string): Promise<SharedFeedbackResponse | undefined>;
  readiness(): Promise<void>;
  close(): Promise<void>;
}

export interface FeedbackOwnerRepository {
  listForms(): Promise<readonly FeedbackInboxForm[]>;
  createForm(input: { language: FeedbackLanguage }): Promise<FeedbackForm>;
  getForm(id: string): Promise<FeedbackForm | undefined>;
  updateForm(id: string, input: { language: FeedbackLanguage; title: string; introduction: string; questions: readonly FeedbackQuestion[] }): Promise<FeedbackForm | undefined>;
  setFormStatus(id: string, status: FeedbackFormStatus): Promise<FeedbackForm | undefined>;
  rotateToken(id: string): Promise<FeedbackForm | undefined>;
  deleteForm(id: string): Promise<boolean>;
  listSubmissions(formId: string): Promise<readonly FeedbackSubmission[]>;
  listRecentSubmissions(limit: number, query?: FeedbackInboxQuery): Promise<readonly FeedbackSubmission[]>;
  getSubmission(id: string): Promise<FeedbackSubmission | undefined>;
  updateSubmission(id: string, input: { reviewState: FeedbackReviewState; followUpState: FeedbackFollowUpState }): Promise<FeedbackSubmission | undefined>;
  deleteSubmission(id: string): Promise<boolean>;
}

export function createPostgresFeedbackRepository(databaseUrl: string, options: { readOnly?: boolean; encryptionKey: Buffer }): FeedbackRepository {
  return feedbackRepository(connectPostgres(databaseUrl, { max: 3, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }), options.encryptionKey);
}

export function feedbackRepository(sql: Sql, key: Buffer): FeedbackRepository {
  const encryption = createFeedbackEncryption(key);
  const formColumns = sql`select f.id, f.public_token, f.language, f.title, f.introduction, f.questions, f.status, f.created_at, f.updated_at,
    count(s.id)::int as response_count, count(s.id) filter (where s.review_state = 'unread')::int as unread_count`;
  const formTables = sql`from tools.feedback_forms f left join tools.feedback_submissions s on s.form_id = f.id`;
  const formSelect = sql`${formColumns} ${formTables}`;
  const submissionSelect = sql`select s.id, s.form_id, f.title as form_title, s.question_snapshot, s.answers, s.submitted_at, s.review_state, s.follow_up_state
    from tools.feedback_submissions s join tools.feedback_forms f on f.id = s.form_id`;
  return {
    owner(owner) {
      const ownedForms = sql`select id from tools.feedback_forms where owner_subject = ${owner}`;
      return {
        async listForms() {
          const rows = await sql<(FormRow & { follow_up_count: number })[]>`${formColumns},
            count(s.id) filter (where s.follow_up_state = 'wanted' and s.review_state <> 'archived')::int as follow_up_count
            ${formTables} where f.owner_subject = ${owner} group by f.id order by f.updated_at desc`;
          return rows.map((row) => ({ ...formFromRow(row), followUpCount: row.follow_up_count }));
        },
        async createForm(input) {
          const now = new Date();
          const id = randomUUID();
          await sql`insert into tools.feedback_forms (id, owner_subject, public_token, language, title, introduction, questions, status, created_at, updated_at)
            values (${id}, ${owner}, ${publicToken()}, ${input.language}, '', '', ${sql.json([])}, 'draft', ${now}, ${now})`;
          return required(await this.getForm(id));
        },
        async getForm(id) {
          const [row] = await sql<FormRow[]>`${formSelect} where f.id = ${id} and f.owner_subject = ${owner} group by f.id`;
          return row ? formFromRow(row) : undefined;
        },
        async updateForm(id, input) {
          await sql`update tools.feedback_forms set language = ${input.language}, title = ${input.title}, introduction = ${input.introduction}, questions = ${sql.json([...input.questions])}, updated_at = ${new Date()} where id = ${id} and owner_subject = ${owner}`;
          return this.getForm(id);
        },
        async setFormStatus(id, status) {
          await sql`update tools.feedback_forms set status = ${status}, updated_at = ${new Date()} where id = ${id} and owner_subject = ${owner}`;
          return this.getForm(id);
        },
        async rotateToken(id) {
          await sql`update tools.feedback_forms set public_token = ${publicToken()}, updated_at = ${new Date()} where id = ${id} and owner_subject = ${owner}`;
          return this.getForm(id);
        },
        async deleteForm(id) {
          const rows = await sql<{ id: string }[]>`delete from tools.feedback_forms where id = ${id} and owner_subject = ${owner} returning id`;
          return rows.length === 1;
        },
        async listSubmissions(formId) {
          const rows = await sql<SubmissionRow[]>`${submissionSelect} where s.form_id = ${formId} and f.owner_subject = ${owner} order by s.submitted_at desc`;
          return rows.map((row) => submissionFromRow(row, encryption));
        },
        async listRecentSubmissions(limit, query) {
          const filters = {
            unread: sql`and s.review_state = 'unread'`,
            "follow-up": sql`and s.follow_up_state = 'wanted' and s.review_state <> 'archived'`,
            all: sql`and s.review_state <> 'archived'`,
            archived: sql`and s.review_state = 'archived'`
          };
          const before = query?.before;
          const rows = await sql<SubmissionRow[]>`${submissionSelect}
            where f.owner_subject = ${owner}
              ${query ? filters[query.filter] : sql``}
              ${query?.formId ? sql`and s.form_id = ${query.formId}` : sql``}
              ${before ? sql`and (s.submitted_at, s.id) < (${before.submittedAt}, ${before.id})` : sql``}
            order by s.submitted_at desc, s.id desc limit ${Math.max(1, Math.min(200, limit))}`;
          return rows.map((row) => submissionFromRow(row, encryption));
        },
        async getSubmission(id) {
          const [row] = await sql<SubmissionRow[]>`${submissionSelect} where s.id = ${id} and f.owner_subject = ${owner}`;
          return row ? submissionFromRow(row, encryption) : undefined;
        },
        async updateSubmission(id, input) {
          await sql`update tools.feedback_submissions set review_state = ${input.reviewState}, follow_up_state = ${input.followUpState} where id = ${id} and form_id in (${ownedForms})`;
          return this.getSubmission(id);
        },
        async deleteSubmission(id) {
          const rows = await sql<{ id: string }[]>`delete from tools.feedback_submissions where id = ${id} and form_id in (${ownedForms}) returning id`;
          return rows.length === 1;
        }
      };
    },
    async getPublicForm(token) {
      const [row] = await sql<FormRow[]>`${formSelect} where f.public_token = ${token} and f.status = 'active' group by f.id`;
      return row ? formFromRow(row) : undefined;
    },
    async createSubmission(form, answers, questionSnapshot = form.questions, shareDays) {
      const id = randomUUID();
      const shareToken = shareDays ? randomBytes(32).toString("base64url") : undefined;
      const shareExpiresAt = shareDays ? new Date(Date.now() + shareDays * 86_400_000) : undefined;
      const encryptedSnapshot = encryption.encrypt([...questionSnapshot], id, "question_snapshot");
      const encryptedAnswers = encryption.encrypt(answers, id, "answers");
      await sql`insert into tools.feedback_submissions (id, form_id, question_snapshot, answers, submitted_at, review_state, follow_up_state, share_token_hash, share_expires_at)
        values (${id}, ${form.id}, ${sql.json(encryptedSnapshot)}, ${sql.json(encryptedAnswers)}, ${new Date()}, 'unread', ${wantsFeedbackFollowUp(questionSnapshot, answers) ? "wanted" : "none"}, ${shareToken ? hashShareToken(shareToken) : null}, ${shareExpiresAt ?? null})`;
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
