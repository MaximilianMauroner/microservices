import { createHash, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { type Sql, type TransactionSql } from "postgres";
import { effectiveTransactions, ledgerContributions, ownedMoneyTables, type MoneyOwner } from "./money-ledger-sql.js";
import type { MoneyTrackerSnapshot } from "./money-tracker.js";
import { fifoRealizedGains, type MoneyRealizedGainAnalytics } from "./money-investment-domain.js";
import { moneyDisplayDescription, moneyMerchantName, moneyTransferReviewDescription } from "./money-description.js";
import { moneyMarketInstrumentName } from "./money-market-data-catalog.js";
import {
  berlinClock,
  MONEY_CATEGORIES,
  SPARKASSE_TRANSFER_TYPES,
  MoneyImportValidationError,
  inferMoneyCategory,
  revolutCashSourceKey,
  revolutSavingsSourceKeys,
  revolutTradingMatchKey,
  REVOLUT_TRADING_FORMAT,
  REVOLUT_CASH_FORMAT,
  type MoneyBalanceSnapshotInput,
  type MoneyCategory,
  type MoneyImportFormat,
  type MoneyInvestmentEventInput,
  type MoneyLedgerTransaction,
  type MoneyTransferDisposition
} from "./money-import-domain.js";
import {
  inferTransferDisposition,
  isCardFundingDebit,
  isRuleTransferCandidate,
  matchCardFundingPairs,
  transferRuleMatches,
  type MoneyTransferPairRule,
  type MoneyTransferRule
} from "./money-transfer-inference.js";
import { survivingBalances, type SurvivingBalance, type SurvivingBalanceRow } from "./money-surviving-balances.js";
import { closingRow, compareStatement, groupBy, joinPairs, MAX_CLOCK_SHIFT, type DuplicatePair, type Period } from "./money-cash-statements.js";
import type { MoneyCashFlowDay, MoneyCashItemDay, MoneyCashSnapshotPoint, MoneySpendingRow } from "./money-checkin-domain.js";
import { categoryRuleMatcher, isRuleCategorized, normalizeCategoryRuleText, type MoneyCategoryRuleDefinition, type MoneyCategoryRuleField, type MoneyCategoryRuleOperator, type MoneyCategoryRuleSubject } from "./money-category-rules.js";

export type MoneyImportCommitInput = Readonly<{
  digest: string; format: MoneyImportFormat; filename: string; bytes: number; rowCount: number; actor: string;
  transactions: readonly MoneyLedgerTransaction[]; investmentEvents: readonly MoneyInvestmentEventInput[];
  balanceSnapshots: readonly MoneyBalanceSnapshotInput[]; warnings: readonly string[];
}>;

export type MoneyImportReceipt = Readonly<{
  id: string; digest: string; format: MoneyImportFormat; filename: string; rowCount: number;
  insertedCount: number; duplicateCount: number; committedAt: string; replay: boolean;
}>;
export type MoneyImportSummary = Omit<MoneyImportReceipt, "replay"> & Readonly<{ bytes: number; actor: string }>;
export type MoneyImportDeletion = Readonly<{ transactionCount: number; investmentEventCount: number; balanceSnapshotCount: number }>;
export type MoneyReimportResult = Readonly<{ importCount: number; transactionCount: number; linkedPairCount: number }>;

export type MoneyActivityItem = Readonly<{
  id: string; occurredAt: string; accountId?: string; accountName: string; description: string; amountMinor: number; feeMinor: number;
  taxMinor: number; currency: string; status: MoneyLedgerTransaction["status"]; sourceType: string;
  flowKind: MoneyLedgerTransaction["flowKind"]; category: MoneyCategory; categoryOrigin: "source" | "rule" | "manual";
  transferGroupId?: string;
  transferDisposition?: MoneyTransferDisposition;
  needsTransferReview: boolean;
  rawDescription?: string;
}>;
export type MoneyTransferReviewGroup = Readonly<{
  representativeId: string;
  accountName: string;
  description: string;
  sourceType: string;
  direction: "inflow" | "outflow";
  currency: string;
  count: number;
  totalMinor: number;
  items: readonly MoneyActivityItem[];
}>;
/** A stored category rule in match order, with the number of rows whose category it set. */
export type MoneyCategoryRule = MoneyCategoryRuleDefinition & Readonly<{
  id: string;
  accountName?: string;
  rowCount: number;
  updatedAt: string;
}>;
export type MoneyCategoryRuleInput = MoneyCategoryRuleDefinition;
/** A row a rule change touches: it matches the condition, or its category changes when the rules are applied. */
export type MoneyCategoryRuleChange = Readonly<{
  id: string; date: string; accountName: string; description: string; amountMinor: number; currency: string;
  category: MoneyCategory; categoryOrigin: "source" | "rule" | "manual"; nextCategory: MoneyCategory; matches: boolean;
}>;
export type MoneyCategoryRulePreview = Readonly<{
  /** Spending and refund rows that match the condition. */
  matchCount: number;
  /** Rows whose category changes when the rule is saved first in match order. */
  changeCount: number;
  /** Matching rows with a manual category. They keep it. */
  manualCount: number;
  /** Fingerprint of every row touched by this preview, verified before saving. */
  previewToken: string;
  /** The newest touched rows. */
  examples: readonly MoneyCategoryRuleChange[];
}>;
export type MoneyTransferRuleInput = Omit<MoneyTransferRule, "id" | "priority">;
export type MoneyTransferRulePreview = Readonly<{
  matchCount: number;
  /** Fingerprint of every unresolved transfer matched by this preview, verified before saving. */
  previewToken: string;
  examples: readonly Readonly<{ id: string; date: string; accountName: string; description: string; amountMinor: number; currency: string }>[];
}>;
/** A provider and statement type seen on transfer rows, offered as rule conditions. */
export type MoneyTransferRuleOption = Readonly<{ provider: string; sourceType: string; count: number; unresolvedCount: number }>;
export type MoneySpendingAnalytics = Readonly<{
  /** Spending is net of refunds. refundsMinor reports the amount already deducted. */
  months: readonly Readonly<{ month: string; observed: boolean; spendMinor: number; refundsMinor: number; incomeMinor: number; feesMinor: number; taxesMinor: number; netCashFlowMinor: number }>[];
  categories: readonly Readonly<{ category: MoneyCategory; amountMinor: number; count: number }>[];
  categoryMonths: readonly Readonly<{ month: string; category: MoneyCategory; amountMinor: number; count: number }>[];
  merchantMonths: readonly Readonly<{ month: string; category: MoneyCategory; description: string; amountMinor: number; count: number }>[];
  categoryActivity: readonly MoneyActivityItem[];
  uncategorizedCount: number;
}>;
export type MoneyInvestmentAnalytics = Readonly<{
  positions: readonly Readonly<{ symbol: string; name?: string; assetClass?: string; quantity: string; boughtMinor: number; soldMinor: number; incomeMinor: number; feesMinor: number; taxesMinor: number; currency: string }>[];
  trades: readonly Readonly<{ date: string; eventKind: "buy" | "sell"; symbol: string; name?: string; quantity: string; amountMinor: number; feeMinor: number; currency: string }>[];
  totals: Readonly<{ eventCount: number; boughtMinor: number; soldMinor: number; incomeMinor: number; feesMinor: number; taxesMinor: number }>;
  realized: MoneyRealizedGainAnalytics;
}>;
export type MoneyPlanningAnalytics = Readonly<{
  ready: boolean;
  unresolvedTransferCount: number;
  medianMonthlyNetMinor: number;
  observedMonthCount: number;
  projections: readonly Readonly<{ months: 6 | 12 | 60; changeMinor: number }>[];
}>;
/** An uncategorized spending row with the categories that earlier rows with the same description used. */
export type MoneyReviewCategoryItem = MoneyActivityItem & Readonly<{
  /** Other uncategorized rows in the same account with the same description. The item is the newest row of that group. */
  similarCount: number;
  /** Sum of every uncategorized row in the group, this one included. */
  groupTotalMinor: number;
  /** When the oldest uncategorized row of the group happened. */
  firstOccurredAt: string;
  suggestions: readonly MoneyCategory[];
}>;
export type MoneyReviewQueue = Readonly<{
  items: readonly MoneyReviewCategoryItem[];
  /** The most used spending categories, offered when a row has no history. */
  commonCategories: readonly MoneyCategory[];
}>;
export type MoneyDuplicateDecision = "same" | "different";
/** Two stored rows that may be one movement. Both count until the person confirms that they are the same. */
export type MoneyDuplicatePair = Readonly<{ id: string; copy: MoneyActivityItem; original: MoneyActivityItem; decision?: MoneyDuplicateDecision }>;
/** otherRows counts spending and refund rows that a rule, not a manual choice, put in Other. */
export type MoneyReviewCounts = Readonly<{ uncategorized: number; transfers: number; duplicates?: number; spendingRows?: number; otherRows?: number }>;
export type MoneyLedgerSnapshot = MoneyTrackerSnapshot & Readonly<{
  imports: readonly MoneyImportSummary[]; activity: readonly MoneyActivityItem[]; transactionCount: number; revertedCount: number;
  currentMonthTransactionAccounts: readonly string[];
  recentTransactionMonths?: readonly Readonly<{ accountId: string; month: string }>[];
  transferReview: Readonly<{ linkedPairs: number; unlinkedCount: number; unresolvedPositiveCount: number; unresolvedNegativeCount: number }>;
  transferReviewGroups: readonly MoneyTransferReviewGroup[];
  categoryRules: readonly MoneyCategoryRule[];
  transferRules: readonly MoneyTransferRule[];
  transferPairRules: readonly MoneyTransferPairRule[];
  transferRuleOptions: readonly MoneyTransferRuleOption[];
  spending: MoneySpendingAnalytics; investments: MoneyInvestmentAnalytics; planning: MoneyPlanningAnalytics;
  reviewCounts: MoneyReviewCounts; reviewQueue: MoneyReviewQueue; duplicatePairs: readonly MoneyDuplicatePair[];
}>;
export type MoneyActivityPage = Readonly<{ items: readonly MoneyActivityItem[]; total: number; hasMore: boolean }>;
export type MoneyActivitySortKey = "date" | "description" | "account" | "flow" | "category" | "costs" | "amount";
export type MoneyActivitySortDirection = "asc" | "desc";
export type MoneyActivityPageInput = Readonly<{ query: string; flow?: MoneyLedgerTransaction["flowKind"]; accountId?: string; category?: MoneyCategory; fromMonth?: string; toMonth?: string; reviewOnly?: boolean; sort?: MoneyActivitySortKey; direction?: MoneyActivitySortDirection; offset: number; limit: number }>;
export const MONEY_LEDGER_SCOPES = ["overview", "spending", "transactions", "accounts", "investments", "plan", "review"] as const;
export type MoneyLedgerViewScope = (typeof MONEY_LEDGER_SCOPES)[number];
export type MoneyLedgerScope = MoneyLedgerViewScope | "all";
const MONEY_LEDGER_QUERY_SCOPES = {
  imports: ["review"],
  currentMonthTransactions: ["review"],
  categoryRules: ["review"],
  transferRules: ["review"],
  transferRuleOptions: ["review"],
  activity: ["transactions"],
  counts: ["transactions", "review"],
  reviewCounts: ["overview", "spending", "transactions", "accounts", "investments", "plan", "review"],
  reviewQueue: ["review"],
  duplicatePairs: ["review"],
  transferSummary: ["overview", "spending", "plan", "review"],
  transferReview: ["review"],
  monthlyCashFlow: ["overview", "spending", "plan"],
  categoryTotals: ["spending"],
  categoryMonths: ["overview", "spending"],
  merchantMonths: ["spending"],
  categoryActivity: ["spending"],
  investmentPositions: ["investments"],
  investmentTotals: ["investments"],
  tradeMarkers: ["investments"],
  realizedEvents: ["investments"],
  balanceSnapshots: ["overview", "transactions", "accounts", "plan", "review"]
} as const satisfies Record<string, readonly MoneyLedgerViewScope[]>;
export type MoneyLedgerQuery = keyof typeof MONEY_LEDGER_QUERY_SCOPES;

export function moneyLedgerQueriesFor(scope: MoneyLedgerScope): readonly MoneyLedgerQuery[] {
  const queries = Object.keys(MONEY_LEDGER_QUERY_SCOPES) as MoneyLedgerQuery[];
  return scope === "all"
    ? queries
    : queries.filter((query) => {
        const scopes = MONEY_LEDGER_QUERY_SCOPES[query] as readonly MoneyLedgerViewScope[];
        return scopes.includes(scope);
      });
}

// Keep each multi-row statement comfortably below PostgreSQL's 65,535 parameter limit.
const ACCOUNT_INSERT_CHUNK_SIZE = 1_000;
const TRANSACTION_INSERT_CHUNK_SIZE = 2_000;
const RELATED_INSERT_CHUNK_SIZE = 5_000;

export interface MoneyRepository {
  owner(subject: string): MoneyOwnerRepository;
  readiness(): Promise<void>;
  close(): Promise<void>;
}

/** One person's Money data. Every read and write is limited to rows that person owns. */
export interface MoneyOwnerRepository {
  /** The keys of the rows that an import of this file would skip. */
  existingSourceKeys(file: Pick<MoneyImportCommitInput, "transactions" | "format" | "digest">): Promise<ReadonlySet<string>>;
  commitImport(input: MoneyImportCommitInput): Promise<MoneyImportReceipt>;
  reimportAll(): Promise<MoneyReimportResult>;
  deleteImport(importId: string): Promise<MoneyImportDeletion | undefined>;
  readLedgerSnapshot(scope: MoneyLedgerScope): Promise<MoneyLedgerSnapshot>;
  readReviewCounts(): Promise<MoneyReviewCounts>;
  readActivityPage(input: MoneyActivityPageInput): Promise<MoneyActivityPage>;
  setTransactionCategory(input: Readonly<{ transactionId: string; category: MoneyCategory; actor: string; createRule: boolean }>): Promise<Readonly<{ affectedCount: number }>>;
  /** Previews the rule first in match order. Pass ruleId to preview an edit of that rule. */
  previewCategoryRule(input: MoneyCategoryRuleInput & Readonly<{ ruleId?: string }>): Promise<MoneyCategoryRulePreview>;
  /** Creates or edits a rule, moves it first in match order, and applies all rules again. */
  saveCategoryRule(input: MoneyCategoryRuleInput & Readonly<{ ruleId?: string; actor: string; expectedMatchCount: number; previewToken: string }>): Promise<Readonly<{ ruleId: string; affectedCount: number }>>;
  /** Removes the rule and applies the remaining rules again. */
  deleteCategoryRule(ruleId: string): Promise<Readonly<{ affectedCount: number }> | undefined>;
  previewTransferRule(input: MoneyTransferRuleInput): Promise<MoneyTransferRulePreview>;
  /** Stores the rule first in match order and applies the rule set to unresolved transfers only. */
  createTransferRule(input: MoneyTransferRuleInput & Readonly<{ actor: string; expectedMatchCount: number; previewToken: string }>): Promise<Readonly<{ affectedCount: number }>>;
  /** Removes the rule. Transfers it already classified keep their disposition until the next reimport. */
  deleteTransferRule(ruleId: string): Promise<boolean>;
  setTransferDisposition(input: Readonly<{ transactionId: string; disposition: MoneyTransferDisposition }>): Promise<void>;
  setTransferDispositions(input: Readonly<{ transactionIds: readonly string[]; disposition: MoneyTransferDisposition }>): Promise<Readonly<{ affectedCount: number }>>;
  /** Decides pairs, or opens them again. Skips a pair if "same" would join two rows that one statement lists, because those are different movements. */
  decideDuplicates(input: Readonly<{ pairIds: readonly string[]; decision: MoneyDuplicateDecision | undefined }>): Promise<Readonly<{ affectedCount: number; skippedCount: number }>>;
  setAccountDeprecated(input: Readonly<{ accountId: string; deprecated: boolean }>): Promise<void>;
  addManualBalance(input: Readonly<({ accountId: string } | { accountName: string }) & { date: string; valueMinor: number; currency: string }>): Promise<void>;
  /** Europe/Berlin days with at least one committed import, oldest first. */
  readCheckInDays(): Promise<readonly string[]>;
  readCashSince(baseline: string): Promise<Readonly<{ snapshots: readonly MoneyCashSnapshotPoint[]; flows: readonly MoneyCashFlowDay[]; items: readonly MoneyCashItemDay[] }>>;
  /** Spending rows after a day, with the same definition as the category totals. */
  readSpendingSince(from: string): Promise<readonly MoneySpendingRow[]>;
}

export function createPostgresMoneyRepository(databaseUrl: string, options: { readOnly?: boolean } = {}): MoneyRepository {
  // Money queries scan a few thousand rows. JIT compilation of the effective-row queries costs about a second; running them takes milliseconds.
  return postgresMoneyRepository(connectPostgres(databaseUrl, { max: 4, idle_timeout: 120, connection: { jit: "off", ...(options.readOnly ? { default_transaction_read_only: true } : {}) } }));
}

export function postgresMoneyRepository(sql: Sql): MoneyRepository {
  return {
    owner: (subject) => ownerRepository(sql, ownedMoneyTables(sql, subject)),
    async readiness() { await sql`select 1 from tools.money_imports limit 1`; },
    close: () => sql.end()
  };
}

const SNAPSHOT_READ = "isolation level repeatable read read only";

function ownerRepository(pool: Sql, own: MoneyOwner): MoneyOwnerRepository {
  return {
    existingSourceKeys: ({ transactions, format, digest }) => pool.begin(SNAPSHOT_READ, async (sql) => {
      if (format !== REVOLUT_CASH_FORMAT) return new Set((await existingTransactionIds(sql, own, transactions)).keys());
      if ((await sql`select 1 from ${own.imports} owned_imports where digest = ${digest}`).length) return new Set(transactions.map((item) => item.sourceKey));
      const cash = await compareCashStatement(sql, own, transactions, digest);
      return new Set(transactions.flatMap((item) => cash.known.has(cash.keys.get(item.sourceKey)!) ? [item.sourceKey] : []));
    }),

    commitImport(input) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        await lockMoneyBalances(tx, own);
        const committedAt = new Date();
        const created = await tx<{ id: string }[]>`
          insert into tools.money_imports (id, owner_subject, digest, format, filename, bytes, source_row_count, inserted_row_count, duplicate_row_count, warnings, committed_at, created_by)
          values (${randomUUID()}, ${own.subject}, ${input.digest}, ${input.format}, ${input.filename}, ${input.bytes}, 0, 0, 0, ${tx.json([...input.warnings])}, ${committedAt}, ${input.actor})
          on conflict (owner_subject, digest) do nothing returning id`;
        const replay = !created[0];
        const [moneyImport] = await tx<ImportRow[]>`select id, digest, format, filename, bytes, source_row_count, inserted_row_count, duplicate_row_count, committed_at, created_by from ${own.imports} owned_imports where digest = ${input.digest}`;
        if (!moneyImport) throw new Error("Money import replay could not be read.");
        const importId = moneyImport.id;

        const accountIds = new Map<string, string>();
        for (const batch of chunks(uniqueAccounts(input.transactions), ACCOUNT_INSERT_CHUNK_SIZE)) {
          const saved = await tx<{ id: string; external_ref: string }[]>`
            insert into tools.money_accounts ${tx(batch.map((account) => ({ id: randomUUID(), owner_subject: own.subject, provider: account.provider,
              external_ref: account.externalRef, display_name: account.name, role: account.role, currency: account.currency,
              created_at: committedAt, updated_at: committedAt })))}
            on conflict (owner_subject, provider, external_ref) do update set display_name = excluded.display_name, role = excluded.role,
              currency = excluded.currency, updated_at = excluded.updated_at returning id, external_ref`;
          for (const account of saved) accountIds.set(account.external_ref, account.id);
        }

        // A cash statement that is stored adds nothing. In another one, only a certain match is skipped.
        const isCash = input.format === REVOLUT_CASH_FORMAT;
        const cash = await compareCashStatement(tx, own, isCash && !replay ? input.transactions : [], input.digest);
        const transactions = isCash && replay ? [] : input.transactions.map((item) => ({ ...item, sourceKey: cash.keys.get(item.sourceKey) ?? item.sourceKey }));
        const existingKeys = isCash ? cash.known : await existingTransactionIds(tx, own, transactions);
        const transactionIds = new Map<string, string>();
        let insertedCount = 0;
        for (const batch of chunks(transactions.filter((item) => !existingKeys.has(item.sourceKey)), TRANSACTION_INSERT_CHUNK_SIZE)) {
          const values = batch.map((item) => ({
            id: randomUUID(), owner_subject: own.subject, account_id: requiredAccountId(accountIds, item.accountExternalRef), import_id: importId,
            source_key: item.sourceKey, source_row: item.sourceRow, occurred_at: item.occurredAt, completed_at: item.completedAt ?? null,
            local_date: item.localDate, description: item.description, amount_minor: item.amountMinor, fee_minor: item.feeMinor,
            tax_minor: item.taxMinor, balance_after_minor: item.balanceAfterMinor ?? null, currency: item.currency, status: item.status,
            base_amount_minor: item.baseAmountMinor ?? null, base_fee_minor: item.baseFeeMinor ?? null,
            base_tax_minor: item.baseTaxMinor ?? null, base_currency: item.baseCurrency ?? null,
            source_type: item.sourceType, mcc: item.mcc ?? null, flow_kind: item.flowKind, category: item.category,
            category_origin: "source", transfer_group_id: null, transfer_disposition: null, transfer_origin: null
          }));
          const inserted = await tx<{ id: string; source_key: string }[]>`insert into tools.money_transactions ${tx(values)} on conflict (owner_subject, source_key) do nothing returning id, source_key`;
          for (const row of inserted) transactionIds.set(row.source_key, row.id);
          insertedCount += inserted.length;
        }
        if (isCash && insertedCount + existingKeys.size !== transactions.length) throw new Error("A row of the cash statement was not stored.");
        await addDuplicatePairs(tx, own, cash.pairs, committedAt);

        const eventValues = input.investmentEvents.flatMap((event) => {
          const transactionId = transactionIds.get(event.transactionSourceKey);
          return transactionId ? [{ id: randomUUID(), owner_subject: own.subject, transaction_id: transactionId, event_kind: event.eventKind, symbol: event.symbol ?? null,
            name: event.name ?? null, asset_class: event.assetClass ?? null, quantity: event.quantity ?? null, unit_price: event.unitPrice ?? null,
            price_currency: event.priceCurrency ?? null, fx_rate: event.fxRate ?? null }] : [];
        });
        for (const batch of chunks(eventValues, RELATED_INSERT_CHUNK_SIZE)) if (batch.length) await tx`insert into tools.money_investment_events ${tx(batch)} on conflict (transaction_id) do nothing`;

        for (const batch of chunks(replay || isCash ? [] : input.balanceSnapshots, RELATED_INSERT_CHUNK_SIZE)) {
          const values = batch.map((item) => ({ owner_subject: own.subject, account_id: requiredAccountId(accountIds, item.accountExternalRef), snapshot_date: item.date,
            observed_at: item.observedAt, value_minor: item.valueMinor, currency: item.currency, origin: "import", import_id: importId }));
          if (values.length) await tx`insert into tools.money_balance_snapshots ${tx(values)} on conflict (account_id, snapshot_date, origin) do update set observed_at = excluded.observed_at, value_minor = excluded.value_minor, currency = excluded.currency, import_id = excluded.import_id
            where excluded.observed_at > tools.money_balance_snapshots.observed_at
              or (excluded.observed_at = tools.money_balance_snapshots.observed_at and excluded.value_minor <> tools.money_balance_snapshots.value_minor)`;
        }
        const members = transactions.flatMap(({ sourceKey, sourceRow }) => { const id = transactionIds.get(sourceKey) ?? existingKeys.get(sourceKey); return id ? [{ id, sourceRow }] : []; });
        for (const batch of chunks(members, RELATED_INSERT_CHUNK_SIZE)) {
          const ids = batch.map((member) => member.id);
          await tx`insert into tools.money_import_transactions (import_id, transaction_id, source_row)
            select import_id, id, null::integer from ${own.transactions} owned_transactions where id in ${tx(ids)} and import_id <> ${importId}
            union all select ${importId}::uuid, id, source_row from unnest(${ids}::uuid[], ${batch.map((member) => member.sourceRow)}::integer[]) as members(id, source_row)
            on conflict do nothing`;
        }
        await refreshInferredTransactions(tx, own, isCash
          ? input.transactions.flatMap((item) => [item, { ...item, sourceKey: cashRowKey(item, input.digest) }])
          : input.transactions.filter((transaction) => !transactionIds.has(transaction.sourceKey)));
        const [saved] = replay ? [] : await tx<ImportRow[]>`
          update tools.money_imports set source_row_count = ${input.rowCount}, inserted_row_count = ${insertedCount}, duplicate_row_count = ${input.rowCount - insertedCount}
          where owner_subject = ${own.subject} and id = ${importId} returning id, digest, format, filename, bytes, source_row_count, inserted_row_count, duplicate_row_count, committed_at, created_by`;
        if (isCash && !replay) {
          const days = await applyDuplicateDecisions(tx, own, members.map((member) => member.id));
          await storeCashBalances(tx, own, await readCashClosings(tx, own, [...days, ...await cashDaysOf(tx, own, importId)]));
        }
        await linkUnambiguousTransfers(tx, own);
        await applyCategoryRules(tx, own);
        await restoreChangedDeprecatedAccounts(tx, own);
        return saved ? receipt(saved, false) : receipt(moneyImport, true);
      });
    },

    reimportAll() {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const [count] = await tx<{ import_count: string }[]>`select count(*)::text import_count from ${own.imports} owned_imports`;
        const rows = await tx<{ id: string }[]>`select id from tools.money_transactions where owner_subject = ${own.subject} and import_id is not null order by id for update`;
        await tx`update tools.money_accounts set display_name = case role
            when 'investment' then 'Trade Republic Investments'
            else 'Trade Republic Cash'
          end, updated_at = now()
          where owner_subject = ${own.subject} and provider = 'portfolio_export'`;
        await relinkAutomaticTransfers(tx, own);
        await applyCategoryRules(tx, own);
        const [linked] = await tx<{ linked_pair_count: string }[]>`select count(distinct transfer_group_id)::text linked_pair_count
          from ${own.transactions} owned_transactions where transfer_group_id is not null`;
        return { importCount: integer(count?.import_count ?? "0"), transactionCount: rows.length, linkedPairCount: integer(linked?.linked_pair_count ?? "0") };
      });
    },

    deleteImport(importId) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        await lockMoneyBalances(tx, own);
        const [moneyImport] = await tx<{ id: string }[]>`select id from tools.money_imports where owner_subject = ${own.subject} and id = ${importId} for update`;
        if (!moneyImport) return undefined;

        await tx`insert into tools.money_import_transactions (import_id, transaction_id)
          select import_id, id from ${own.transactions} owned_transactions
          where import_id = ${importId} or id in (
            select transaction_id from tools.money_import_transactions where import_id = ${importId})
          on conflict do nothing`;
        const onlyHere = tx`select member.transaction_id from tools.money_import_transactions member
          where member.import_id = ${importId} and not exists (select 1 from tools.money_import_transactions other
            where other.transaction_id = member.transaction_id and other.import_id <> ${importId})`;
        // The person made these choices for the movement, so its hidden copies in other statements take them over.
        await tx`update tools.money_transactions kept set category = shown.category, category_origin = 'manual', category_rule_id = null
          from tools.money_transactions shown where kept.owner_subject = ${own.subject} and shown.id = kept.duplicate_of
            and shown.category_origin = 'manual' and shown.id in (${onlyHere}) and kept.id not in (${onlyHere})`;
        await tx`update tools.money_transactions kept set transfer_disposition = shown.transfer_disposition, transfer_origin = 'manual'
          from tools.money_transactions shown where kept.owner_subject = ${own.subject} and shown.id = kept.duplicate_of and kept.flow_kind = 'transfer'
            and shown.transfer_origin = 'manual' and shown.transfer_group_id is null and shown.id in (${onlyHere}) and kept.id not in (${onlyHere})`;
        // One copy takes over the link to the other side of a transfer. It is the copy that applyDuplicateDecisions shows next.
        // An automatic link gives way to a choice that the person made on a copy.
        const heirs = await tx<{ id: string; shown: string }[]>`select distinct on (shown.id) kept.id, shown.id shown
          from ${own.transactions} kept join ${own.transactions} shown on shown.id = kept.duplicate_of join ${own.imports} i on i.id = kept.import_id
          where shown.transfer_group_id is not null and (shown.transfer_origin = 'manual' or not exists (select 1 from ${own.transactions} rival
              where rival.duplicate_of = shown.id and rival.transfer_origin = 'manual' and rival.id not in (${onlyHere})))
            and kept.flow_kind = 'transfer' and shown.id in (${onlyHere}) and kept.id not in (${onlyHere})
          order by shown.id, (kept.category_origin = 'manual')::int + (kept.transfer_origin is not distinct from 'manual')::int desc, i.committed_at, kept.source_row, kept.id`;
        for (const heir of heirs) {
          await tx`update tools.money_transactions kept set transfer_group_id = shown.transfer_group_id, transfer_disposition = shown.transfer_disposition, transfer_origin = shown.transfer_origin
            from tools.money_transactions shown where kept.owner_subject = ${own.subject} and kept.id = ${heir.id} and shown.id = ${heir.shown}`;
          await tx`update tools.money_transactions set transfer_group_id = null where owner_subject = ${own.subject} and id = ${heir.shown}`;
        }
        // When the other side goes too, the copy keeps the person's choice without the link.
        await tx`update tools.money_transactions set transfer_group_id = null
          where owner_subject = ${own.subject} and id = any(${heirs.map((heir) => heir.id)}::uuid[]) and transfer_origin = 'manual'
            and transfer_group_id in (select transfer_group_id from ${own.transactions} other_side where other_side.id in (${onlyHere}))`;
        await tx`update tools.money_transactions set transfer_group_id = null, transfer_disposition = null, transfer_origin = null
          where owner_subject = ${own.subject} and transfer_group_id in (select transfer_group_id from ${own.transactions} owned_transactions where id in (${onlyHere}) and transfer_group_id is not null)`;

        const cashDays = await cashDaysOf(tx, own, importId);
        const deletedEvents = await tx<{ id: string }[]>`delete from tools.money_investment_events
          where owner_subject = ${own.subject} and transaction_id in (${onlyHere}) returning id`;
        const deletedTransactions = await tx<{ id: string }[]>`delete from tools.money_transactions
          where owner_subject = ${own.subject} and id in (${onlyHere}) returning id`;
        await tx`update tools.money_transactions kept set import_id = (
            select member.import_id from tools.money_import_transactions member
            join ${own.imports} remaining on remaining.id = member.import_id
            where member.transaction_id = kept.id and member.import_id <> ${importId}
            order by remaining.committed_at, remaining.id limit 1)
          where kept.owner_subject = ${own.subject} and kept.import_id = ${importId}`;
        await tx`delete from tools.money_import_transactions where import_id = ${importId}`;
        const closings = await readCashClosings(tx, own, [...cashDays, ...await applyDuplicateDecisions(tx, own, [])]);
        await rebuildBalancesWithout(tx, own, importId, closings);
        // A balance of the deleted statement must not stand in the way of one that a cash statement still shows.
        const deletedSnapshots = await tx<CashDay[]>`delete from tools.money_balance_snapshots
          where owner_subject = ${own.subject} and import_id = ${importId} returning account_id "accountId", snapshot_date::text date`;
        await storeCashBalances(tx, own, closings);
        await tx`delete from tools.money_imports where owner_subject = ${own.subject} and id = ${importId}`;
        await linkUnambiguousTransfers(tx, own);
        await applyCategoryRules(tx, own);
        await restoreChangedDeprecatedAccounts(tx, own);

        return {
          transactionCount: deletedTransactions.length,
          investmentEventCount: deletedEvents.length,
          balanceSnapshotCount: deletedSnapshots.filter((day) => !closings.get(dayKey(day))?.balance).length
        };
      });
    },

    readLedgerSnapshot: (scope) => pool.begin(SNAPSHOT_READ, async (sql) => {
      const queries = new Set(moneyLedgerQueriesFor(scope));
      const needs = (query: MoneyLedgerQuery) => queries.has(query);
      const [transferRuleSet, imports, currentMonthTransactions, categoryRules, activity, count, transfers, transferReviewItems, monthly, categories, categoryMonths, merchantMonths, categoryActivity, events, investmentTotals, tradeMarkers, realizedEvents, snapshotRows, transferRuleOptions, reviewCounts, reviewQueue, duplicatePairs, openDuplicates] = await Promise.all([
        needs("transferRules") ? readTransferRules(sql, own) : { rules: [], pairRules: [] },
        needs("imports") ? sql<ImportRow[]>`select id, digest, format, filename, bytes, source_row_count, inserted_row_count, duplicate_row_count, committed_at, created_by from ${own.imports} owned_imports order by committed_at desc limit 50` : emptyRows<ImportRow>(),
        needs("currentMonthTransactions") ? sql<{ account_id: string; month: string }[]>`select distinct account_id::text account_id, to_char(local_date, 'YYYY-MM') as month from ${own.transactions} owned_transactions
          where status = 'completed' and local_date >= date_trunc('month', current_date) - interval '1 month'
            and local_date < date_trunc('month', current_date) + interval '2 months'` : emptyRows<{ account_id: string; month: string }>(),
        needs("categoryRules") ? sql<CategoryRuleRow[]>`select r.id::text id, r.account_id::text account_id, a.display_name account_name,
          r.match_field, r.match_operator, r.match_value, r.category, r.updated_at, coalesce(used.row_count, 0)::text row_count
          from ${own.categoryRules} r
          left join ${own.accounts} a on a.id = r.account_id
          left join (select category_rule_id, count(*) row_count from (${effectiveTransactions(sql, own)}) effective
            where category_rule_id is not null group by category_rule_id) used on used.category_rule_id = r.id
          where r.active order by r.priority desc, r.id` : emptyRows<CategoryRuleRow>(),
        needs("activity") ? sql<ActivityRow[]>`select t.id, t.occurred_at, t.account_id::text account_id, a.display_name account_name, t.description, t.amount_minor, t.fee_minor, t.tax_minor, t.currency, t.status, t.source_type, t.flow_kind, t.category, t.category_origin, t.transfer_group_id, t.transfer_disposition
          from (${effectiveTransactions(sql, own)}) t join ${own.accounts} a on a.id = t.account_id
          order by t.occurred_at desc, t.source_row desc limit 50` : emptyRows<ActivityRow>(),
        needs("counts") ? sql<{ count: string; reverted_count: string }[]>`select
          (select count(*)::text from (${effectiveTransactions(sql, own)}) effective) count,
          (select count(*)::text from ${own.transactions} owned_transactions where status = 'reverted') reverted_count` : emptyRows<{ count: string; reverted_count: string }>(),
        needs("transferSummary") ? sql<TransferReviewRow[]>`select count(distinct transfer_group_id)::text linked_pairs,
          count(*) filter (where transfer_group_id is null)::text unlinked_count,
          count(*) filter (where transfer_group_id is null and transfer_disposition is null and amount_minor > 0)::text unresolved_positive_count,
          count(*) filter (where transfer_group_id is null and transfer_disposition is null and amount_minor < 0)::text unresolved_negative_count
          from (${effectiveTransactions(sql, own)}) effective where flow_kind = 'transfer'` : emptyRows<TransferReviewRow>(),
        needs("transferReview") ? sql<ActivityRow[]>`select t.id, t.occurred_at, t.account_id::text account_id, a.display_name account_name,
          t.description, t.amount_minor, t.fee_minor, t.tax_minor, t.currency, t.status, t.source_type,
          t.flow_kind, t.category, t.category_origin, t.transfer_group_id, t.transfer_disposition
          from (${effectiveTransactions(sql, own)}) t join ${own.accounts} a on a.id = t.account_id
          where t.flow_kind = 'transfer'
            and t.transfer_group_id is null and t.transfer_disposition is null
          order by a.display_name, t.occurred_at desc, t.source_row desc, t.id desc` : emptyRows<ActivityRow>(),
        needs("monthlyCashFlow") ? sql<MonthlyRow[]>`with classified as (
          select local_date, base_amount_minor, base_fee_minor, base_tax_minor, flow_kind,
            case
              when flow_kind = 'transfer' and transfer_group_id is not null then 'internal_transfer'
              when flow_kind = 'transfer' then coalesce(transfer_disposition, 'unreviewed')
              else flow_kind
            end effective_flow
          from (${effectiveTransactions(sql, own)}) effective
          where base_currency = 'EUR' and local_date < date_trunc('month', current_date)
        ), contributors as (
          select * from classified where
            (effective_flow in ('spend', 'refund', 'income', 'investment_income') and base_amount_minor <> 0)
            or base_fee_minor <> 0 or base_tax_minor <> 0
        ), bounds as (
          select date_trunc('month', min(local_date))::date first_month, date_trunc('month', max(local_date))::date last_month
          from contributors
        ), calendar as (
          select generate_series(first_month, last_month, interval '1 month')::date as month_start from bounds where first_month <= last_month
        ), monthly_contributors as (
          select date_trunc('month', local_date)::date month_start,
            sum(case when effective_flow = 'spend' and flow_kind = 'transfer' then -base_amount_minor when effective_flow = 'spend' then abs(base_amount_minor) else 0 end) spend_minor,
            sum(base_amount_minor) filter (where effective_flow = 'refund') refunds_minor,
            sum(base_amount_minor) filter (where effective_flow in ('income', 'investment_income')) income_minor,
            sum(base_fee_minor) fees_minor, sum(base_tax_minor) taxes_minor
          from contributors group by date_trunc('month', local_date)
        ), coverage as (
          select distinct date_trunc('month', local_date)::date month_start from contributors
        ) select to_char(calendar.month_start, 'YYYY-MM') as month, coverage.month_start is not null observed,
          coalesce(monthly_contributors.spend_minor, 0)::text spend_minor,
          coalesce(monthly_contributors.refunds_minor, 0)::text refunds_minor,
          coalesce(monthly_contributors.income_minor, 0)::text income_minor,
          coalesce(monthly_contributors.fees_minor, 0)::text fees_minor, coalesce(monthly_contributors.taxes_minor, 0)::text taxes_minor
          from calendar left join monthly_contributors using (month_start) left join coverage using (month_start) order by calendar.month_start` : emptyRows<MonthlyRow>(),
        needs("categoryTotals") ? sql<CategoryRow[]>`select category, coalesce(sum(category_spend_minor), 0)::text amount_minor,
          count(*)::text count from (${ledgerContributions(sql, own)}) contributions
          where base_currency = 'EUR' and effective_flow in ('spend', 'refund') group by category
          order by sum(category_spend_minor) desc` : emptyRows<CategoryRow>(),
        needs("categoryMonths") ? sql<CategoryMonthRow[]>`select to_char(date_trunc('month', local_date), 'YYYY-MM') as month, category,
          sum(category_spend_minor)::text amount_minor, count(*)::text count
          from (${ledgerContributions(sql, own)}) contributions
          where base_currency = 'EUR' and local_date < date_trunc('month', current_date) and effective_flow in ('spend', 'refund')
          group by date_trunc('month', local_date), category order by date_trunc('month', local_date), category` : emptyRows<CategoryMonthRow>(),
        needs("merchantMonths") ? sql<MerchantMonthRow[]>`select to_char(date_trunc('month', local_date), 'YYYY-MM') as month, category, source_type,
          coalesce(nullif(trim(description), ''), 'Unknown merchant') description,
          sum(category_spend_minor)::text amount_minor, count(*)::text count
          from (${ledgerContributions(sql, own)}) contributions
          where base_currency = 'EUR' and local_date < date_trunc('month', current_date) and effective_flow in ('spend', 'refund')
          group by date_trunc('month', local_date), category, source_type, coalesce(nullif(trim(description), ''), 'Unknown merchant')
          order by date_trunc('month', local_date), category, sum(category_spend_minor) desc` : emptyRows<MerchantMonthRow>(),
        needs("categoryActivity") ? sql<ActivityRow[]>`select id, occurred_at, account_name, description, amount_minor, fee_minor, tax_minor, currency, status, source_type, flow_kind, category, category_origin, transfer_group_id, transfer_disposition from (
          select t.id, t.occurred_at, a.display_name account_name, t.description, t.amount_minor, t.fee_minor, t.tax_minor, t.currency, t.status, t.source_type, t.flow_kind, t.category, t.category_origin, t.transfer_group_id, t.transfer_disposition,
            row_number() over (partition by t.category order by t.occurred_at desc, t.source_row desc) category_rank
          from (${effectiveTransactions(sql, own)}) t join ${own.accounts} a on a.id = t.account_id
          where t.base_currency = 'EUR'
            and t.local_date < date_trunc('month', current_date) and (
            t.flow_kind in ('spend', 'refund') or (t.flow_kind = 'transfer' and t.transfer_group_id is null and t.transfer_disposition in ('spend', 'refund'))
          )
        ) ranked where category_rank <= 12 order by occurred_at desc` : emptyRows<ActivityRow>(),
        needs("investmentPositions") ? sql<InvestmentRow[]>`select upper(trim(e.symbol)) symbol,
          (array_agg(e.name order by t.occurred_at desc, t.id desc) filter (where e.name is not null and trim(e.name) <> ''))[1] name,
          (array_agg(e.asset_class order by t.occurred_at desc, t.id desc) filter (where e.asset_class is not null and trim(e.asset_class) <> ''))[1] asset_class,
          coalesce(sum(case when e.event_kind in ('buy', 'split') then e.quantity when e.event_kind = 'sell' then -e.quantity else 0 end), 0)::text quantity,
          coalesce(sum(abs(t.base_amount_minor)) filter (where e.event_kind = 'buy'), 0)::text bought_minor,
          coalesce(sum(abs(t.base_amount_minor)) filter (where e.event_kind = 'sell'), 0)::text sold_minor,
          coalesce(sum(t.base_amount_minor) filter (where e.event_kind = 'dividend'), 0)::text income_minor,
          coalesce(sum(t.base_fee_minor), 0)::text fees_minor, coalesce(sum(t.base_tax_minor), 0)::text taxes_minor,
          count(*)::text event_count, t.base_currency currency
          from ${own.events} e join (${effectiveTransactions(sql, own)}) t on t.id = e.transaction_id
          where t.base_currency = 'EUR' and e.symbol is not null and trim(e.symbol) <> ''
          group by upper(trim(e.symbol)), t.base_currency order by sum(abs(t.base_amount_minor)) desc nulls last` : emptyRows<InvestmentRow>(),
        needs("investmentTotals") ? sql<InvestmentTotalsRow[]>`select count(*)::text event_count,
          coalesce(sum(abs(t.base_amount_minor)) filter (where e.event_kind = 'buy'), 0)::text bought_minor,
          coalesce(sum(abs(t.base_amount_minor)) filter (where e.event_kind = 'sell'), 0)::text sold_minor,
          coalesce(sum(t.base_amount_minor) filter (where e.event_kind = 'dividend'), 0)::text income_minor,
          coalesce(sum(t.base_fee_minor), 0)::text fees_minor, coalesce(sum(t.base_tax_minor), 0)::text taxes_minor
          from ${own.events} e join (${effectiveTransactions(sql, own)}) t on t.id = e.transaction_id
          where t.base_currency = 'EUR'` : emptyRows<InvestmentTotalsRow>(),
        needs("tradeMarkers") ? sql<TradeMarkerRow[]>`select t.local_date::text local_date, e.event_kind, upper(trim(e.symbol)) symbol,
          e.name, e.quantity::text quantity, t.base_amount_minor::text base_amount_minor,
          t.base_fee_minor::text base_fee_minor, t.base_currency currency
          from ${own.events} e join (${effectiveTransactions(sql, own)}) t on t.id = e.transaction_id
          where t.base_currency = 'EUR' and e.event_kind in ('buy', 'sell')
            and e.symbol is not null and trim(e.symbol) <> '' and e.quantity is not null
          order by t.local_date, t.occurred_at, t.source_row, t.source_key` : emptyRows<TradeMarkerRow>(),
        needs("realizedEvents") ? sql<RealizedEventRow[]>`select t.account_id::text account_id, t.occurred_at, t.source_row, t.source_key, e.event_kind, e.symbol, e.quantity::text quantity,
          t.base_amount_minor::text base_amount_minor, t.base_fee_minor::text base_fee_minor
          from ${own.events} e join (${effectiveTransactions(sql, own)}) t on t.id = e.transaction_id
          where t.base_currency = 'EUR'
          order by t.occurred_at, t.source_row, t.source_key` : emptyRows<RealizedEventRow>(),
        needs("balanceSnapshots") ? balanceSnapshotRows(sql, own) : emptyRows<SnapshotRow>(),
        needs("transferRuleOptions") ? sql<TransferRuleOptionRow[]>`select a.provider, t.source_type, count(*)::text count,
            count(*) filter (where t.transfer_group_id is null and t.transfer_disposition is null)::text unresolved_count
          from (${effectiveTransactions(sql, own)}) t join ${own.accounts} a on a.id = t.account_id
          where t.flow_kind = 'transfer' group by a.provider, t.source_type order by a.provider, t.source_type` : emptyRows<TransferRuleOptionRow>(),
        needs("reviewCounts") ? reviewCountRows(sql, own) : emptyRows<ReviewCountRow>(),
        needs("reviewQueue") ? readReviewQueue(sql, own) : { items: [], commonCategories: [] },
        needs("duplicatePairs") ? readDuplicatePairs(sql, own) : [],
        needs("reviewCounts") ? countOpenDuplicates(sql, own) : Promise.resolve(0)
      ]);
      const spending = spendingAnalytics(monthly, categories, categoryMonths, merchantMonths, categoryActivity);
      return {
        imports: imports.map(summary), currentMonthTransactionAccounts: currentMonthTransactions.filter((row) => row.month === new Date().toISOString().slice(0, 7)).map((row) => row.account_id), recentTransactionMonths: currentMonthTransactions.map((row) => ({ accountId: row.account_id, month: row.month })), categoryRules: categoryRules.map(categoryRule), transferRules: transferRuleSet.rules, transferPairRules: transferRuleSet.pairRules,
        transferRuleOptions: transferRuleOptions.map((row) => ({ provider: row.provider, sourceType: row.source_type, count: integer(row.count), unresolvedCount: integer(row.unresolved_count) })), activity: activity.map(activityItem), transactionCount: Number(count[0]?.count ?? 0), revertedCount: Number(count[0]?.reverted_count ?? 0),
        transferReview: transferReview(transfers[0]), transferReviewGroups: transferReviewGroups(transferReviewItems),
        spending, investments: investmentAnalytics(events, investmentTotals[0], tradeMarkers, realizedEvents), planning: planningAnalytics(spending.months, transferReview(transfers[0])), ...balanceSnapshot(snapshotRows),
        reviewCounts: reviewCountsFrom(reviewCounts, openDuplicates), reviewQueue, duplicatePairs
      };
    }),

    async readReviewCounts() {
      const [rows, duplicates] = await Promise.all([reviewCountRows(pool, own), countOpenDuplicates(pool, own)]);
      return reviewCountsFrom(rows, duplicates);
    },
    readActivityPage: (input) => pool.begin(SNAPSHOT_READ, async (sql) => {
      const pattern = `%${input.query.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
      const accountName = sql`case when a.provider = 'portfolio_export' then case a.role when 'investment' then 'Trade Republic Investments' else 'Trade Republic Cash' end else a.display_name end`;
      const order = input.sort === "description" ? sql`t.description`
        : input.sort === "account" ? accountName
        : input.sort === "flow" ? sql`t.flow_kind`
        : input.sort === "category" ? sql`t.category`
        : input.sort === "costs" ? sql`(t.fee_minor + t.tax_minor)`
        : input.sort === "amount" ? sql`t.amount_minor`
        : sql`t.occurred_at`;
      const direction = input.direction === "asc" ? sql`asc` : sql`desc`;
      // Review work: transfers without a treatment, and spending without a category.
      const needsReview = sql`(t.status = 'completed' and ((t.flow_kind = 'transfer' and t.transfer_group_id is null and t.transfer_disposition is null)
        or (t.category = 'uncategorized' and (t.flow_kind = 'spend' or (t.flow_kind = 'transfer' and t.transfer_group_id is null and t.transfer_disposition = 'spend')))))`;
      const matching = sql`from (${effectiveTransactions(sql, own)}) t join ${own.accounts} a on a.id = t.account_id
        where (${input.query} = '' or t.description ilike ${pattern} escape '\\' or ${accountName} ilike ${pattern} escape '\\' or t.source_type ilike ${pattern} escape '\\')
          and (${input.flow ?? null}::text is null or t.flow_kind = ${input.flow ?? null})
          and (${input.accountId ?? null}::uuid is null or t.account_id = ${input.accountId ?? null}::uuid)
          and (${input.category ?? null}::text is null or t.category = ${input.category ?? null})
          and (${input.fromMonth ? `${input.fromMonth}-01` : null}::date is null or t.local_date >= ${input.fromMonth ? `${input.fromMonth}-01` : null}::date)
          and (${input.toMonth ? `${input.toMonth}-01` : null}::date is null or t.local_date < (${input.toMonth ? `${input.toMonth}-01` : null}::date + interval '1 month'))
          and (${input.reviewOnly ?? false} = false or ${needsReview})`;
      const [rows, count] = await Promise.all([
        sql<ActivityRow[]>`select t.id, t.occurred_at, t.account_id::text account_id, ${accountName} account_name, t.description, t.amount_minor, t.fee_minor, t.tax_minor, t.currency, t.status, t.source_type, t.flow_kind, t.category, t.category_origin, t.transfer_group_id, t.transfer_disposition
          ${matching}
          order by ${order} ${direction}, t.occurred_at desc, t.source_row desc, t.id desc limit ${input.limit} offset ${input.offset}`,
        sql<{ count: string }[]>`select count(*)::text count ${matching}`
      ]);
      const total = Number(count[0]?.count ?? 0);
      return { items: rows.map(activityItem), total, hasMore: input.offset + rows.length < total };
    }),

    setTransactionCategory(input) {
      if (!MONEY_CATEGORIES.includes(input.category)) throw new Error("Unsupported money category.");
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const [row] = await tx<{ description: string; account_id: string; flow_kind: MoneyLedgerTransaction["flowKind"]; transfer_group_id: string | null; transfer_disposition: MoneyTransferDisposition | null }[]>`update tools.money_transactions
          set category = ${input.category}, category_origin = 'manual', category_rule_id = null
          where owner_subject = ${own.subject} and id = ${input.transactionId} and duplicate_of is null returning description, account_id::text account_id, flow_kind, transfer_group_id::text transfer_group_id, transfer_disposition`;
        if (!row) throw new Error("Money transaction not found.");
        if (input.createRule && !isRuleCategorized({ flowKind: row.flow_kind, transferGroupId: row.transfer_group_id, transferDisposition: row.transfer_disposition })) throw new Error('Category rules can only be created for spending and refund rows.');
        const matchValue = normalizeCategoryRuleText(row.description);
        if (!input.createRule || !matchValue) return { affectedCount: 1 };
        await saveCategoryRuleRow(tx, own, { accountId: row.account_id, matchField: "description", matchOperator: "equals", matchValue, category: input.category }, input.actor);
        return { affectedCount: 1 + await applyCategoryRules(tx, own) };
      });
    },

    previewCategoryRule: (input) => pool.begin(SNAPSHOT_READ, async (sql) => {
      const [rules, targets] = await Promise.all([readCategoryRules(sql, own), readCategoryRuleTargets(sql, own)]);
      return categoryRulePreview(rules, targets, input);
    }),

    saveCategoryRule(input) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const rules = await readCategoryRules(tx, own);
        if (input.ruleId && !rules.some((rule) => rule.id === input.ruleId)) throw new MoneyImportValidationError('rule_not_found', 'The rule no longer exists. Reload the rules.');
        const preview = categoryRulePreview(rules, await readCategoryRuleTargets(tx, own), input);
        if (preview.matchCount !== input.expectedMatchCount || preview.previewToken !== input.previewToken) throw new MoneyImportValidationError('rule_preview_stale', 'The matching transactions changed. Preview the rule again.');
        const ruleId = await saveCategoryRuleRow(tx, own, input, input.actor, input.ruleId);
        return { ruleId, affectedCount: await applyCategoryRules(tx, own) };
      });
    },

    deleteCategoryRule(ruleId) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const [rule] = await tx<{ id: string }[]>`delete from tools.money_category_rules where owner_subject = ${own.subject} and id = ${ruleId} returning id`;
        if (!rule) return undefined;
        return { affectedCount: await applyCategoryRules(tx, own) };
      });
    },

    async previewTransferRule(input) {
      const rows = await unresolvedTransferRuleMatches(pool, own, input);
      return {
        matchCount: rows.length,
        previewToken: transferRulePreviewToken(rows),
        examples: rows.slice(0, 20).map((row) => ({ id: row.id, date: row.local_date, accountName: row.account_name, description: row.description, amountMinor: integer(row.amount_minor), currency: row.currency }))
      };
    },

    createTransferRule(input) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const matches = await unresolvedTransferRuleMatches(tx, own, input);
        if (matches.length !== input.expectedMatchCount || transferRulePreviewToken(matches) !== input.previewToken) throw new MoneyImportValidationError("rule_preview_stale", "The unresolved transfers changed. Preview the rule again.");
        const [priority] = await tx<{ next_priority: number }[]>`select coalesce(max(priority), 90) + 10 next_priority from ${own.transferRules} owned_transferRules`;
        await tx`insert into tools.money_transfer_rules (id, owner_subject, priority, provider, source_type, description_match, match_value, amount_sign, disposition, note, active, created_at, updated_at, created_by)
          values (${randomUUID()}, ${own.subject}, ${priority!.next_priority}, ${input.provider ?? null}, ${input.sourceType ?? null}, ${input.descriptionMatch},
            ${input.matchValue ?? null}, ${input.amountSign}, ${input.disposition}, ${input.note ?? null}, true, now(), now(), ${input.actor})`;
        const before = await unresolvedTransferCount(tx, own);
        await linkUnambiguousTransfers(tx, own);
        const affectedCount = before - await unresolvedTransferCount(tx, own);
        await applyCategoryRules(tx, own);
        return { affectedCount };
      });
    },

    deleteTransferRule(ruleId) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const deleted = await tx`delete from tools.money_transfer_rules where owner_subject = ${own.subject} and id = ${ruleId} returning id`;
        return deleted.length === 1;
      });
    },

    async setTransferDisposition(input) {
      await pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        await recordManualTransferDisposition(tx, own, input);
        await applyCategoryRules(tx, own);
      });
    },

    setTransferDispositions(input) {
      return pool.begin(async (tx) => {
        await lockCategoryRules(tx);
        const updated = await tx<{ id: string }[]>`update tools.money_transactions set transfer_disposition = ${input.disposition}, transfer_origin = 'manual'
          where owner_subject = ${own.subject} and id in ${tx(input.transactionIds)} and duplicate_of is null and status = 'completed' and flow_kind = 'transfer'
            and transfer_group_id is null and transfer_disposition is null returning id`;
        await applyCategoryRules(tx, own);
        return { affectedCount: updated.length };
      });
    },

    decideDuplicates: ({ pairIds, decision }) => pool.begin(async (tx) => {
      await lockCategoryRules(tx);
      await lockMoneyBalances(tx, own);
      const decided = await recordDuplicateDecisions(tx, own, pairIds, decision);
      const days = await applyDuplicateDecisions(tx, own, decided.flatMap((pair) => [pair.copyId, pair.originalId]));
      await storeCashBalances(tx, own, await readCashClosings(tx, own, days));
      await linkUnambiguousTransfers(tx, own);
      await applyCategoryRules(tx, own);
      await restoreChangedDeprecatedAccounts(tx, own);
      return { affectedCount: decided.length, skippedCount: pairIds.length - decided.length };
    }),

    setAccountDeprecated(input) {
      return pool.begin(async (tx) => {
        await lockMoneyBalances(tx, own);
        const [account] = await tx<{ id: string }[]>`select id::text id from ${own.accounts} owned_accounts where id = ${input.accountId}::uuid and role = 'cash'`;
        if (!account) throw new MoneyImportValidationError("account_not_found", "The selected cash account was not found.");
        if (input.deprecated && latestCashBalances(await balanceSnapshotRows(tx, own)).get(account.id) !== 0) {
          throw new MoneyImportValidationError("account_balance_not_zero", "Only a cash account with a known zero balance can be deprecated.");
        }
        await tx`update tools.money_accounts set deprecated = ${input.deprecated}, updated_at = now()
          where owner_subject = ${own.subject} and id = ${account.id}::uuid`;
      });
    },

    addManualBalance(input) {
      return pool.begin(async (tx) => {
        await lockMoneyBalances(tx, own);
        const account = "accountId" in input
          ? (await tx<{ id: string }[]>`select id from ${own.accounts} owned_accounts where id = ${input.accountId} and role = 'cash' and currency = ${input.currency}`)[0]
          : await createManualAccount(tx, own, input.accountName, input.currency);
        if (!account) throw new Error("Cash account not found.");
        await tx`insert into tools.money_balance_snapshots (owner_subject, account_id, snapshot_date, observed_at, value_minor, currency, origin, import_id)
          values (${own.subject}, ${account.id}, ${input.date}, ${`${input.date}T12:00:00.000Z`}, ${input.valueMinor}, ${input.currency}, 'manual', null)
          on conflict (account_id, snapshot_date, origin) do update set observed_at = excluded.observed_at, value_minor = excluded.value_minor, currency = excluded.currency`;
        await restoreChangedDeprecatedAccounts(tx, own);
      });
    },

    async readCheckInDays() {
      const rows = await pool<{ day: string }[]>`select distinct (committed_at at time zone 'Europe/Berlin')::date::text as day
        from ${own.imports} owned_imports order by day`;
      return rows.map((row) => row.day);
    },

    readCashSince: (baseline) => pool.begin(SNAPSHOT_READ, async (sql) => {
      const snapshots = (await balanceSnapshotRows(sql, own)).flatMap((row): MoneyCashSnapshotPoint[] =>
        row.role === "cash" && row.currency === "EUR" && row.snapshot_date !== null && row.value_minor !== null
          ? [{ accountId: row.account_id, date: row.snapshot_date, valueMinor: integer(row.value_minor) }]
          : []);
      // Each account's flows start after its last snapshot on or before the baseline, or at its first transaction.
      const starts = new Map<string, string | undefined>();
      for (const point of snapshots) {
        const start = starts.get(point.accountId);
        if (point.date <= baseline && (start === undefined || point.date > start)) starts.set(point.accountId, point.date);
        else if (!starts.has(point.accountId)) starts.set(point.accountId, undefined);
      }
      let from = baseline;
      for (const start of starts.values()) if (start === undefined || start < from) from = start ?? "0001-01-01";
      const [rows, items] = await Promise.all([
        sql<CashFlowRow[]>`with classified as (${classifiedCashTransactions(sql, own, from)})
          select cash_id account_id, local_date::text local_date,
            sum(case when effective_flow in ('income', 'investment_income') then base_amount_minor else 0 end)::text income_minor,
            sum(case when effective_flow in ('spend', 'refund', 'fee', 'tax') then base_amount_minor else 0 end - base_fee_minor - base_tax_minor)::text spending_minor,
            sum(case when flow_kind = 'trade' then base_amount_minor else 0 end)::text trades_minor,
            sum(case when flow_kind <> 'trade' and effective_flow not in ('income', 'investment_income', 'refund', 'spend', 'fee', 'tax') then base_amount_minor else 0 end)::text transfers_minor
          from classified group by cash_id, local_date order by local_date`,
        sql<CashItemRow[]>`with classified as (${classifiedCashTransactions(sql, own, from)})
          select cash_id account_id, local_date::text local_date,
            case when effective_flow in ('income', 'investment_income') then 'income' else 'spending' end kind,
            description, source_type,
            sum(case when effective_flow in ('income', 'investment_income') then base_amount_minor else base_amount_minor - base_fee_minor - base_tax_minor end)::text amount_minor
          from classified where effective_flow in ('income', 'investment_income', 'refund', 'spend', 'fee', 'tax')
          group by cash_id, local_date, 3, description, source_type`
      ]);
      return {
        snapshots,
        flows: rows.map((row) => ({
          accountId: row.account_id,
          date: row.local_date,
          incomeMinor: integer(row.income_minor),
          spendingMinor: integer(row.spending_minor),
          transfersMinor: integer(row.transfers_minor),
          tradesMinor: integer(row.trades_minor)
        })),
        items: items.map((row) => ({
          accountId: row.account_id,
          date: row.local_date,
          kind: row.kind,
          label: moneyMerchantName(row.description, row.source_type),
          amountMinor: integer(row.amount_minor)
        }))
      };
    }),

    async readSpendingSince(from) {
      const rows = await pool<SpendingRow[]>`select local_date::text local_date, category, description, source_type,
          sum(category_spend_minor)::text amount_minor
        from (${ledgerContributions(pool, own)}) contributions
        where base_currency = 'EUR' and local_date > ${from} and effective_flow in ('spend', 'refund')
        group by local_date, category, description, source_type`;
      return rows.map((row) => ({
        date: row.local_date,
        category: row.category,
        merchant: moneyMerchantName(row.description, row.source_type),
        amountMinor: integer(row.amount_minor)
      }));
    }
  };
}

type ImportRow = { id: string; digest: string; format: MoneyImportFormat; filename: string; bytes: string; source_row_count: number; inserted_row_count: number; duplicate_row_count: number; committed_at: Date; created_by: string };
type ActivityRow = { id: string; occurred_at: Date; account_id?: string; account_name: string; description: string; amount_minor: string; fee_minor: string; tax_minor: string; currency: string; status: MoneyLedgerTransaction["status"]; source_type: string; flow_kind: MoneyLedgerTransaction["flowKind"]; category: MoneyCategory; category_origin: "source" | "rule" | "manual"; transfer_group_id: string | null; transfer_disposition: MoneyTransferDisposition | null };
type MonthlyRow = { month: string; observed: boolean; spend_minor: string; refunds_minor: string; income_minor: string; fees_minor: string; taxes_minor: string };
type CategoryRow = { category: MoneyCategory; amount_minor: string; count: string };
type CategoryMonthRow = CategoryRow & { month: string };
type MerchantMonthRow = CategoryMonthRow & { description: string; source_type: string };
type InvestmentRow = { symbol: string | null; name: string | null; asset_class: string | null; quantity: string; bought_minor: string; sold_minor: string; income_minor: string; fees_minor: string; taxes_minor: string; event_count: string; currency: string };
type InvestmentTotalsRow = { event_count: string; bought_minor: string; sold_minor: string; income_minor: string; fees_minor: string; taxes_minor: string };
type CategoryRuleRow = { id: string; account_id: string | null; account_name: string | null; match_field: MoneyCategoryRuleField; match_operator: MoneyCategoryRuleOperator; match_value: string; category: MoneyCategory; updated_at: Date; row_count: string };
type ActiveCategoryRuleRow = Pick<CategoryRuleRow, "id" | "account_id" | "match_field" | "match_operator" | "match_value" | "category">;
type CategoryRuleTargetRow = { id: string; account_id: string; account_name: string; local_date: string; flow_kind: MoneyLedgerTransaction["flowKind"]; transfer_group_id: string | null; transfer_disposition: MoneyTransferDisposition | null; description: string; mcc: string | null; source_type: string; amount_minor: string; currency: string; category: MoneyCategory; category_origin: "source" | "rule" | "manual"; category_rule_id: string | null; visible: boolean };
type RealizedEventRow = { account_id: string; occurred_at: Date; source_row: number; source_key: string; event_kind: MoneyInvestmentEventInput["eventKind"]; symbol: string | null; quantity: string | null; base_amount_minor: string; base_fee_minor: string };
type TradeMarkerRow = { local_date: string; event_kind: "buy" | "sell"; symbol: string; name: string | null; quantity: string; base_amount_minor: string; base_fee_minor: string; currency: string };
type CashItemRow = { account_id: string; local_date: string; kind: "income" | "spending"; description: string; source_type: string; amount_minor: string };
type SpendingRow = { local_date: string; category: MoneyCategory; description: string; source_type: string; amount_minor: string };
type CashFlowRow = { account_id: string; local_date: string; income_minor: string; spending_minor: string; transfers_minor: string; trades_minor: string };
type SnapshotRow = { account_id: string; snapshot_date: string | null; value_minor: string | null; currency: string; display_name: string; role: "cash" | "investment"; provider: string; deprecated: boolean };
type TransferRow = { id: string; account_id: string; provider: string; source_type: string; occurred_at: Date; local_date: string; description: string; amount_minor: string; currency: string };
type TransferInferenceRow = { id: string; provider: string; source_type: string; description: string; amount_minor: string };
type TransferRuleOptionRow = { provider: string; source_type: string; count: string; unresolved_count: string };
type TransferRulePreviewRow = TransferInferenceRow & { local_date: string; account_name: string; currency: string };
type TransferRuleRow = { id: string; priority: number; provider: string | null; source_type: string | null; description_match: MoneyTransferRule["descriptionMatch"]; match_value: string | null; amount_sign: MoneyTransferRule["amountSign"]; disposition: MoneyTransferDisposition; note: string | null };
type TransferPairRuleRow = { id: string; debit_provider: string; debit_source_type: string; debit_match_value: string; credit_provider: string; credit_source_type: string; note: string | null };
type ReviewCountRow = { uncategorized: string; transfers: string; spending_rows: string; other_rows: string };
type ReviewQueueRow = ActivityRow & { similar_count: string; group_total_minor: string; group_first_at: Date; suggestions: MoneyCategory[] };
type TransferReviewRow = { linked_pairs: string; unlinked_count: string; unresolved_positive_count: string; unresolved_negative_count: string };

function receipt(row: ImportRow, replay: boolean): MoneyImportReceipt { return { id: row.id, digest: row.digest, format: row.format, filename: row.filename, rowCount: row.source_row_count, insertedCount: row.inserted_row_count, duplicateCount: row.duplicate_row_count, committedAt: row.committed_at.toISOString(), replay }; }
function summary(row: ImportRow): MoneyImportSummary { const { replay: _, ...item } = receipt(row, false); return { ...item, bytes: Number(row.bytes), actor: row.created_by }; }
function categoryRule(row: CategoryRuleRow): MoneyCategoryRule { return { ...categoryRuleDefinition(row), ...(row.account_name ? { accountName: row.account_name } : {}), rowCount: integer(row.row_count), updatedAt: row.updated_at.toISOString() }; }
function categoryRuleDefinition(row: ActiveCategoryRuleRow): MoneyCategoryRuleDefinition & Readonly<{ id: string }> { return { id: row.id, ...(row.account_id ? { accountId: row.account_id } : {}), matchField: row.match_field, matchOperator: row.match_operator, matchValue: row.match_value, category: row.category }; }
function activityItem(row: ActivityRow): MoneyActivityItem {
  const description = moneyDisplayDescription(row.description);
  const category = activityCategory(row);
  return { id: row.id, occurredAt: row.occurred_at.toISOString(), ...(row.account_id ? { accountId: row.account_id } : {}), accountName: row.account_name, description, ...(description === row.description ? {} : { rawDescription: row.description }), amountMinor: integer(row.amount_minor), feeMinor: integer(row.fee_minor), taxMinor: integer(row.tax_minor), currency: row.currency, status: row.status, sourceType: row.source_type, flowKind: row.flow_kind, category, categoryOrigin: category === row.category ? row.category_origin : "source", needsTransferReview: row.status === "completed" && row.flow_kind === "transfer" && !row.transfer_group_id && !row.transfer_disposition, ...(row.transfer_group_id ? { transferGroupId: row.transfer_group_id } : {}), ...(row.transfer_disposition ? { transferDisposition: row.transfer_disposition } : {}) };
}
function activityCategory(row: ActivityRow): MoneyCategory {
  if (row.flow_kind === "transfer" && (!row.transfer_disposition || row.transfer_disposition === "internal_transfer" || row.transfer_disposition === "excluded")) return "transfer";
  if (row.flow_kind === "balance_adjustment") return "adjustment";
  if (row.category !== "uncategorized") return row.category;
  if (row.flow_kind === "tax") return "taxes";
  if (row.flow_kind === "fee") return "fees";
  if (row.flow_kind === "income" || row.flow_kind === "investment_income") return "income";
  return row.category;
}

/** Uncategorized spending grouped by merchant description, with category suggestions from other rows with the same description. */
async function readReviewQueue(sql: TransactionSql, own: MoneyOwner): Promise<MoneyReviewQueue> {
  const [rows, common] = await Promise.all([
    // One entry per merchant description and account, newest row first, so one choice can settle the whole group.
    // The largest groups come first because they clear the most rows.
    sql<ReviewQueueRow[]>`with effective as materialized (${effectiveTransactions(sql, own)}), candidates as (
        select t.id, t.occurred_at, t.source_row, t.account_id::text account_id, a.display_name account_name, t.description, t.amount_minor, t.fee_minor, t.tax_minor,
          t.currency, t.status, t.source_type, t.flow_kind, t.category, t.category_origin, t.transfer_group_id, t.transfer_disposition, t.account_id account_uuid,
          count(*) over merchant group_count, sum(t.amount_minor) over merchant group_total_minor, min(t.occurred_at) over merchant group_first_at
        from effective t join ${own.accounts} a on a.id = t.account_id
        where t.category = 'uncategorized' and t.base_currency = 'EUR'
          and (t.flow_kind in ('spend', 'refund') or (t.flow_kind = 'transfer' and t.transfer_group_id is null and t.transfer_disposition in ('spend', 'refund')))
        window merchant as (partition by t.account_id, lower(t.description))
      ), queue as (
        select distinct on (account_uuid, lower(description)) * from candidates
        order by account_uuid, lower(description), occurred_at desc, source_row desc
      ), ranked as (
        select * from queue order by group_count desc, abs(group_total_minor) desc, occurred_at desc limit 40
      ) select ranked.*, (ranked.group_count - 1)::text similar_count,
        coalesce((select array_agg(used.category order by used.uses desc, used.category) from (
          select other.category, count(*) uses from effective other
          where lower(other.description) = lower(ranked.description)
            and (other.flow_kind in ('spend', 'refund') or (other.flow_kind = 'transfer' and other.transfer_group_id is null and other.transfer_disposition in ('spend', 'refund')))
            and other.category not in ('uncategorized', 'transfer', 'income', 'adjustment')
          group by other.category order by count(*) desc, other.category limit 3
        ) used), '{}') suggestions
      from ranked order by ranked.group_count desc, abs(ranked.group_total_minor) desc, ranked.occurred_at desc`,
    sql<{ category: MoneyCategory }[]>`select category from (${effectiveTransactions(sql, own)}) t
      where t.flow_kind = 'spend' and t.category not in ('uncategorized', 'transfer', 'income', 'adjustment') and t.local_date >= current_date - interval '1 year'
      group by category order by count(*) desc, category limit 6`
  ]);
  return {
    items: rows.map((row) => ({ ...activityItem(row), similarCount: integer(row.similar_count), groupTotalMinor: integer(row.group_total_minor), firstOccurredAt: row.group_first_at.toISOString(), suggestions: row.suggestions })),
    commonCategories: common.map((row) => row.category)
  };
}

function spendingAnalytics(monthly: MonthlyRow[], categories: CategoryRow[], categoryMonths: CategoryMonthRow[], merchantMonths: MerchantMonthRow[], categoryActivity: ActivityRow[]): MoneySpendingAnalytics {
  const months = monthly.map((row) => {
    const refundsMinor = integer(row.refunds_minor);
    const spendMinor = integer(row.spend_minor) - refundsMinor;
    const incomeMinor = integer(row.income_minor);
    const feesMinor = integer(row.fees_minor);
    const taxesMinor = integer(row.taxes_minor);
    return { month: row.month, observed: row.observed, spendMinor, refundsMinor, incomeMinor, feesMinor, taxesMinor, netCashFlowMinor: incomeMinor - spendMinor - feesMinor - taxesMinor };
  });
  return {
    months,
    categories: categories.map(categoryTotal),
    categoryMonths: categoryMonths.map((row) => ({ month: row.month, ...categoryTotal(row) })),
    merchantMonths: aggregateMerchantMonths(merchantMonths),
    categoryActivity: categoryActivity.map(activityItem),
    uncategorizedCount: integer(categories.find((row) => row.category === "uncategorized")?.count ?? "0")
  };
}

function aggregateMerchantMonths(rows: MerchantMonthRow[]): MoneySpendingAnalytics["merchantMonths"] {
  const totals = new Map<string, { month: string; category: MoneyCategory; description: string; amountMinor: number; count: number }>();
  for (const row of rows) {
    const description = moneyMerchantName(row.description, row.source_type);
    const key = `${row.month}\0${row.category}\0${description.toLocaleLowerCase("en-GB")}`;
    const total = totals.get(key) ?? { month: row.month, category: row.category, description, amountMinor: 0, count: 0 };
    total.amountMinor += integer(row.amount_minor);
    total.count += integer(row.count);
    totals.set(key, total);
  }
  return [...totals.values()];
}

function categoryTotal(row: CategoryRow) { return { category: row.category, amountMinor: integer(row.amount_minor), count: integer(row.count) }; }

function investmentAnalytics(rows: InvestmentRow[], totals: InvestmentTotalsRow | undefined, tradeMarkers: TradeMarkerRow[], realizedEvents: RealizedEventRow[]): MoneyInvestmentAnalytics {
  const items = rows.map((row) => { const symbol = row.symbol ?? "—"; const name = moneyMarketInstrumentName(symbol, row.name); return ({ symbol, ...(name ? { name } : {}), ...(row.asset_class ? { assetClass: row.asset_class } : {}),
    quantity: normalizeDatabaseDecimal(row.quantity), boughtMinor: integer(row.bought_minor), soldMinor: integer(row.sold_minor),
    incomeMinor: integer(row.income_minor), feesMinor: integer(row.fees_minor), taxesMinor: integer(row.taxes_minor), currency: row.currency }); });
  const trades = tradeMarkers.map((event) => { const name = moneyMarketInstrumentName(event.symbol, event.name); return ({ date: event.local_date, eventKind: event.event_kind, symbol: event.symbol, ...(name ? { name } : {}), quantity: normalizeDatabaseDecimal(event.quantity), amountMinor: Math.abs(integer(event.base_amount_minor)), feeMinor: integer(event.base_fee_minor), currency: event.currency }); });
  return { positions: items, trades, totals: { eventCount: integer(totals?.event_count ?? "0"), boughtMinor: integer(totals?.bought_minor ?? "0"), soldMinor: integer(totals?.sold_minor ?? "0"), incomeMinor: integer(totals?.income_minor ?? "0"), feesMinor: integer(totals?.fees_minor ?? "0"), taxesMinor: integer(totals?.taxes_minor ?? "0") },
    realized: fifoRealizedGains(realizedEvents.map((event) => ({ accountKey: event.account_id, occurredAt: event.occurred_at.toISOString(), sourceOrder: `${String(event.source_row).padStart(10, "0")}\0${event.source_key}`, eventKind: event.event_kind, ...(event.symbol ? { symbol: event.symbol.trim().toLocaleUpperCase("en-GB") } : {}), ...(event.quantity ? { quantity: event.quantity } : {}), baseAmountMinor: integer(event.base_amount_minor), baseFeeMinor: integer(event.base_fee_minor) }))) };
}

function planningAnalytics(months: MoneySpendingAnalytics["months"], review: MoneyLedgerSnapshot["transferReview"]): MoneyPlanningAnalytics {
  const calendar = months.slice(-12);
  let firstConsecutive = calendar.length;
  while (firstConsecutive > 0 && calendar[firstConsecutive - 1]!.observed) firstConsecutive -= 1;
  const recent = calendar.slice(firstConsecutive).map((item) => item.netCashFlowMinor).sort((a, b) => a - b);
  const middle = Math.floor(recent.length / 2);
  const median = recent.length ? recent.length % 2 ? recent[middle]! : Math.round((recent[middle - 1]! + recent[middle]!) / 2) : 0;
  const unresolvedTransferCount = review.unresolvedPositiveCount + review.unresolvedNegativeCount;
  const ready = recent.length >= 6;
  return { ready, unresolvedTransferCount, medianMonthlyNetMinor: median, observedMonthCount: recent.length,
    projections: ready ? ([6, 12, 60] as const).map((projectionMonths) => ({ months: projectionMonths, changeMinor: median * projectionMonths })) : [] };
}

/** The first day that an account has a balance someone entered or imported. Trade Republic cash is derived from its ledger before that day. */
const firstExplicitDay = (sql: Sql | TransactionSql, own: MoneyOwner, account: string) => sql`(select min(s.snapshot_date) from ${own.snapshots} s where s.account_id = ${sql(account)}.id)`;

/** Cash-account transactions after a day. Trade Republic rows count toward its derived cash account, up to its first entered balance. */
function classifiedCashTransactions(sql: TransactionSql, own: MoneyOwner, from: string) {
  return sql`select case when t.local_date <= coalesce(c.derived_until, 'infinity') then c.cash_id else c.source_id::text end cash_id, t.local_date, t.flow_kind, t.description, t.source_type, t.base_amount_minor, t.base_fee_minor, t.base_tax_minor,
      case
        when t.flow_kind = 'transfer' and t.transfer_group_id is not null then 'internal_transfer'
        when t.flow_kind = 'transfer' then coalesce(t.transfer_disposition, 'unreviewed')
        else t.flow_kind
      end effective_flow
    from (${effectiveTransactions(sql, own)}) t
    join (
      select source.id source_id, coalesce(trade_republic_cash.id, source.id)::text cash_id, ${firstExplicitDay(sql, own, "trade_republic_cash")} derived_until
      from ${own.accounts} source
      left join ${own.accounts} trade_republic_cash
        on source.provider = 'portfolio_export' and trade_republic_cash.provider = 'portfolio_export' and trade_republic_cash.role = 'cash'
        and regexp_replace(trade_republic_cash.external_ref, ':(cash|investment)$', '') = regexp_replace(source.external_ref, ':(cash|investment)$', '')
    ) c on c.source_id = t.account_id
    where t.base_currency = 'EUR' and t.flow_kind <> 'balance_adjustment' and t.local_date > ${from}`;
}

/** Explicit balance snapshots, monthly Trade Republic cash derived from its ledger before the first of them, and unobserved accounts. */
function balanceSnapshotRows(sql: Sql | TransactionSql, own: MoneyOwner) {
  return sql<SnapshotRow[]>`with explicit_snapshots as (
    select distinct on (s.account_id, s.snapshot_date) s.account_id::text account_id, s.snapshot_date::text snapshot_date,
      s.value_minor::text value_minor, s.currency, a.display_name, a.role, a.provider, a.deprecated
    from ${own.snapshots} s join ${own.accounts} a on a.id = s.account_id
    order by s.account_id, s.snapshot_date, case when s.origin = 'manual' then 0 else 1 end, s.observed_at desc
  ), trade_republic_cash_snapshots as (
    select monthly.account_id, monthly.snapshot_date,
      sum(monthly.change_minor) over (partition by monthly.account_id order by monthly.snapshot_date)::text value_minor,
      monthly.currency, monthly.display_name, monthly.role, monthly.provider, monthly.deprecated
    from (
      select cash_account.id::text account_id, max(t.local_date)::text snapshot_date,
        sum(t.amount_minor - t.fee_minor - t.tax_minor) change_minor,
        cash_account.currency, cash_account.display_name, cash_account.role, cash_account.provider, cash_account.deprecated
      from (${effectiveTransactions(sql, own)}) t
      join ${own.accounts} source_account on source_account.id = t.account_id
      join ${own.accounts} cash_account
        on cash_account.provider = 'portfolio_export' and cash_account.role = 'cash'
        and regexp_replace(cash_account.external_ref, ':(cash|investment)$', '') = regexp_replace(source_account.external_ref, ':(cash|investment)$', '')
      where source_account.provider = 'portfolio_export' and t.currency = 'EUR'
        and t.local_date < coalesce(${firstExplicitDay(sql, own, "cash_account")}, 'infinity')
      group by cash_account.id, date_trunc('month', t.local_date), cash_account.currency,
        cash_account.display_name, cash_account.role, cash_account.provider, cash_account.deprecated
    ) monthly
  )
  select * from explicit_snapshots
  union all
  select * from trade_republic_cash_snapshots
  union all
  select a.id::text, null, null, a.currency, a.display_name, a.role, a.provider, a.deprecated
  from ${own.accounts} a
  where a.currency = 'EUR'
    and not (a.provider = 'portfolio_export' and a.role = 'cash')
    and not exists (select 1 from ${own.snapshots} s where s.account_id = a.id)
    and exists (select 1 from ${own.transactions} t where t.account_id = a.id and t.status = 'completed')
  order by snapshot_date nulls last, display_name`;
}

function latestCashBalances(rows: readonly SnapshotRow[]) {
  const balances = new Map<string, number>();
  for (const row of rows) {
    if (row.role === "cash" && row.snapshot_date !== null && row.value_minor !== null) {
      balances.set(row.account_id, integer(row.value_minor));
    }
  }
  return balances;
}

/**
 * Gives each day balance of the statement to the statements that stay. A day that they do not cover keeps its row, and the
 * deletion then removes it. Throws when they cover a day but do not prove its closing balance, so nothing is lost or guessed.
 * Cash statements have their own rule. A closing balance from them also settles a day here.
 */
async function rebuildBalancesWithout(tx: TransactionSql, own: MoneyOwner, importId: string, cash: ReadonlyMap<string, CashClosing>) {
  const read = async (earlierDays: boolean) => (await tx<{
    account_id: string; date: string; observed_at: Date; source_row: number; opening_minor: string; balance_minor: string; currency: string;
    import_id: string; format: MoneyImportFormat; own_row_numbers: boolean;
  }[]>`with affected as (
      select account_id, snapshot_date from ${own.snapshots} s where s.origin = 'import' and s.import_id = ${importId}
    )
    select t.account_id::text account_id, t.local_date::text as date, coalesce(t.completed_at, t.occurred_at) observed_at, t.source_row,
      (t.balance_after_minor - t.amount_minor + t.fee_minor + t.tax_minor)::text opening_minor, t.balance_after_minor::text balance_minor, t.currency,
      i.id::text import_id, i.format, i.duplicate_row_count = 0 own_row_numbers
    from ${own.transactions} t
    join tools.money_import_transactions m on m.transaction_id = t.id
    join ${own.imports} i on i.id = m.import_id and i.id <> ${importId}
    where t.status = 'completed' and t.balance_after_minor is not null and i.format <> ${REVOLUT_CASH_FORMAT}
      and ${earlierDays
        ? tx`t.local_date <= (select max(a.snapshot_date) from affected a where a.account_id = t.account_id)`
        : tx`exists (select 1 from affected a where a.account_id = t.account_id and a.snapshot_date = t.local_date)`}
    order by i.committed_at, i.id, t.local_date, t.source_row, t.id`).map((row): SurvivingBalanceRow => ({
      importId: row.import_id, format: row.format, ownRowNumbers: row.own_row_numbers, accountId: row.account_id, date: row.date,
      observedAt: row.observed_at, sourceRow: row.source_row, openingMinor: integer(row.opening_minor), balanceMinor: integer(row.balance_minor), currency: row.currency
    }));
  const rows = await read(false);
  const affected = new Set(rows.map(dayKey));
  let days = survivingBalances(rows);
  if (days.some((item) => !item.balance)) days = survivingBalances(await read(true)).filter((item) => affected.has(dayKey(item)));
  const undecided = days.find((item) => !item.balance && !cash.get(dayKey(item))?.balance);
  if (undecided) {
    const [account] = await tx<{ display_name: string }[]>`select display_name from ${own.accounts} owned_accounts where id = ${undecided.accountId}`;
    throw new MoneyImportValidationError("balance_undecided", `Nothing was deleted. The other statements do not show which balance of ${account?.display_name ?? "the account"} was the last on ${undecided.date}. `
      + "Delete the other statements that cover this day first, then this one. Then import the others again.");
  }
  const values = days.flatMap(({ accountId, date, balance }) => balance ? [{ owner_subject: own.subject, account_id: accountId, snapshot_date: date,
    observed_at: balance.observedAt, value_minor: balance.valueMinor, currency: balance.currency, origin: "import", import_id: balance.importId }] : []);
  for (const batch of chunks(values, RELATED_INSERT_CHUNK_SIZE)) {
    if (batch.length) await tx`insert into tools.money_balance_snapshots ${tx(batch)} on conflict (account_id, snapshot_date, origin) do update set
      observed_at = excluded.observed_at, value_minor = excluded.value_minor, currency = excluded.currency, import_id = excluded.import_id`;
  }
}

async function restoreChangedDeprecatedAccounts(tx: TransactionSql, own: MoneyOwner) {
  const deprecated = await tx<{ id: string }[]>`select id::text id from ${own.accounts} owned_accounts where deprecated`;
  if (!deprecated.length) return;
  const balances = latestCashBalances(await balanceSnapshotRows(tx, own));
  const restore = deprecated.filter(({ id }) => balances.get(id) !== 0).map(({ id }) => id);
  if (restore.length) await tx`update tools.money_accounts set deprecated = false, updated_at = now()
    where owner_subject = ${own.subject} and id in ${tx(restore)}`;
}

function balanceSnapshot(rows: SnapshotRow[]): MoneyTrackerSnapshot {
  const byDate = new Map<string, Record<string, number>>();
  const labels: Record<string, string> = {};
  const roles: Record<string, "cash" | "investment"> = {};
  const accountLastObserved: Record<string, string> = {};
  const accounts = new Set<string>();
  const deprecatedAccountIds = new Set<string>();
  const labelsByAccount = new Map(rows.map((row) => [row.account_id, accountDisplayName(row)]));
  const labelCounts = new Map<string, number>();
  for (const label of labelsByAccount.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  for (const row of rows) {
    if (row.currency !== "EUR") continue;
    const baseName = labelsByAccount.get(row.account_id)!;
    const name = (labelCounts.get(baseName) ?? 0) > 1 ? `${baseName} · ${row.provider} ${row.account_id.slice(0, 6)}` : baseName;
    accounts.add(row.account_id); labels[row.account_id] = name; roles[row.account_id] = row.role;
    if (row.deprecated) deprecatedAccountIds.add(row.account_id);
    if (row.snapshot_date === null || row.value_minor === null) continue;
    const month = `${row.snapshot_date.slice(0, 7)}-01`;
    accountLastObserved[row.account_id] = month; const values = byDate.get(month) ?? {}; values[row.account_id] = integer(row.value_minor) / 100; byDate.set(month, values);
  }
  const carried: Record<string, number> = {};
  const observedDates = [...byDate.keys()].sort();
  const calendarDates = observedDates.length ? monthRange(observedDates[0]!, observedDates.at(-1)!) : [];
  const months = calendarDates.map((date) => {
    const updates = byDate.get(date) ?? {};
    Object.assign(carried, updates);
    const values = { ...carried };
    return { date, values, observedAccounts: Object.keys(updates), total: Object.values(values).reduce((sum, value) => sum + value, 0) };
  });
  return { accounts: [...accounts].sort((left, right) => labels[left]!.localeCompare(labels[right]!)), accountLabels: labels, accountRoles: roles, accountLastObserved, deprecatedAccountIds: [...deprecatedAccountIds], months, latestDate: months.at(-1)?.date };
}

function accountDisplayName(row: Pick<SnapshotRow, "display_name" | "provider" | "role">) {
  if (row.provider !== "portfolio_export") return row.display_name;
  return `Trade Republic ${row.role === "investment" ? "Investments" : "Cash"}`;
}

function monthRange(first: string, last: string) { const result: string[] = []; const current = new Date(`${first}T00:00:00Z`); const end = new Date(`${last}T00:00:00Z`); while (current <= end) { result.push(current.toISOString().slice(0, 10)); current.setUTCMonth(current.getUTCMonth() + 1); } return result; }

function transferReview(row?: TransferReviewRow): MoneyLedgerSnapshot["transferReview"] {
  return { linkedPairs: Number(row?.linked_pairs ?? 0), unlinkedCount: Number(row?.unlinked_count ?? 0),
    unresolvedPositiveCount: Number(row?.unresolved_positive_count ?? 0), unresolvedNegativeCount: Number(row?.unresolved_negative_count ?? 0) };
}

function transferReviewGroups(rows: ActivityRow[]): MoneyTransferReviewGroup[] {
  const groups = new Map<string, MoneyTransferReviewGroup>();
  for (const row of rows) {
    const amountMinor = integer(row.amount_minor);
    const direction = amountMinor > 0 ? "inflow" : "outflow";
    const description = moneyTransferReviewDescription(row.description, row.source_type);
    const key = `${row.account_id}\0${description.toLocaleLowerCase("en-GB")}\0${row.source_type}\0${direction}\0${row.currency}`;
    const item = activityItem(row);
    const current = groups.get(key);
    groups.set(key, current ? { ...current, count: current.count + 1, totalMinor: current.totalMinor + amountMinor, items: [...current.items, item] } : {
      representativeId: row.id,
      accountName: row.account_name,
      description,
      sourceType: row.source_type,
      direction,
      currency: row.currency,
      count: 1,
      totalMinor: amountMinor,
      items: [item]
    });
  }
  return [...groups.values()].sort((left, right) => right.count - left.count || Math.abs(right.totalMinor) - Math.abs(left.totalMinor) || left.description.localeCompare(right.description));
}

/** Serializes rule changes with the writes that apply rules, so each write sees one complete rule set. Take it before other locks. */
async function lockCategoryRules(tx: postgres.TransactionSql) {
  await tx`lock table tools.money_category_rules in share row exclusive mode`;
}

async function lockMoneyBalances(tx: TransactionSql, own: MoneyOwner) {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`money-balances:${own.subject}`}, 0))`;
}

async function readCategoryRules(sql: Sql | postgres.TransactionSql, own: MoneyOwner) {
  const rows = await sql<ActiveCategoryRuleRow[]>`select id::text id, account_id::text account_id, match_field, match_operator, match_value, category
    from ${own.categoryRules} owned_categoryRules where active order by priority desc, id`;
  return rows.map(categoryRuleDefinition);
}

/** Every row: rules decide the rule-categorized rows, and the others take the category their flow implies. */
function readCategoryRuleTargets(sql: Sql | postgres.TransactionSql, own: MoneyOwner) {
  return sql<CategoryRuleTargetRow[]>`select t.id::text id, t.account_id::text account_id, a.display_name account_name, t.local_date::text local_date, t.flow_kind,
      t.transfer_group_id::text transfer_group_id, t.transfer_disposition, t.description, t.mcc, t.source_type, t.amount_minor::text amount_minor,
      t.currency, t.category, t.category_origin, t.category_rule_id::text category_rule_id, effective.id is not null visible
    from ${own.transactions} t
    join ${own.accounts} a on a.id = t.account_id
    left join (select id from (${effectiveTransactions(sql, own)}) effective_rows) effective on effective.id = t.id
    order by t.occurred_at desc, t.source_row desc, t.id`;
}

type CategoryRuleOutcome = Readonly<{ category: MoneyCategory; origin: "source" | "rule"; ruleId: string | null }>;

function categoryRuleOutcome(target: CategoryRuleTargetRow, match: (subject: MoneyCategoryRuleSubject) => (MoneyCategoryRuleDefinition & Readonly<{ id: string }>) | undefined): CategoryRuleOutcome {
  if (!isRuleCategorizedTarget(target)) return { category: inferMoneyCategory(target.flow_kind), origin: "source", ruleId: null };
  const rule = match(categoryRuleSubject(target));
  return rule ? { category: rule.category, origin: "rule", ruleId: rule.id } : { category: "uncategorized", origin: "source", ruleId: null };
}

function isRuleCategorizedTarget(target: CategoryRuleTargetRow) {
  return isRuleCategorized({ flowKind: target.flow_kind, transferGroupId: target.transfer_group_id, transferDisposition: target.transfer_disposition });
}

function categoryRuleSubject(target: CategoryRuleTargetRow): MoneyCategoryRuleSubject {
  return { accountId: target.account_id, description: target.description, mcc: target.mcc, sourceType: target.source_type };
}

/** Puts the proposed rule first, as saving does, and compares the result with the stored categories of visible rows. */
function categoryRulePreview(rules: readonly (MoneyCategoryRuleDefinition & Readonly<{ id: string }>)[], targets: readonly CategoryRuleTargetRow[], input: MoneyCategoryRuleInput & Readonly<{ ruleId?: string }>): MoneyCategoryRulePreview {
  const proposed = { ...input, id: input.ruleId ?? "proposed" };
  const matchesProposed = categoryRuleMatcher([proposed]);
  const match = categoryRuleMatcher([proposed, ...rules.filter((rule) => rule.id !== input.ruleId)]);
  const changes: MoneyCategoryRuleChange[] = [];
  let matchCount = 0;
  let manualCount = 0;
  for (const target of targets) {
    if (!target.visible || !isRuleCategorizedTarget(target)) continue;
    const matches = matchesProposed(categoryRuleSubject(target)) !== undefined;
    const nextCategory = target.category_origin === "manual" ? target.category : categoryRuleOutcome(target, match).category;
    if (matches) matchCount += 1;
    if (matches && target.category_origin === "manual") manualCount += 1;
    if (matches || nextCategory !== target.category) changes.push({ id: target.id, date: target.local_date, accountName: target.account_name, description: moneyDisplayDescription(target.description), amountMinor: integer(target.amount_minor), currency: target.currency, category: target.category, categoryOrigin: target.category_origin, nextCategory, matches });
  }
  const changed = changes.filter((change) => change.nextCategory !== change.category);
  return {
    matchCount,
    changeCount: changed.length,
    manualCount,
    previewToken: categoryRulePreviewToken(changes),
    examples: [...changed, ...changes.filter((change) => change.nextCategory === change.category)].slice(0, 25)
  };
}

function categoryRulePreviewToken(changes: readonly MoneyCategoryRuleChange[]) {
  const hash = createHash("sha256");
  for (const change of [...changes].sort((left, right) => left.id.localeCompare(right.id))) {
    hash.update(`${change.id}\0${change.category}\0${change.categoryOrigin}\0${change.nextCategory}\0${change.matches ? "1" : "0"}\n`);
  }
  return hash.digest("hex");
}

function transferRulePreviewToken(rows: readonly Pick<TransferRulePreviewRow, "id" | "local_date" | "amount_minor">[]) {
  const hash = createHash("sha256");
  for (const row of [...rows].sort((left, right) => left.id.localeCompare(right.id))) {
    hash.update(`${row.id}\0${row.local_date}\0${row.amount_minor}\n`);
  }
  return hash.digest("hex");
}

/** Stores a rule first in match order. It replaces another rule with the same condition. */
async function saveCategoryRuleRow(tx: postgres.TransactionSql, own: MoneyOwner, rule: MoneyCategoryRuleDefinition, actor: string, ruleId: string = randomUUID()) {
  const accountId = rule.accountId ?? null;
  if (accountId && !(await tx`select 1 from ${own.accounts} owned_accounts where id = ${accountId}`).length) {
    throw new MoneyImportValidationError("account_not_found", "The account no longer exists. Reload the rules.");
  }
  await tx`delete from tools.money_category_rules where owner_subject = ${own.subject} and id <> ${ruleId} and account_id is not distinct from ${accountId}::uuid
    and match_field = ${rule.matchField} and match_operator = ${rule.matchOperator} and match_value = ${rule.matchValue}`;
  const [priority] = await tx<{ next_priority: number }[]>`select coalesce(max(priority), 0) + 1 next_priority from ${own.categoryRules} owned_categoryRules`;
  await tx`insert into tools.money_category_rules (id, owner_subject, account_id, priority, match_field, match_operator, match_value, category, active, created_at, updated_at, created_by)
    values (${ruleId}, ${own.subject}, ${accountId}, ${priority!.next_priority}, ${rule.matchField}, ${rule.matchOperator}, ${rule.matchValue}, ${rule.category}, true, now(), now(), ${actor})
    on conflict (id) do update set account_id = excluded.account_id, priority = excluded.priority, match_field = excluded.match_field,
      match_operator = excluded.match_operator, match_value = excluded.match_value, category = excluded.category, active = true, updated_at = now()
    where tools.money_category_rules.owner_subject = excluded.owner_subject`;
  return ruleId;
}

/**
 * Applies the active rules in match order to every row without a manual category. Every call computes the same
 * result from the rules and rows alone. Returns how many visible rows changed category. Callers hold the rule lock.
 */
async function applyCategoryRules(tx: postgres.TransactionSql, own: MoneyOwner) {
  const match = categoryRuleMatcher(await readCategoryRules(tx, own));
  const updates = new Map<string, { outcome: CategoryRuleOutcome; ids: string[] }>();
  let affectedCount = 0;
  for (const target of await readCategoryRuleTargets(tx, own)) {
    if (target.category_origin === "manual") continue;
    const outcome = categoryRuleOutcome(target, match);
    if (outcome.category === target.category && outcome.origin === target.category_origin && outcome.ruleId === target.category_rule_id) continue;
    if (target.visible && outcome.category !== target.category) affectedCount += 1;
    const key = `${outcome.category}:${outcome.origin}:${outcome.ruleId}`;
    const update = updates.get(key) ?? { outcome, ids: [] };
    update.ids.push(target.id);
    updates.set(key, update);
  }
  const changes = [...updates.values()].flatMap(({ outcome, ids }) => ids.map((id) => ({ id, ...outcome })));
  for (const batch of chunks(changes, RELATED_INSERT_CHUNK_SIZE)) {
    // A manual choice made while the rows were read wins over the rule result.
    await tx`update tools.money_transactions t set category = changes.category, category_origin = changes.origin, category_rule_id = changes.rule_id
      from unnest(${batch.map((change) => change.id)}::uuid[], ${batch.map((change) => change.category)}::text[],
        ${batch.map((change) => change.origin)}::text[], ${batch.map((change) => change.ruleId)}::uuid[]) as changes(id, category, origin, rule_id)
      where t.owner_subject = ${own.subject} and t.id = changes.id and t.category_origin <> 'manual'`;
  }
  return affectedCount;
}

async function createManualAccount(tx: postgres.TransactionSql, own: MoneyOwner, accountName: string, currency: string) {
  const name = accountName.trim();
  const ref = `manual:${name.toLocaleLowerCase("en-GB")}:cash:${currency}`;
  const [account] = await tx<{ id: string }[]>`insert into tools.money_accounts (id, owner_subject, provider, external_ref, display_name, role, currency, created_at, updated_at)
    values (${randomUUID()}, ${own.subject}, 'manual', ${ref}, ${name}, 'cash', ${currency}, now(), now())
    on conflict (owner_subject, provider, external_ref) do update set display_name = excluded.display_name, role = excluded.role, updated_at = now() returning id`;
  return account;
}

/** Re-imports pick up improved defaults without overwriting category or transfer review choices. */
async function refreshInferredTransactions(tx: postgres.TransactionSql, own: MoneyOwner, transactions: readonly MoneyLedgerTransaction[]) {
  const sourceKeysByFlow = new Map<MoneyLedgerTransaction["flowKind"], string[]>();
  for (const transaction of transactions) {
    const sourceKeys = sourceKeysByFlow.get(transaction.flowKind) ?? [];
    sourceKeys.push(transaction.sourceKey);
    sourceKeysByFlow.set(transaction.flowKind, sourceKeys);
  }
  for (const [flowKind, sourceKeys] of sourceKeysByFlow) {
    for (const keys of chunks(sourceKeys, 1_000)) {
      if (keys.length) await tx`update tools.money_transactions set flow_kind = ${flowKind}
        where owner_subject = ${own.subject} and source_key in ${tx(keys)} and transfer_group_id is null and transfer_disposition is null and flow_kind <> ${flowKind}`;
    }
  }
  for (const category of MONEY_CATEGORIES) {
    const sourceKeys = transactions.filter((item) => item.category === category).map((item) => item.sourceKey);
    for (const keys of chunks(sourceKeys, 1_000)) {
      if (keys.length) await tx`update tools.money_transactions set category = ${category}
        where owner_subject = ${own.subject} and source_key in ${tx(keys)} and category_origin = 'source' and category <> ${category}`;
    }
  }
}

async function relinkAutomaticTransfers(tx: postgres.TransactionSql, own: MoneyOwner) {
  const cleared = await tx<{ id: string; group_id: string | null }[]>`with automatic_groups as (
      select transfer_group_id from ${own.transactions} owned_transactions where transfer_group_id is not null
      group by transfer_group_id having bool_and(transfer_origin is not distinct from 'automatic')
    ), targets as (
      select id, transfer_group_id from ${own.transactions} owned_transactions
      where (transfer_group_id is null and transfer_origin = 'automatic')
        or transfer_group_id in (select transfer_group_id from automatic_groups)
    )
    update tools.money_transactions t set transfer_group_id = null, transfer_disposition = null, transfer_origin = null
    from targets where t.owner_subject = ${own.subject} and t.id = targets.id
    returning t.id, targets.transfer_group_id::text group_id`;
  await linkUnambiguousTransfers(tx, own);
  const members = new Map<string, string[]>();
  for (const row of cleared) if (row.group_id) members.set(row.group_id, [...(members.get(row.group_id) ?? []), row.id]);
  const pairs = [...members].filter(([, ids]) => ids.length === 2);
  if (!pairs.length) return;
  await tx`update tools.money_transactions t set transfer_group_id = previous.group_id
    from unnest(${pairs.map(([groupId]) => groupId)}::uuid[], ${pairs.map(([, ids]) => ids[0]!)}::uuid[],
      ${pairs.map(([, ids]) => ids[1]!)}::uuid[]) as previous(group_id, left_id, right_id)
    join ${own.transactions} left_row on left_row.id = previous.left_id
    join ${own.transactions} right_row on right_row.id = previous.right_id
    where t.owner_subject = ${own.subject} and left_row.transfer_group_id = right_row.transfer_group_id and t.transfer_group_id = left_row.transfer_group_id`;
}

async function linkUnambiguousTransfers(tx: postgres.TransactionSql, own: MoneyOwner) {
  await tx`update tools.money_transactions set transfer_disposition = 'excluded', transfer_origin = 'automatic'
    where owner_subject = ${own.subject} and status = 'completed' and duplicate_of is null and flow_kind = 'transfer' and source_type = 'Exchange'
      and transfer_group_id is null and transfer_disposition is null`;
  const { rules, pairRules } = await readTransferRules(tx, own);
  const unresolved = await tx<TransferRow[]>`select t.id, t.account_id, a.provider, t.source_type, t.occurred_at, t.local_date::text, lower(trim(t.description)) description, t.amount_minor::text, t.currency
    from (${effectiveTransactions(tx, own)}) t join ${own.accounts} a on a.id = t.account_id
    where t.flow_kind = 'transfer' and t.amount_minor <> 0
      and t.transfer_group_id is null and t.transfer_disposition is null`;
  const inference = (row: TransferRow) => ({ provider: row.provider, sourceType: row.source_type, description: row.description, amountMinor: integer(row.amount_minor) });
  const rows = unresolved.filter((row) => isStatementTransfer(row) || isRuleTransferCandidate(inference(row), rules, pairRules));
  const used = new Set<string>();
  const pairs: Array<readonly [string, string]> = [];
  for (const pair of matchCardFundingPairs(rows.map((row) => ({
    id: row.id, accountId: row.account_id, provider: row.provider, sourceType: row.source_type,
    description: row.description, localDate: row.local_date, amountMinor: integer(row.amount_minor), currency: row.currency
  })), pairRules)) {
    pairs.push(pair);
    used.add(pair[0]);
    used.add(pair[1]);
  }
  const genericRows = rows.filter((row) => !isCardFundingDebit(inference(row), pairRules));
  collectExactTransferPairs(genericRows, used, pairs);
  collectDateTransferPairs(genericRows, used, pairs);
  if (pairs.length) {
    const candidateIds = pairs.flatMap((pair) => pair).sort();
    const lockedIds = new Set<string>();
    for (const batch of chunks(candidateIds, RELATED_INSERT_CHUNK_SIZE)) {
      const locked = await tx<{ id: string }[]>`select raw.id from tools.money_transactions raw
        join (${effectiveTransactions(tx, own)}) effective on effective.id = raw.id
        where raw.owner_subject = ${own.subject} and raw.id in ${tx(batch)} and raw.flow_kind = 'transfer'
          and raw.transfer_group_id is null and raw.transfer_disposition is null
        order by raw.id for update of raw`;
      for (const row of locked) lockedIds.add(row.id);
    }
    const assignments = pairs.flatMap((pair) => {
      if (!pair.every((id) => lockedIds.has(id))) return [];
      const groupId = randomUUID();
      return pair.map((id) => ({ id, groupId }));
    });
    for (const batch of chunks(assignments, RELATED_INSERT_CHUNK_SIZE)) {
      const ids = batch.map((assignment) => assignment.id);
      const groupIds = batch.map((assignment) => assignment.groupId);
      await tx`update tools.money_transactions t set transfer_group_id = assignments.group_id,
        transfer_disposition = 'internal_transfer', transfer_origin = 'automatic'
        from unnest(${ids}::uuid[], ${groupIds}::uuid[]) as assignments(id, group_id)
        where t.owner_subject = ${own.subject} and t.id = assignments.id and t.transfer_group_id is null and t.transfer_disposition is null`;
    }
  }
  await inferUnlinkedTransferDispositions(tx, own, rules);
}

const SPARKASSE_TRANSFER_TYPE_SET = new Set<string>(SPARKASSE_TRANSFER_TYPES);

/** Statement types that always describe money moving between accounts. Owner-specific evidence lives in transfer rules. */
function isStatementTransfer(row: TransferRow) {
  return ["Transfer", "Topup", "CASH TOP-UP", "CASH WITHDRAWAL", "CUSTOMER_INBOUND", "CUSTOMER_INPAYMENT"].includes(row.source_type)
    || row.source_type.startsWith("TRANSFER")
    || (row.provider === "sparkasse" && SPARKASSE_TRANSFER_TYPE_SET.has(row.source_type));
}

async function readTransferRules(sql: Sql | TransactionSql, own: MoneyOwner) {
  const [rules, pairRules] = await Promise.all([
    sql<TransferRuleRow[]>`select id, priority, provider, source_type, description_match, match_value, amount_sign, disposition, note
      from ${own.transferRules} owned_transferRules where active order by priority desc, created_at, id`,
    sql<TransferPairRuleRow[]>`select id, debit_provider, debit_source_type, debit_match_value, credit_provider, credit_source_type, note
      from ${own.pairRules} owned_pairRules where active order by created_at, id`
  ]);
  return {
    rules: rules.map((row): MoneyTransferRule => ({
      id: row.id,
      priority: row.priority,
      ...(row.provider === null ? {} : { provider: row.provider }),
      ...(row.source_type === null ? {} : { sourceType: row.source_type }),
      descriptionMatch: row.description_match,
      ...(row.match_value === null ? {} : { matchValue: row.match_value }),
      amountSign: row.amount_sign,
      disposition: row.disposition,
      ...(row.note === null ? {} : { note: row.note })
    })),
    pairRules: pairRules.map((row): MoneyTransferPairRule => ({
      id: row.id,
      debitProvider: row.debit_provider,
      debitSourceType: row.debit_source_type,
      debitMatchValue: row.debit_match_value,
      creditProvider: row.credit_provider,
      creditSourceType: row.credit_source_type,
      ...(row.note === null ? {} : { note: row.note })
    }))
  };
}

async function recordManualTransferDisposition(tx: TransactionSql, own: MoneyOwner, input: Readonly<{ transactionId: string; disposition: MoneyTransferDisposition }>) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [snapshot] = await tx<{ transfer_group_id: string | null }[]>`select transfer_group_id from ${own.transactions} owned_transactions
      where id = ${input.transactionId} and duplicate_of is null and status = 'completed' and flow_kind = 'transfer'`;
    if (!snapshot) throw new Error("Reviewable money transfer not found.");
    if (snapshot.transfer_group_id) {
      const locked = await tx<{ id: string }[]>`select id from tools.money_transactions
        where owner_subject = ${own.subject} and transfer_group_id = ${snapshot.transfer_group_id} order by id for update`;
      if (!locked.some((row) => row.id === input.transactionId)) continue;
      if (input.disposition === "internal_transfer") {
        await tx`update tools.money_transactions set transfer_origin = 'manual' where owner_subject = ${own.subject} and transfer_group_id = ${snapshot.transfer_group_id}`;
        return;
      }
      await tx`update tools.money_transactions set transfer_group_id = null,
        transfer_disposition = case when id = ${input.transactionId} then ${input.disposition} else null end,
        transfer_origin = case when id = ${input.transactionId} then 'manual' else null end
        where owner_subject = ${own.subject} and transfer_group_id = ${snapshot.transfer_group_id}`;
      return;
    }
    const updated = await tx<{ id: string }[]>`update tools.money_transactions set transfer_disposition = ${input.disposition}, transfer_origin = 'manual'
      where owner_subject = ${own.subject} and id = ${input.transactionId} and status = 'completed' and flow_kind = 'transfer'
        and transfer_group_id is null returning id`;
    if (updated[0]) return;
  }
  throw new Error("The transfer changed while it was being reviewed. Try again.");
}

async function unresolvedTransferRuleMatches(sql: Sql | TransactionSql, own: MoneyOwner, input: MoneyTransferRuleInput) {
  const rule: MoneyTransferRule = { ...input, id: "preview", priority: 0 };
  const rows = await sql<TransferRulePreviewRow[]>`select t.id, a.provider, a.display_name account_name, t.source_type, t.description,
      t.amount_minor::text, t.currency, t.local_date::text
    from ${own.transactions} t join ${own.accounts} a on a.id = t.account_id
    where t.status = 'completed' and t.duplicate_of is null and t.flow_kind = 'transfer'
      and t.transfer_group_id is null and t.transfer_disposition is null
    order by t.local_date desc, t.id`;
  return rows.filter((row) => transferRuleMatches(rule, { provider: row.provider, sourceType: row.source_type, description: row.description, amountMinor: integer(row.amount_minor) }));
}

async function unresolvedTransferCount(tx: TransactionSql, own: MoneyOwner) {
  const [row] = await tx<{ count: string }[]>`select count(*)::text count from ${own.transactions} owned_transactions
    where status = 'completed' and duplicate_of is null and flow_kind = 'transfer' and transfer_group_id is null and transfer_disposition is null`;
  return integer(row?.count ?? "0");
}

async function inferUnlinkedTransferDispositions(tx: postgres.TransactionSql, own: MoneyOwner, rules: readonly MoneyTransferRule[]) {
  const rows = await tx<TransferInferenceRow[]>`select t.id, a.provider,
      t.source_type, t.description, t.amount_minor::text
    from ${own.transactions} t join ${own.accounts} a on a.id = t.account_id
    where t.status = 'completed' and t.duplicate_of is null and t.flow_kind = 'transfer'
      and t.transfer_group_id is null and t.transfer_disposition is null`;
  const dispositions = new Map<MoneyTransferDisposition, string[]>();
  for (const row of rows) {
    const disposition = inferTransferDisposition({
      provider: row.provider,
      sourceType: row.source_type,
      description: row.description,
      amountMinor: integer(row.amount_minor),
    }, rules);
    if (!disposition) continue;
    dispositions.set(disposition, [...(dispositions.get(disposition) ?? []), row.id]);
  }
  for (const [disposition, ids] of dispositions) {
    for (const batch of chunks(ids, RELATED_INSERT_CHUNK_SIZE)) {
      await tx`update tools.money_transactions set transfer_disposition = ${disposition}, transfer_origin = 'automatic'
        where owner_subject = ${own.subject} and id in ${tx(batch)} and transfer_group_id is null and transfer_disposition is null`;
    }
  }
}

function collectExactTransferPairs(rows: readonly TransferRow[], used: Set<string>, pairs: Array<readonly [string, string]>) {
  const available = rows.filter((row) => !used.has(row.id));
  const buckets = transferBuckets(available, (row) => `${row.currency}:${integer(row.amount_minor)}:${row.occurred_at.getTime()}:${row.description}`);
  collectMutuallyUnique(available, used, pairs, (row) => buckets.get(`${row.currency}:${-integer(row.amount_minor)}:${row.occurred_at.getTime()}:${row.description}`) ?? []);
}

function collectDateTransferPairs(rows: readonly TransferRow[], used: Set<string>, pairs: Array<readonly [string, string]>) {
  const available = rows.filter((row) => !used.has(row.id));
  const buckets = transferBuckets(available, (row) => `${row.currency}:${integer(row.amount_minor)}:${Math.floor(day(row.local_date))}`);
  collectMutuallyUnique(available, used, pairs, (row) => Array.from({ length: 7 }, (_, index) => buckets.get(`${row.currency}:${-integer(row.amount_minor)}:${Math.floor(day(row.local_date)) + index - 3}`) ?? []).flat());
}

function transferBuckets(rows: readonly TransferRow[], key: (row: TransferRow) => string) {
  const buckets = new Map<string, TransferRow[]>();
  for (const row of rows) {
    const bucketKey = key(row);
    const bucket = buckets.get(bucketKey);
    if (bucket) bucket.push(row);
    else buckets.set(bucketKey, [row]);
  }
  return buckets;
}

function collectMutuallyUnique(rows: readonly TransferRow[], used: Set<string>, pairs: Array<readonly [string, string]>, candidatesFor: (row: TransferRow) => readonly TransferRow[]) {
  const candidates = new Map(rows.map((row) => [row.id, candidatesFor(row).filter((other) => other.account_id !== row.account_id)]));
  for (const row of rows) {
    const rowMatches = candidates.get(row.id) ?? [];
    const other = rowMatches[0];
    if (rowMatches.length !== 1 || !other || (candidates.get(other.id)?.length ?? 0) !== 1 || used.has(row.id) || used.has(other.id)) continue;
    used.add(row.id); used.add(other.id);
    pairs.push([row.id, other.id]);
  }
}

async function existingTransactionIds(sql: Sql | TransactionSql, own: MoneyOwner, transactions: readonly MoneyLedgerTransaction[]) {
  const sourceKeys = new Set(transactions.map((item) => item.sourceKey));
  const existing = new Map<string, string>();
  for (const keys of chunks([...sourceKeys], 1_000)) {
    const rows = await sql<{ id: string; source_key: string }[]>`select id, source_key from ${own.transactions} owned_transactions where source_key in ${sql(keys)}`;
    for (const row of rows) existing.set(row.source_key, row.id);
  }
  const alternateOwners = new Map<string, Set<string>>();
  for (const transaction of transactions) {
    if (existing.has(transaction.sourceKey)) continue;
    for (const key of revolutSavingsSourceKeys(transaction)) {
      if (key === transaction.sourceKey) continue;
      const owners = alternateOwners.get(key) ?? new Set<string>();
      owners.add(transaction.sourceKey);
      alternateOwners.set(key, owners);
    }
  }
  for (const keys of chunks([...alternateOwners.keys()], 1_000)) {
    const rows = await sql<{ id: string; source_key: string }[]>`select id, source_key from ${own.transactions} owned_transactions where source_key in ${sql(keys)}`;
    for (const row of rows) for (const sourceKey of alternateOwners.get(row.source_key) ?? []) {
      if (!existing.has(sourceKey)) existing.set(sourceKey, row.id);
    }
  }
  // Keep raw statement keys. Match remaining trades one-to-one across differently formatted exports.
  const trades = transactions.filter((item) => item.tradingMatchKey && !existing.has(item.sourceKey));
  if (trades.length) {
    const matched = new Set(existing.values());
    const candidates = new Map<string, string[]>();
    const dates = trades.map((item) => item.localDate).sort();
    const rows = await sql<{
      id: string; occurred_at: Date; source_type: string; amount_minor: string; currency: string; symbol: string | null;
      quantity: string | null; unit_price: string | null; price_currency: string | null; fx_rate: string | null;
    }[]>`select t.id, t.occurred_at, t.source_type, t.amount_minor::text, t.currency, e.symbol,
        e.quantity::text, e.unit_price::text, e.price_currency, e.fx_rate::text
      from ${own.transactions} t join ${own.events} e on e.transaction_id = t.id
      join ${own.imports} i on i.id = t.import_id
      where i.format = ${REVOLUT_TRADING_FORMAT} and t.local_date between ${dates[0]!} and ${dates.at(-1)!}
      order by t.source_row desc, t.id`;
    for (const row of rows) {
      if (matched.has(row.id)) continue;
      const key = revolutTradingMatchKey(row.occurred_at.toISOString(), row.source_type, integer(row.amount_minor),
        row.currency, row.symbol, row.quantity, row.unit_price, row.price_currency, row.fx_rate);
      const ids = candidates.get(key) ?? [];
      ids.push(row.id);
      candidates.set(key, ids);
    }
    for (const trade of trades) {
      if (existing.has(trade.sourceKey)) continue;
      const id = candidates.get(trade.tradingMatchKey!)?.pop();
      if (id) existing.set(trade.sourceKey, id);
    }
  }
  return existing;
}

type CashDay = Readonly<{ accountId: string; date: string }>;
type CashClosing = CashDay & Pick<SurvivingBalance, "balance">;
const dayKey = (day: CashDay) => `${day.accountId}:${day.date}`;
const movedDate = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Finds the stored rows that the rows of a cash statement certainly repeat, a key for each row, and the pairs
 * that the person must decide. Reverted rows never moved money, so an equal line is enough for them.
 */
async function compareCashStatement(sql: Sql | TransactionSql, own: MoneyOwner, transactions: readonly MoneyLedgerTransaction[], digest: string) {
  const result = { keys: new Map<string, string>(), known: new Map<string, string>(), pairs: [] as DuplicatePair[] };
  if (!transactions.length) return result;
  const startedAt = (item: MoneyLedgerTransaction) => berlinClock(new Date(item.occurredAt));
  const at = (item: MoneyLedgerTransaction) => berlinClock(new Date(item.completedAt ?? item.occurredAt));
  const period = periodOf(transactions.map((item) => ({ startedAt: startedAt(item), at: at(item) })));
  // Wide enough for the clock shift and for the difference between Berlin and UTC.
  const [from, to] = [new Date(period.from - 3 * MAX_CLOCK_SHIFT), new Date(period.to + 3 * MAX_CLOCK_SHIFT)];
  const rows = await sql<{
    id: string; movement: string; source_key: string; external_ref: string; source_type: string; occurred_at: Date; completed_at: Date | null; description: string;
    amount_minor: string; fee_minor: string; currency: string; status: MoneyLedgerTransaction["status"]; balance_after_minor: string | null; statements: string[];
  }[]>`select t.id, coalesce(t.duplicate_of, t.id) movement, t.source_key, a.external_ref, t.source_type, t.occurred_at, t.completed_at, t.description, t.amount_minor::text, t.fee_minor::text,
      t.currency, t.status, t.balance_after_minor::text, array(select m.import_id::text from tools.money_import_transactions m where m.transaction_id = t.id) statements
    from ${own.transactions} t join ${own.accounts} a on a.id = t.account_id
    join ${own.imports} i on i.id = t.import_id
    where a.provider = 'revolut' and a.role = 'cash' and i.format = ${REVOLUT_CASH_FORMAT}
      and coalesce(t.completed_at, t.occurred_at) between ${from} and ${to}
    order by t.duplicate_of nulls first, i.committed_at, t.source_row, t.id`;
  const periods = new Map((await sql<{ id: string; complete: boolean; startFrom: Date; startTo: Date; first: Date; last: Date }[]>`select m.import_id::text id, count(*) >= i.source_row_count complete, min(t.occurred_at) "startFrom", max(t.occurred_at) "startTo",
      min(coalesce(t.completed_at, t.occurred_at)) "first", max(coalesce(t.completed_at, t.occurred_at)) "last"
    from tools.money_import_transactions m join ${own.transactions} t on t.id = m.transaction_id join ${own.imports} i on i.id = m.import_id group by m.import_id, i.source_row_count`).map((row) => [row.id, { complete: row.complete, startFrom: berlinClock(row.startFrom), startTo: berlinClock(row.startTo), from: berlinClock(row.first), to: berlinClock(row.last) }]));
  const used = new Set(rows.map((row) => row.source_key));
  const freeKey = (item: MoneyLedgerTransaction) => {
    for (let attempt = 1; ; attempt += 1) if (!used.has(cashRowKey(item, digest, attempt))) return cashRowKey(item, digest, attempt);
  };
  const identity = (row: Pick<MoneyLedgerTransaction, "sourceType" | "amountMinor" | "feeMinor" | "currency" | "status" | "balanceAfterMinor">) =>
    JSON.stringify([row.sourceType, row.amountMinor, row.feeMinor, row.currency, row.status, row.balanceAfterMinor ?? null]);
  const stored = groupBy(rows.map((row) => {
    const item = { accountExternalRef: row.external_ref, sourceType: row.source_type, occurredAt: row.occurred_at.toISOString(), ...(row.completed_at ? { completedAt: row.completed_at.toISOString() } : {}),
      description: row.description, amountMinor: integer(row.amount_minor), feeMinor: integer(row.fee_minor), currency: row.currency, status: row.status,
      ...(row.balance_after_minor === null ? {} : { balanceAfterMinor: integer(row.balance_after_minor) }) };
    // Older imports hashed the raw cells of the file, so lines are compared by their parsed values.
    return { account: row.external_ref, id: row.id, movement: row.movement, key: row.source_key, statements: row.statements, line: revolutCashSourceKey(item), identity: identity(item),
      startedAt: berlinClock(row.occurred_at), at: berlinClock(row.completed_at ?? row.occurred_at) };
  }), (row) => row.account);
  for (const [account, group] of groupBy(transactions, (item) => item.accountExternalRef)) {
    const compared = compareStatement(group.map((item) => ({ key: freeKey(item), line: revolutCashSourceKey(item), identity: identity(item),
      startedAt: startedAt(item), at: at(item), completed: item.status === "completed", unclear: [item.occurredAt, item.completedAt ?? item.occurredAt].some((time) => isNearClockChange(time, 5)) })), period, stored.get(account) ?? [], periods);
    for (const item of group) {
      const key = freeKey(item);
      const same = compared.known.get(key);
      result.keys.set(item.sourceKey, key);
      if (same) result.known.set(key, same.id);
    }
    result.pairs.push(...compared.pairs);
  }
  return result;
}

/**
 * The stored key of a cash row belongs to its statement. In another statement, a different movement can print an equal
 * line, and it must not take over the key and with it the decisions about this row.
 */
function cashRowKey(item: MoneyLedgerTransaction, digest: string, attempt = 1) {
  return createHash("sha256").update(`${item.sourceKey}:${digest}:${attempt}`).digest("hex");
}

/** Whether summer time ends within some hours of a time. That night prints one hour twice. */
function isNearClockChange(time: Date | string, hours: number) {
  const [before, after] = [-hours, hours].map((offset) => berlinClock(new Date(new Date(time).getTime() + offset * 3_600_000)));
  return after! - before! < 2 * hours * 3_600_000;
}

function periodOf(rows: readonly Readonly<{ startedAt: number; at: number }>[]): Period {
  return rows.reduce((period, { startedAt, at }) => ({ startFrom: Math.min(period.startFrom, startedAt), startTo: Math.max(period.startTo, startedAt),
    from: Math.min(period.from, at), to: Math.max(period.to, at), complete: true }), { complete: true, startFrom: Infinity, startTo: -Infinity, from: Infinity, to: -Infinity });
}

async function addDuplicatePairs(tx: TransactionSql, own: MoneyOwner, pairs: readonly DuplicatePair[], createdAt: Date) {
  const values = pairs.map((pair, priority) => ({ id: randomUUID(), owner_subject: own.subject, copy_key: pair.copyKey, original_key: pair.originalKey, priority, created_at: createdAt }));
  for (const batch of chunks(values, RELATED_INSERT_CHUNK_SIZE)) await tx`insert into tools.money_duplicate_pairs ${tx(batch)} on conflict do nothing`;
}

type StoredPair = DuplicatePair & Readonly<{ id: string; decision: MoneyDuplicateDecision | null; copyId: string; originalId: string }>;

/**
 * The pairs whose two rows are both stored: those with a decision, and the open ones that can all be true together.
 * `groupOf` names the movement of a row. A row that is imported again can bring back an answer that contradicts a later
 * one. "Different" then wins over "same", and an older "same" over a newer one.
 */
async function storedDuplicatePairs(sql: Sql | TransactionSql, own: MoneyOwner) {
  const pairs = await sql<StoredPair[]>`select pair.id, pair.copy_key "copyKey", pair.original_key "originalKey", pair.decision, copy_row.id "copyId", original_row.id "originalId"
    from ${own.duplicatePairs} pair
    join tools.money_transactions copy_row on copy_row.owner_subject = pair.owner_subject and copy_row.source_key = pair.copy_key
    join tools.money_transactions original_row on original_row.owner_subject = pair.owner_subject and original_row.source_key = pair.original_key
    order by pair.decided_at, pair.created_at, pair.priority, pair.id`;
  const same = pairs.filter((pair) => pair.decision === "same");
  const statements = new Map((await sql<{ key: string; statements: string[] }[]>`select t.source_key "key", array(select m.import_id::text from tools.money_import_transactions m where m.transaction_id = t.id) statements
    from ${own.transactions} t where t.source_key in (select copy_key from ${own.duplicatePairs} copies union select original_key from ${own.duplicatePairs} originals)`).map((row) => [row.key, row.statements]));
  // Two payments that the person called different can never be joined, also not through a confirmed copy. That is the same rule as for two rows of one statement.
  for (const pair of pairs.filter((item) => item.decision === "different")) for (const key of [pair.copyKey, pair.originalKey]) statements.set(key, [...(statements.get(key) ?? []), pair.id]);
  const join = (wanted: readonly StoredPair[]) => joinPairs(same, wanted, statements).joined;
  const { groupOf } = joinPairs(same, [], statements);
  const decided = pairs.filter((pair) => pair.decision === "different" || (pair.decision === "same" && groupOf(pair.copyKey) === groupOf(pair.originalKey)));
  return { decided, open: join(pairs.filter((pair) => !pair.decision)), join, groupOf };
}

async function countOpenDuplicates(sql: Sql | TransactionSql, own: MoneyOwner) { return (await storedDuplicatePairs(sql, own)).open.length; }

async function readDuplicatePairs(sql: TransactionSql, own: MoneyOwner): Promise<MoneyDuplicatePair[]> {
  const { decided, open } = await storedDuplicatePairs(sql, own);
  const pairs = [...decided, ...open];
  const items = new Map<string, MoneyActivityItem>();
  for (const batch of chunks([...new Set(pairs.flatMap((pair) => [pair.copyId, pair.originalId]))], RELATED_INSERT_CHUNK_SIZE)) {
    for (const row of await sql<ActivityRow[]>`select t.id, t.occurred_at, t.account_id::text account_id, a.display_name account_name, t.description, t.amount_minor, t.fee_minor, t.tax_minor, t.currency, t.status, t.source_type, t.flow_kind, t.category, t.category_origin, t.transfer_group_id, t.transfer_disposition
      from ${own.transactions} t join ${own.accounts} a on a.id = t.account_id where t.id in ${sql(batch)}`) items.set(row.id, activityItem(row));
  }
  return pairs.map((pair) => ({ id: pair.id, copy: items.get(pair.copyId)!, original: items.get(pair.originalId)!, ...(pair.decision ? { decision: pair.decision } : {}) }))
    .sort((left, right) => right.copy.occurredAt.localeCompare(left.copy.occurredAt) || left.id.localeCompare(right.id));
}

/** Stores the decision for each pair that allows it. */
async function recordDuplicateDecisions(tx: TransactionSql, own: MoneyOwner, pairIds: readonly string[], decision: MoneyDuplicateDecision | undefined) {
  const { decided, open, join } = await storedDuplicatePairs(tx, own);
  const wanted = [...open, ...decided].filter((pair) => pairIds.includes(pair.id));
  const allowed = decision === "same" ? [...wanted.filter((pair) => pair.decision === "same"), ...join(wanted)] : wanted;
  for (const batch of chunks(allowed.map((pair) => pair.id), RELATED_INSERT_CHUNK_SIZE)) await tx`update tools.money_duplicate_pairs
    set decision = ${decision ?? null}, decided_at = ${decision ? new Date() : null} where owner_subject = ${own.subject} and id in ${tx(batch)}`;
  return allowed;
}

/**
 * Hides each confirmed copy behind one row of its group, and shows a row again when nothing stands for it any more. The
 * visible row is the one with the most manual choices, then the oldest. Returns the days whose balance can depend on
 * a changed group or on a group of the given rows.
 */
async function applyDuplicateDecisions(tx: TransactionSql, own: MoneyOwner, touched: readonly string[]): Promise<CashDay[]> {
  const rows = await tx<{ id: string; key: string; duplicateOf: string | null; transferGroup: string | null; accountId: string; date: string }[]>`select t.id, t.source_key "key", t.duplicate_of "duplicateOf",
      t.transfer_group_id "transferGroup", t.account_id "accountId", t.local_date::text date
    from ${own.transactions} t join ${own.imports} i on i.id = t.import_id
    where t.duplicate_of is not null or exists (select 1 from ${own.duplicatePairs} pair where t.source_key in (pair.copy_key, pair.original_key))
    order by (t.category_origin = 'manual')::int + (t.transfer_origin is not distinct from 'manual')::int desc, i.committed_at, t.source_row, t.id`;
  const affected = new Set(touched);
  const changes: { id: string; duplicateOf: string | null; transferGroup: string | null }[] = [];
  const days: CashDay[] = [];
  const { groupOf } = await storedDuplicatePairs(tx, own);
  for (const group of groupBy(rows, (row) => groupOf(row.key)).values()) {
    const wanted = group.flatMap((row, index) => { const duplicateOf = index ? group[0]!.id : null; return row.duplicateOf === duplicateOf ? [] : [{ id: row.id, duplicateOf, transferGroup: row.transferGroup }]; });
    changes.push(...wanted);
    if (wanted.length || group.some((row) => affected.has(row.id))) days.push(...group.map(({ accountId, date }) => ({ accountId, date })));
  }
  // The other side of a hidden transfer can then find the row that stays. A manual choice keeps its meaning without the link.
  const transferGroups = [...new Set(changes.flatMap((change) => change.duplicateOf && change.transferGroup ? [change.transferGroup] : []))];
  for (const batch of chunks(transferGroups, RELATED_INSERT_CHUNK_SIZE)) await tx`update tools.money_transactions set transfer_group_id = null,
    transfer_disposition = case when transfer_origin = 'manual' then transfer_disposition end, transfer_origin = case when transfer_origin = 'manual' then transfer_origin end
    where owner_subject = ${own.subject} and transfer_group_id in ${tx(batch)}`;
  for (const batch of chunks(changes, RELATED_INSERT_CHUNK_SIZE)) await tx`update tools.money_transactions t set duplicate_of = changes.duplicate_of
    from unnest(${batch.map((change) => change.id)}::uuid[], ${batch.map((change) => change.duplicateOf)}::uuid[]) as changes(id, duplicate_of) where t.owner_subject = ${own.subject} and t.id = changes.id`;
  return days;
}

/** The days of the rows that a cash statement lists, and the days whose balance came from the import. */
async function cashDaysOf(tx: TransactionSql, own: MoneyOwner, importId: string): Promise<CashDay[]> {
  return tx<{ accountId: string; date: string }[]>`select t.account_id "accountId", t.local_date::text date from ${own.transactions} t
      join tools.money_import_transactions m on m.transaction_id = t.id and m.import_id = ${importId} join ${own.imports} i on i.id = m.import_id and i.format = ${REVOLUT_CASH_FORMAT}
    union select s.account_id, s.snapshot_date::text from ${own.snapshots} s where s.import_id = ${importId} and s.origin = 'import'`;
}

/** The closing balance, from the cash statements, of each changed day and of the days next to it. A day has none when they do not show it. */
async function readCashClosings(tx: TransactionSql, own: MoneyOwner, changed: readonly CashDay[]): Promise<Map<string, CashClosing>> {
  const days = changed.flatMap(({ accountId, date }) => [-1, 0, 1].map((offset) => ({ accountId, date: movedDate(date, offset) })));
  const closings = new Map<string, CashClosing>(days.map((day) => [dayKey(day), day]));
  if (!closings.size) return closings;
  for (const [accountId, wanted] of groupBy([...closings.values()], (day) => day.accountId)) {
    const dates = wanted.map((day) => day.date).sort();
    const rows = (await tx<{
      id: string; movement: string; hidden: boolean; date: string; at: Date; balance_minor: string | null; currency: string; import_id: string; positions: Record<string, number | null>;
    }[]>`select t.id, coalesce(t.duplicate_of, t.id) movement, t.duplicate_of is not null hidden, t.local_date::text date, coalesce(t.completed_at, t.occurred_at) at, t.currency,
        t.balance_after_minor::text balance_minor, t.import_id::text import_id, member.positions
      from ${own.transactions} t join (select m.transaction_id, jsonb_object_agg(m.import_id,
          -- An older import only recorded the row numbers of the rows that it stored first.
          coalesce(m.source_row, case when i.duplicate_row_count = 0 and i.id = first.import_id then first.source_row end)) positions
        from tools.money_import_transactions m join ${own.transactions} first on first.id = m.transaction_id
        join ${own.imports} i on i.id = m.import_id and i.format = ${REVOLUT_CASH_FORMAT} group by m.transaction_id) member on member.transaction_id = t.id
      where t.account_id = ${accountId} and t.status = 'completed' and t.local_date between ${movedDate(dates[0]!, -1)} and ${movedDate(dates.at(-1)!, 1)}
      order by t.source_row, t.id`).map((row) => ({ id: row.id, movement: row.movement, hidden: row.hidden, date: row.date, at: berlinClock(row.at), observedAt: row.at, currency: row.currency, unclear: isNearClockChange(row.at, 3),
        balanceMinor: row.balance_minor === null ? undefined : integer(row.balance_minor), importId: row.import_id, positions: row.positions }));
    const byDate = groupBy(rows, (row) => row.date);
    for (const date of dates) {
      const row = closingRow([movedDate(date, -1), date, movedDate(date, 1)].flatMap((other) => byDate.get(other) ?? []), date);
      if (row?.balanceMinor !== undefined) closings.set(dayKey({ accountId, date }), { accountId, date, balance: { importId: row.importId, observedAt: row.observedAt, valueMinor: row.balanceMinor, currency: row.currency } });
    }
  }
  return closings;
}

/** Stores the closing balances of the cash statements, and removes a stored one that they do not show any more. */
async function storeCashBalances(tx: TransactionSql, own: MoneyOwner, closings: ReadonlyMap<string, CashClosing>) {
  const unknown = [...closings.values()].filter((day) => !day.balance);
  for (const batch of chunks(unknown, RELATED_INSERT_CHUNK_SIZE)) await tx`delete from tools.money_balance_snapshots s
    using unnest(${batch.map((day) => day.accountId)}::uuid[], ${batch.map((day) => day.date)}::date[]) as days(account_id, date), ${own.imports} i
    where s.owner_subject = ${own.subject} and s.origin = 'import' and s.account_id = days.account_id and s.snapshot_date = days.date and i.id = s.import_id and i.format = ${REVOLUT_CASH_FORMAT}`;
  const values = [...closings.values()].flatMap(({ accountId, date, balance }) => balance ? [{ owner_subject: own.subject, account_id: accountId, snapshot_date: date,
    observed_at: balance.observedAt, value_minor: balance.valueMinor, currency: balance.currency, origin: "import", import_id: balance.importId }] : []);
  // Another statement format of the same account only gives way to a later balance.
  for (const batch of chunks(values, RELATED_INSERT_CHUNK_SIZE)) await tx`insert into tools.money_balance_snapshots ${tx(batch)} on conflict (account_id, snapshot_date, origin) do update set
    observed_at = excluded.observed_at, value_minor = excluded.value_minor, currency = excluded.currency, import_id = excluded.import_id
    where excluded.observed_at >= tools.money_balance_snapshots.observed_at
      or exists (select 1 from tools.money_imports i where i.id = tools.money_balance_snapshots.import_id and i.format = ${REVOLUT_CASH_FORMAT})`;
}

function uniqueAccounts(transactions: readonly MoneyLedgerTransaction[]) { return [...new Map(transactions.map((item) => [item.accountExternalRef, { externalRef: item.accountExternalRef, name: item.accountName, currency: item.accountRole === "investment" ? "EUR" : item.currency, provider: item.provider, role: item.accountRole }])).values()]; }
function requiredAccountId(ids: ReadonlyMap<string, string>, ref: string) { const id = ids.get(ref); if (!id) throw new Error("Money import account mapping is incomplete."); return id; }
function integer(value: string) { const parsed = Number(value); if (!Number.isSafeInteger(parsed)) throw new Error("Money amount is outside the supported application range."); return parsed; }
function normalizeDatabaseDecimal(value: string) { return value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""); }
function day(value: string) { return Date.parse(`${value}T00:00:00Z`) / 86_400_000; }
function chunks<Value>(values: readonly Value[], size: number): Value[][] { return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size)); }
function emptyRows<Row>(): Promise<Row[]> { return Promise.resolve([]); }

function reviewCountRows(sql: Sql | TransactionSql, own: MoneyOwner) {
  return sql<ReviewCountRow[]>`select
      count(*) filter (where category = 'uncategorized' and (flow_kind in ('spend', 'refund') or (flow_kind = 'transfer' and transfer_group_id is null and transfer_disposition in ('spend', 'refund'))) and base_currency = 'EUR')::text uncategorized,
      count(*) filter (where (flow_kind in ('spend', 'refund') or (flow_kind = 'transfer' and transfer_group_id is null and transfer_disposition in ('spend', 'refund'))) and base_currency = 'EUR')::text spending_rows,
      count(*) filter (where category = 'other' and category_origin = 'rule' and flow_kind in ('spend', 'refund') and base_currency = 'EUR')::text other_rows,
      count(*) filter (where flow_kind = 'transfer' and transfer_group_id is null and transfer_disposition is null)::text transfers
    from (${effectiveTransactions(sql, own)}) effective`;
}

function reviewCountsFrom(rows: readonly ReviewCountRow[], duplicates: number): MoneyReviewCounts {
  return { uncategorized: integer(rows[0]?.uncategorized ?? "0"), transfers: integer(rows[0]?.transfers ?? "0"), duplicates, spendingRows: integer(rows[0]?.spending_rows ?? "0"), otherRows: integer(rows[0]?.other_rows ?? "0") };
}
