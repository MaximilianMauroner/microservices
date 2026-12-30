import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import {
  MONEY_BALANCE_SNAPSHOT_FORMAT,
  PORTFOLIO_TRANSACTION_FORMAT,
  REVOLUT_CASH_FORMAT,
  REVOLUT_SAVINGS_FORMAT,
  REVOLUT_TRADING_FORMAT,
  SPARKASSE_CASH_FORMAT,
  type MoneyCategory
} from "./money-enums.js";
import { parseSparkasseStatement, SparkasseStatementError } from "./sparkasse-statement.js";
import { parseMoneyWorkbook, MoneyWorkbookError } from "./money-xlsx.js";

export {
  MONEY_CATEGORIES,
  MONEY_TRANSFER_DISPOSITIONS,
  MONEY_BALANCE_SNAPSHOT_FORMAT,
  PORTFOLIO_TRANSACTION_FORMAT,
  REVOLUT_CASH_FORMAT,
  REVOLUT_SAVINGS_FORMAT,
  REVOLUT_TRADING_FORMAT,
  SPARKASSE_CASH_FORMAT,
  type MoneyCategory,
  type MoneyTransferDisposition
} from "./money-enums.js";

export const MONEY_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const MONEY_INDEXED_IDENTITY_MAX_BYTES = 512;
export const MONEY_IMPORT_MAX_ROWS = 100_000;
export const SPARKASSE_TRANSFER_TYPES = [
  "HOMEBANKINGUEBERWEISUNG",
  "UEBERWEISUNG",
  "UEBERWEISUNG ZU IHREN GUNSTEN",
  "SEPA ECHTZEITUEBERWEISUNG",
  "IHR DAUERAUFTRAG",
  "BAREINLAGE",
  "VERSCHIEDENE WERTE"
] as const;

const CASH_HEADERS = ["Type", "Product", "Started Date", "Completed Date", "Description", "Amount", "Fee", "Currency", "State", "Balance"] as const;
const TRADING_HEADERS = ["Date", "Ticker", "Type", "Quantity", "Price per share", "Total Amount", "Currency", "FX Rate"] as const;
const PORTFOLIO_HEADERS = ["datetime", "date", "account_type", "category", "type", "asset_class", "name", "symbol", "shares", "price", "amount", "fee", "tax", "currency", "original_amount", "original_currency", "fx_rate", "description", "transaction_id", "counterparty_name", "counterparty_iban", "payment_reference", "mcc_code"] as const;
const BALANCE_HEADERS = ["Date", "Account", "Value", "Role", "Currency"] as const;
const SAVINGS_HEADERS = ["Date", "Description", "Gross Interest Rate Earned", "Money in", "Money out", "Balance"] as const;
const SAVINGS_US_HEADERS = ["Date", "Description", "Gross interest rate earned", "Money in", "Money out", "Balance"] as const;
const SAVINGS_DESCRIPTION = /^(Deposit to|Withdrawal from|Net Interest Paid to) (['"])(.+?)\2(?: for (.+))?$/i;
const LEGACY_SAVINGS_DESCRIPTION = /^(Deposit to|Withdrawal from|Net Interest Paid to) '[^']+'(?: for .+)?$/;

const CASH_TYPES = new Set(["Transfer", "Card Payment", "Topup", "Exchange", "Card Refund", "ATM", "CARD_CREDIT", "Interest"]);
const TRADING_TYPES = new Set(["DIVIDEND", "CUSTODY FEE", "CASH TOP-UP", "BUY - MARKET", "CASH WITHDRAWAL", "SELL - MARKET", "STOCK SPLIT", "DIVIDEND TAX (CORRECTION)", "CUSTODY FEE REVERSAL", "TRANSFER FROM REVOLUT TRADING LTD TO REVOLUT SECURITIES EUROPE UAB", "TRANSFER FROM REVOLUT BANK UAB TO REVOLUT SECURITIES EUROPE UAB"]);
const PORTFOLIO_TYPES = new Set(["BUY", "SELL", "INTEREST_PAYMENT", "CARD_TRANSACTION", "CUSTOMER_INBOUND", "TAX_OPTIMIZATION", "MIGRATION", "TRANSFER_INBOUND", "TRANSFER_INSTANT_OUTBOUND", "STOCKPERK", "CUSTOMER_INPAYMENT", "TRANSFER_INSTANT_INBOUND"]);
const SPARKASSE_FEE_TYPES = new Set(["GEBUEHREN", "KOMMISSION AUF UEBERWEISUNGEN", "KOMM. ECHTZEITUEBERWEISUNG"]);
const SPARKASSE_TAX_TYPES = new Set(["STEMPELSTEUER"]);
const SPARKASSE_SPEND_TYPES = new Set(["LASTSCHRIFT", "BEZAHLUNG EU LAENDER"]);
const SPARKASSE_INCOME_TYPES = new Set(["BEZUEGE", "AUSGANGSBELEG"]);
const SPARKASSE_TRANSFER_TYPE_SET = new Set<string>(SPARKASSE_TRANSFER_TYPES);
const SPARKASSE_TRANSACTION_TYPES = new Set([...SPARKASSE_FEE_TYPES, ...SPARKASSE_TAX_TYPES, ...SPARKASSE_SPEND_TYPES, ...SPARKASSE_INCOME_TYPES, ...SPARKASSE_TRANSFER_TYPES]);

export type MoneyImportFormat = typeof REVOLUT_CASH_FORMAT | typeof REVOLUT_SAVINGS_FORMAT | typeof REVOLUT_TRADING_FORMAT | typeof PORTFOLIO_TRANSACTION_FORMAT | typeof MONEY_BALANCE_SNAPSHOT_FORMAT | typeof SPARKASSE_CASH_FORMAT;
export type MoneyProvider = "revolut" | "portfolio_export" | "manual" | "sparkasse";
export type MoneyAccountRole = "cash" | "investment";
export type MoneyTransactionStatus = "completed" | "reverted";
export type MoneyFlowKind = "spend" | "income" | "refund" | "transfer" | "trade" | "investment_income" | "fee" | "tax" | "balance_adjustment";
export type MoneyInvestmentEventKind = "buy" | "sell" | "dividend" | "fee" | "tax" | "split" | "cash_transfer" | "position_transfer" | "delivery";

export type MoneyLedgerTransaction = Readonly<{
  sourceKey: string;
  tradingMatchKey?: string;
  savingsOccurrence?: number;
  sourceRow: number;
  provider: MoneyProvider;
  accountRole: MoneyAccountRole;
  accountExternalRef: string;
  accountName: string;
  occurredAt: string;
  completedAt?: string;
  localDate: string;
  description: string;
  amountMinor: number;
  feeMinor: number;
  taxMinor: number;
  baseAmountMinor?: number;
  baseFeeMinor?: number;
  baseTaxMinor?: number;
  baseCurrency?: "EUR";
  balanceAfterMinor?: number;
  currency: string;
  status: MoneyTransactionStatus;
  sourceType: string;
  mcc?: string;
  flowKind: MoneyFlowKind;
  category: MoneyCategory;
}>;

export type MoneyInvestmentEventInput = Readonly<{
  transactionSourceKey: string;
  eventKind: MoneyInvestmentEventKind;
  symbol?: string;
  name?: string;
  assetClass?: string;
  quantity?: string;
  unitPrice?: string;
  priceCurrency?: string;
  fxRate?: string;
}>;

export type MoneyBalanceSnapshotInput = Readonly<{
  accountExternalRef: string;
  date: string;
  observedAt: string;
  sourceRow: number;
  valueMinor: number;
  currency: string;
}>;

export type MoneyImportAccountPreview = Readonly<{
  externalRef: string;
  name: string;
  product: string;
  currency: string;
  rowCount: number;
  completedCount: number;
  revertedCount: number;
  endingBalanceMinor?: number;
  reconciliationMismatchCount: number;
}>;

export type ParsedMoneyImport = Readonly<{
  format: MoneyImportFormat;
  digest: string;
  rowCount: number;
  dateRange: Readonly<{ from: string; to: string }>;
  accounts: readonly MoneyImportAccountPreview[];
  transactions: readonly MoneyLedgerTransaction[];
  investmentEvents: readonly MoneyInvestmentEventInput[];
  balanceSnapshots: readonly MoneyBalanceSnapshotInput[];
  warnings: readonly string[];
}>;

export type MoneyImportPreview = Readonly<{
  format: MoneyImportFormat;
  digest: string;
  filename: string;
  bytes: number;
  rowCount: number;
  duplicateCount: number;
  investmentEventCount: number;
  dateRange: Readonly<{ from: string; to: string }>;
  accounts: readonly MoneyImportAccountPreview[];
  warnings: readonly string[];
}>;

export class MoneyImportValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "MoneyImportValidationError"; this.code = code; }
}

/** Detects and parses one of the supported private export formats. */
export function parseMoneyImport(bytes: Uint8Array): ParsedMoneyImport {
  if (bytes.byteLength === 0) throw invalid("empty_file", "The selected file is empty.");
  if (bytes.byteLength > MONEY_IMPORT_MAX_BYTES) throw invalid("file_too_large", "Money imports must be 10 MB or smaller.");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const workbook = isZip(bytes);
  const parsed = statementRows(bytes, workbook);
  if (parsed[2]?.[0] === "Auszug") {
    try { return parseSparkasse(parsed, digest); }
    catch (error) {
      if (error instanceof SparkasseStatementError || error instanceof MoneyWorkbookError) throw invalid("invalid_sparkasse_statement", error.message);
      throw error;
    }
  }
  const [headers, ...dataRows] = parsed.filter((row) => row.some((value) => value.trim()));
  if (!headers) throw invalid("empty_statement", "The statement contains no rows.");
  if (!dataRows.length) throw invalid("empty_statement", "The statement contains no transactions.");
  if (dataRows.length > MONEY_IMPORT_MAX_ROWS) throw invalid("too_many_rows", `Money imports may contain at most ${MONEY_IMPORT_MAX_ROWS.toLocaleString("en-GB")} rows.`);
  const normalizedRows = workbook ? normalizeWorkbookDates(headers, dataRows) : dataRows;
  if (sameStrings(headers, CASH_HEADERS)) return parseCash(normalizedRows, digest);
  if (sameStrings(headers, SAVINGS_HEADERS) || sameStrings(headers, SAVINGS_US_HEADERS)) return parseSavings(normalizedRows, digest);
  if (sameStrings(headers, TRADING_HEADERS)) return parseTrading(normalizedRows, digest);
  if (sameStrings(headers, PORTFOLIO_HEADERS)) return parsePortfolio(normalizedRows, digest);
  if (sameStrings(headers, BALANCE_HEADERS)) return parseBalances(normalizedRows, digest);
  throw invalid("unsupported_format", "This file does not match a supported money export format.");
}

function statementRows(bytes: Uint8Array, workbook: boolean) {
  if (workbook) {
    try { return parseMoneyWorkbook(bytes); }
    catch (error) {
      if (error instanceof MoneyWorkbookError) throw invalid("invalid_workbook", error.message);
      throw error;
    }
  }
  const source = decode(bytes);
  const firstLine = source.replace(/^\uFEFF/, "").split(/\r?\n/).find((line) => line.trim()) ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : firstLine.includes(";") ? ";" : ",";
  const parsed = rows(source, delimiter);
  while (parsed.length && parsed.at(-1)!.every((value) => !value.trim())) parsed.pop();
  return parsed;
}

function normalizeWorkbookDates(headers: readonly string[], dataRows: string[][]) {
  const trading = sameStrings(headers, TRADING_HEADERS);
  return dataRows.map((row) => row.map((value, index) => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/.test(value)) return value;
    const header = headers[index];
    if (header === "Started Date" || header === "Completed Date") return value.replace("T", " ").slice(0, 19);
    if (header === "date" || (header === "Date" && !trading)) return value.slice(0, 10);
    return value;
  }));
}

function parseSparkasse(rows: string[][], digest: string): ParsedMoneyImport {
  const workbook = parseSparkasseStatement(rows);
  if (workbook.transactions.length > MONEY_IMPORT_MAX_ROWS) throw invalid("too_many_rows", `Money imports may contain at most ${MONEY_IMPORT_MAX_ROWS.toLocaleString("en-GB")} rows.`);
  const iban = workbook.iban.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) throw invalid("invalid_account", "The Sparkasse workbook contains an invalid IBAN.");
  const openingBalanceMinor = parseMinorUnits(workbook.openingBalance, 13, "Anfangssaldo");
  const closingBalanceMinor = parseMinorUnits(workbook.closingBalance, 14, "Endsaldo");
  const accountExternalRef = `sparkasse:cash:${fingerprint([iban]).slice(0, 24)}:EUR`;
  const accountName = `Sparkasse · ${iban.slice(-4)}`;
  assertIndexedIdentity(accountExternalRef, 6, "Account");
  const occurrences = new Map<string, number>();
  let balanceAfterMinor = openingBalanceMinor;
  const transactions = [...workbook.transactions].reverse().map((row): MoneyLedgerTransaction => {
    const rawAmountMinor = parseMinorUnits(row.amount, row.sourceRow, "Betrag EUR");
    const rawDescription = row.description.trim();
    if (!rawDescription) throw invalid("invalid_description", `Row ${row.sourceRow} has no Beschreibung.`);
    const sourceType = rawDescription.split(/\r?\n/, 1)[0]!.trim().toUpperCase();
    if (!SPARKASSE_TRANSACTION_TYPES.has(sourceType)) throw invalid("unsupported_transaction_type", `Row ${row.sourceRow} contains unsupported Sparkasse transaction type ${JSON.stringify(sourceType)}.`);
    const identity = [row.bookingDate, row.valueDate, rawDescription, row.amount];
    const identityKey = JSON.stringify(identity);
    const occurrence = occurrences.get(identityKey) ?? 0;
    occurrences.set(identityKey, occurrence + 1);
    const feeMinor = SPARKASSE_FEE_TYPES.has(sourceType) ? -rawAmountMinor : 0;
    const taxMinor = SPARKASSE_TAX_TYPES.has(sourceType) ? -rawAmountMinor : 0;
    const amountMinor = feeMinor || taxMinor ? 0 : rawAmountMinor;
    balanceAfterMinor += rawAmountMinor;
    const occurredAt = `${row.bookingDate}T12:00:00.000Z`;
    const completedAt = `${row.valueDate}T12:00:00.000Z`;
    const description = sanitizeDescription(rawDescription);
    const flowKind = sparkasseFlow(sourceType, rawAmountMinor, rawDescription, workbook.accountHolder);
    return {
      sourceKey: fingerprint([SPARKASSE_CASH_FORMAT, iban, ...identity, String(occurrence)]), sourceRow: row.sourceRow,
      provider: "sparkasse", accountRole: "cash", accountExternalRef, accountName, occurredAt, completedAt,
      localDate: row.bookingDate, description, amountMinor, feeMinor, taxMinor, baseAmountMinor: amountMinor,
      baseFeeMinor: feeMinor, baseTaxMinor: taxMinor, baseCurrency: "EUR", balanceAfterMinor, currency: "EUR",
      status: "completed", sourceType, flowKind,
      category: inferMoneyCategory(flowKind)
    };
  });
  if (balanceAfterMinor !== closingBalanceMinor) {
    throw invalid("sparkasse_balance_mismatch", "The Sparkasse transactions do not reconcile with the workbook closing balance.");
  }
  const accounts = accountPreviews(transactions);
  return result(SPARKASSE_CASH_FORMAT, digest, transactions, [], buildBalanceSnapshots(transactions, true), accounts, []);
}

function parseCash(dataRows: string[][], digest: string): ParsedMoneyImport {
  const transactions: MoneyLedgerTransaction[] = [];
  const occurrences = new Map<string, number>();
  let pending = 0;
  for (const [index, row] of dataRows.entries()) {
    const sourceRow = index + 2;
    assertColumns(row, CASH_HEADERS.length, sourceRow);
    if (row[8] === "PENDING") { pending += 1; continue; }
    const transaction = cashRow(row, sourceRow);
    // A statement lists each movement once, so an equal line is another movement.
    const occurrence = (occurrences.get(transaction.sourceKey) ?? 0) + 1;
    occurrences.set(transaction.sourceKey, occurrence);
    transactions.push(occurrence === 1 ? transaction : { ...transaction, sourceKey: fingerprint([transaction.sourceKey, String(occurrence)]) });
  }
  if (!transactions.length) throw invalid("empty_statement", "The statement has no completed or reverted transactions. Pending transactions are not imported.");
  const accounts = accountPreviews(transactions);
  const warnings = accounts.some((account) => account.reconciliationMismatchCount) ? ["One or more running balances do not reconcile. Review the account summary before importing."] : [];
  if (pending) warnings.unshift(`${pending} pending transaction${pending === 1 ? " was" : "s were"} skipped. Import a new statement after ${pending === 1 ? "it completes" : "they complete"}.`);
  return result(REVOLUT_CASH_FORMAT, digest, transactions, [], buildBalanceSnapshots(transactions), accounts, warnings);
}

function parseSavings(dataRows: string[][], digest: string): ParsedMoneyImport {
  const occurrences = new Map<string, number>();
  const transactions = dataRows.map((row, index) => {
    const transaction = savingsRow(row, index + 2);
    const identity = revolutSavingsSourceKeys(transaction).sort()[0] ?? transaction.sourceKey;
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return occurrence === 1 ? transaction : {
      ...transaction, savingsOccurrence: occurrence, sourceKey: savingsKey(transaction.sourceKey, occurrence)
    };
  });
  const accounts = accountPreviews(transactions);
  return result(REVOLUT_SAVINGS_FORMAT, digest, transactions, [], buildBalanceSnapshots(transactions, true), accounts,
    accounts.some((account) => account.reconciliationMismatchCount) ? ["One or more running balances do not reconcile. Review the account summary before importing."] : []);
}

function savingsRow(row: string[], sourceRow: number): MoneyLedgerTransaction {
  assertColumns(row, SAVINGS_HEADERS.length, sourceRow);
  const [rawDate, rawDescription, rate, moneyIn, moneyOut, balance] = row;
  const localDate = savingsDate(rawDate, sourceRow);
  const description = sanitizeDescription(rawDescription ?? "");
  const match = SAVINGS_DESCRIPTION.exec(description);
  if (!match) throw invalid("unsupported_transaction_type", `Row ${sourceRow} contains an unsupported savings transaction description.`);
  const product = match[3]!;
  assertIndexedIdentity(product, sourceRow, "Product");
  const interest = match[1]!.toLowerCase() === "net interest paid to";
  const withdrawal = match[1]!.toLowerCase() === "withdrawal from";
  if ((moneyIn !== "" && moneyOut !== "") || (moneyIn === "" && moneyOut === "") || (withdrawal ? moneyOut === "" : moneyIn === "")) throw invalid("invalid_amount", `Row ${sourceRow} must have money in or money out matching its savings transaction.`);
  if (rate && !/^(?:\d+(?:\.\d+)?%|\d+(?:\.\d+)?)$/.test(rate)) throw invalid("invalid_interest_rate", `Row ${sourceRow} has an invalid Gross Interest Rate Earned.`);
  const amountMinor = savingsAmount(withdrawal ? moneyOut : moneyIn, sourceRow, withdrawal ? "Money out" : "Money in") * (withdrawal ? -1 : 1);
  const balanceAfterMinor = savingsAmount(balance, sourceRow, "Balance");
  const sourceAccountRef = `revolut:cash:${product.toLocaleLowerCase("en-GB")}:EUR`;
  const accountExternalRef = product === "Instant Access Savings" ? "revolut:cash:deposit:EUR" : sourceAccountRef;
  const occurredAt = `${localDate}T12:00:00.000Z`;
  const sourceType = interest ? "Interest" : withdrawal ? "Withdrawal" : "Deposit";
  const flowKind = interest ? "investment_income" : "transfer";
  const identityDescription = LEGACY_SAVINGS_DESCRIPTION.test(description) ? description : canonicalSavingsDescription(match, localDate);
  return {
    sourceKey: fingerprint([REVOLUT_SAVINGS_FORMAT, sourceAccountRef, localDate, identityDescription, String(amountMinor), String(balanceAfterMinor)]),
    sourceRow, provider: "revolut", accountRole: "cash", accountExternalRef, accountName: `Revolut ${product}`,
    occurredAt, completedAt: occurredAt, localDate, description, amountMinor, feeMinor: 0, taxMinor: 0,
    baseAmountMinor: amountMinor, baseFeeMinor: 0, baseTaxMinor: 0, baseCurrency: "EUR", balanceAfterMinor,
    currency: "EUR", status: "completed", sourceType, flowKind, category: inferMoneyCategory(flowKind)
  };
}

function canonicalSavingsDescription(match: RegExpExecArray, localDate: string) {
  const action = match[1]!.toLowerCase();
  const prefix = action === "net interest paid to" ? "Net Interest Paid to" : action === "withdrawal from" ? "Withdrawal from" : "Deposit to";
  let date = match[4];
  const usDate = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4})$/.exec(date ?? "");
  if (usDate) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const iso = `${usDate[3]}-${String(months.indexOf(usDate[1]!) + 1).padStart(2, "0")}-${usDate[2]!.padStart(2, "0")}`;
    if (iso === localDate) date = `${Number(usDate[2])} ${usDate[1]} ${usDate[3]}`;
  }
  return `${prefix} '${match[3]}'${date ? ` for ${date}` : ""}`;
}

function savingsKey(key: string, occurrence = 1) {
  return occurrence === 1 ? key : fingerprint([key, String(occurrence)]);
}

export function revolutSavingsSourceKeys(transaction: MoneyLedgerTransaction): string[] {
  const match = SAVINGS_DESCRIPTION.exec(transaction.description);
  if (transaction.provider !== "revolut" || !match || transaction.balanceAfterMinor === undefined) return [];
  const sourceAccountRef = `revolut:cash:${match[3]!.toLocaleLowerCase("en-GB")}:EUR`;
  const canonical = canonicalSavingsDescription(match, transaction.localDate);
  const alternate = canonical.replace(/( for \d{1,2} )Sep(t?)( \d{4})$/, (_, start: string, t: string, end: string) => `${start}Sep${t ? "" : "t"}${end}`);
  const keys = [...new Set([transaction.description, canonical, alternate].map((description) => fingerprint([
    REVOLUT_SAVINGS_FORMAT, sourceAccountRef, transaction.localDate, description, String(transaction.amountMinor), String(transaction.balanceAfterMinor)
  ])))];
  const candidates = keys.map((key) => savingsKey(key, transaction.savingsOccurrence));
  return candidates.includes(transaction.sourceKey) ? candidates : [];
}

function savingsDate(value: string | undefined, sourceRow: number) {
  const match = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec) (\d{4})$/.exec(value ?? "");
  if (!match) return normalizedDate(value, sourceRow);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return normalizedDate(`${match[3]}-${String(months.indexOf(match[2]!.slice(0, 3)) + 1).padStart(2, "0")}-${match[1]!.padStart(2, "0")}`, sourceRow);
}

function savingsAmount(value: string | undefined, sourceRow: number, field: string) {
  const normalized = (value ?? "").replace(/^â\u0082¬/, "€");
  const match = /^(?:€|EUR\s+)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/.exec(normalized);
  if (!match) throw invalid("invalid_amount", `Row ${sourceRow} has an invalid EUR ${field}.`);
  return parseMinorUnits(match[1]!.replaceAll(",", ""), sourceRow, field);
}

function cashRow(row: string[], sourceRow: number): MoneyLedgerTransaction {
  const [type, product, started, completed, rawDescription, amount, fee, currency, state, balance] = row;
  if (!type || !CASH_TYPES.has(type)) throw invalid("unsupported_transaction_type", `Row ${sourceRow} contains unsupported transaction type ${JSON.stringify(type ?? "")}.`);
  if (!product?.trim()) throw invalid("invalid_product", `Row ${sourceRow} has no product.`);
  assertIndexedIdentity(product.trim(), sourceRow, "Product");
  assertCurrency(currency, sourceRow);
  assertEuro(currency, sourceRow);
  if (state !== "COMPLETED" && state !== "REVERTED") throw invalid("unsupported_state", `Row ${sourceRow} contains unsupported state ${JSON.stringify(state ?? "")}.`);
  const occurredAt = parseBerlinTimestamp(started, sourceRow, "Started Date");
  const completedAt = completed ? parseBerlinTimestamp(completed, sourceRow, "Completed Date") : undefined;
  const amountMinor = parseMinorUnits(amount, sourceRow, "Amount");
  const feeMinor = Math.abs(parseMinorUnits(fee, sourceRow, "Fee"));
  const balanceAfterMinor = balance ? parseMinorUnits(balance, sourceRow, "Balance") : undefined;
  const description = sanitizeDescription(rawDescription ?? "");
  const flowKind = cashFlow(type, amountMinor, description);
  const transaction = {
    sourceRow, provider: "revolut", accountRole: "cash",
    accountExternalRef: `revolut:cash:${product.trim().toLocaleLowerCase("en-GB")}:${currency}`,
    accountName: product.trim() === "Deposit" ? "Revolut Instant Access Savings" : `Revolut ${product.trim()}${currency === "EUR" ? "" : ` · ${currency}`}`,
    occurredAt: occurredAt.toISOString(), ...(completedAt ? { completedAt: completedAt.toISOString() } : {}),
    localDate: (completed || started)!.slice(0, 10), description, amountMinor, feeMinor, taxMinor: 0,
    ...(currency === "EUR" ? { baseAmountMinor: amountMinor, baseFeeMinor: feeMinor, baseTaxMinor: 0, baseCurrency: "EUR" as const } : {}),
    ...(balanceAfterMinor === undefined ? {} : { balanceAfterMinor }), currency: currency!,
    status: state === "COMPLETED" ? "completed" : "reverted", sourceType: type,
    flowKind, category: inferMoneyCategory(flowKind)
  } satisfies Omit<MoneyLedgerTransaction, "sourceKey">;
  return { ...transaction, sourceKey: revolutCashSourceKey(transaction) };
}

/** Uses parsed values so CSV and Excel formatting cannot create another transaction. */
export function revolutCashSourceKey(transaction: Pick<MoneyLedgerTransaction, "accountExternalRef" | "sourceType" | "occurredAt" | "completedAt" | "description" | "amountMinor" | "feeMinor" | "currency" | "status" | "balanceAfterMinor">) {
  return fingerprint([REVOLUT_CASH_FORMAT, transaction.accountExternalRef, transaction.sourceType,
    transaction.occurredAt, transaction.completedAt ?? "", transaction.description,
    String(transaction.amountMinor), String(transaction.feeMinor), transaction.currency, transaction.status,
    transaction.balanceAfterMinor === undefined ? "" : String(transaction.balanceAfterMinor)]);
}

export function revolutTradingMatchKey(occurredAt: string, type: string, amountMinor: number, currency: string,
  symbol: string | null, quantity: string | null, unitPrice: string | null, priceCurrency: string | null, fxRate: string | null) {
  const numeric = (value: string | null) => value?.replace(/^(-?)0+(?=\d)/, "$1").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") ?? "";
  return fingerprint([REVOLUT_TRADING_FORMAT, occurredAt, type, String(amountMinor), currency, symbol ?? "",
    numeric(quantity), numeric(unitPrice), priceCurrency ?? "", numeric(fxRate)]);
}

function parseTrading(dataRows: string[][], digest: string): ParsedMoneyImport {
  const transactions: MoneyLedgerTransaction[] = [];
  const investmentEvents: MoneyInvestmentEventInput[] = [];
  for (const [index, row] of dataRows.entries()) {
    const sourceRow = index + 2;
    assertColumns(row, TRADING_HEADERS.length, sourceRow);
    const [date, ticker, type, quantity, priceText, totalText, currency, fxRate] = row;
    if (!type || !TRADING_TYPES.has(type)) throw invalid("unsupported_transaction_type", `Row ${sourceRow} contains unsupported transaction type ${JSON.stringify(type ?? "")}.`);
    assertCurrency(currency, sourceRow);
    if (ticker) assertIndexedIdentity(ticker, sourceRow, "Ticker");
    const occurredAt = parseIsoTimestamp(date, sourceRow, "Date");
    const total = parseCurrencyAmount(totalText, currency!, sourceRow, "Total Amount");
    const price = parseOptionalCurrencyAmount(priceText, currency!, sourceRow, "Price per share");
    const eventKind = tradingEventKind(type);
    const amountMinor = tradingSignedAmount(type, total);
    if (currency !== "EUR" && !fxRate) throw invalid("missing_fx_rate", `Row ${sourceRow} requires an FX Rate.`);
    const baseAmountMinor = currency === "EUR" ? amountMinor : convertToEuroMinor(amountMinor, fxRate!, sourceRow);
    const feeMinor = type.includes("FEE") ? -total : 0;
    const taxMinor = type.includes("TAX") ? -total : 0;
    const flowKind = tradingFlow(type);
    const shares = quantity ? investmentQuantity(eventKind, quantity, sourceRow, "Quantity") : null;
    const rate = fxRate ? positiveDecimal(fxRate, sourceRow, "FX Rate") : null;
    const sourceKey = fingerprint([REVOLUT_TRADING_FORMAT, ...row]);
    const tradingMatchKey = revolutTradingMatchKey(occurredAt.toISOString(), type, amountMinor, currency!,
      ticker || null, shares, price?.amount ?? null, price?.currency ?? null, rate);
    transactions.push({
      sourceKey, tradingMatchKey, sourceRow, provider: "revolut", accountRole: "investment", accountExternalRef: "revolut:investment:trading",
      accountName: "Revolut Trading", occurredAt: occurredAt.toISOString(), completedAt: occurredAt.toISOString(),
      localDate: occurredAt.toISOString().slice(0, 10), description: sanitizeDescription([type, ticker].filter(Boolean).join(" · ")),
      amountMinor, feeMinor, taxMinor, baseAmountMinor,
      baseFeeMinor: currency === "EUR" ? feeMinor : convertToEuroMinor(feeMinor, fxRate!, sourceRow),
      baseTaxMinor: currency === "EUR" ? taxMinor : convertToEuroMinor(taxMinor, fxRate!, sourceRow), baseCurrency: "EUR",
      currency: currency!, status: "completed", sourceType: type, flowKind, category: flowKind === "transfer" ? "transfer" : type.includes("FEE") ? "fees" : type.includes("TAX") ? "taxes" : "investments"
    });
    investmentEvents.push({
      transactionSourceKey: sourceKey, eventKind, ...(ticker ? { symbol: ticker } : {}),
      ...(shares ? { quantity: shares } : {}),
      ...(price ? { unitPrice: price.amount, priceCurrency: price.currency } : {}),
      ...(rate ? { fxRate: rate } : {})
    });
  }
  return result(REVOLUT_TRADING_FORMAT, digest, transactions, investmentEvents, [], accountPreviews(transactions), []);
}

function parsePortfolio(dataRows: string[][], digest: string): ParsedMoneyImport {
  const transactions: MoneyLedgerTransaction[] = [];
  const investmentEvents: MoneyInvestmentEventInput[] = [];
  for (const [index, row] of dataRows.entries()) {
    const sourceRow = index + 2;
    assertColumns(row, PORTFOLIO_HEADERS.length, sourceRow);
    const [timestamp, date, accountType, sourceCategory, type, assetClass, name, symbol, shares, price, amount, fee, tax, currency, , , fxRate, rawDescription, transactionId, counterpartyName, , , mcc] = row;
    if (!type || !PORTFOLIO_TYPES.has(type)) throw invalid("unsupported_transaction_type", `Row ${sourceRow} contains unsupported transaction type ${JSON.stringify(type ?? "")}.`);
    if (!accountType) throw invalid("invalid_product", `Row ${sourceRow} has no account type.`);
    assertIndexedIdentity(accountType, sourceRow, "account_type");
    if (symbol) assertIndexedIdentity(symbol, sourceRow, "symbol");
    assertCurrency(currency, sourceRow);
    assertEuro(currency, sourceRow);
    const occurredAt = parseIsoTimestamp(timestamp, sourceRow, "datetime");
    if (date !== occurredAt.toISOString().slice(0, 10)) throw invalid("invalid_date", `Row ${sourceRow} has inconsistent date fields.`);
    const amountMinor = !amount && type === "MIGRATION" ? 0 : parseMinorUnits(amount, sourceRow, "amount");
    // Source costs are negative and corrections positive. Store costs as positive,
    // which preserves correction signs instead of turning refunds into extra cost.
    const feeMinor = fee ? -parseMinorUnits(fee, sourceRow, "fee") : 0;
    const taxMinor = tax ? -parseMinorUnits(tax, sourceRow, "tax") : 0;
    const sourceKey = transactionId?.trim() ? fingerprint([PORTFOLIO_TRANSACTION_FORMAT, transactionId.trim()]) : fingerprint([PORTFOLIO_TRANSACTION_FORMAT, ...row.slice(0, 19)]);
    const role: MoneyAccountRole = sourceCategory === "TRADING" || sourceCategory === "DELIVERY" ? "investment" : "cash";
    const description = sanitizeDescription(rawDescription || counterpartyName || [type, name, symbol].filter(Boolean).join(" · "));
    const flowKind = portfolioFlow(type, amountMinor);
    transactions.push({
      sourceKey, sourceRow, provider: "portfolio_export", accountRole: role,
      accountExternalRef: `portfolio:${accountType.toLocaleLowerCase("en-GB")}:${role}`,
      accountName: `Trade Republic ${role === "investment" ? "Investments" : "Cash"}`, occurredAt: occurredAt.toISOString(), completedAt: occurredAt.toISOString(),
      localDate: date!, description, amountMinor, feeMinor, taxMinor, baseAmountMinor: amountMinor, baseFeeMinor: feeMinor, baseTaxMinor: taxMinor, baseCurrency: "EUR", currency: currency!, status: "completed", sourceType: type,
      ...(mcc?.trim() ? { mcc: mcc.trim() } : {}), flowKind, category: sourceCategory === "TRADING" || sourceCategory === "DELIVERY" ? "investments" : flowKind === "transfer" ? "transfer" : type === "INTEREST_PAYMENT" ? "income" : flowKind === "tax" ? "taxes" : flowKind === "balance_adjustment" ? "adjustment" : "uncategorized"
    });
    const eventKind = portfolioEventKind(type, sourceCategory);
    if (eventKind) investmentEvents.push({
      transactionSourceKey: sourceKey, eventKind, ...(symbol ? { symbol } : {}), ...(name ? { name } : {}), ...(assetClass ? { assetClass } : {}),
      ...(shares ? { quantity: investmentQuantity(eventKind, shares, sourceRow, "shares") } : {}), ...(price ? { unitPrice: decimal(price, sourceRow, "price"), priceCurrency: currency! } : {}),
      ...(fxRate ? { fxRate: positiveDecimal(fxRate, sourceRow, "fx_rate") } : {})
    });
  }
  return result(PORTFOLIO_TRANSACTION_FORMAT, digest, transactions, investmentEvents, [], accountPreviews(transactions), []);
}

function parseBalances(dataRows: string[][], digest: string): ParsedMoneyImport {
  const transactions: MoneyLedgerTransaction[] = [];
  const balanceSnapshots: MoneyBalanceSnapshotInput[] = [];
  const keys = new Map<string, number>();
  for (const [index, row] of dataRows.entries()) {
    const sourceRow = index + 2;
    assertColumns(row, BALANCE_HEADERS.length, sourceRow);
    const [rawDate, rawAccount, rawValue, role, currency] = row;
    const date = normalizedDate(rawDate, sourceRow);
    const accountName = rawAccount?.trim();
    if (!accountName || accountName.length > 100) throw invalid("invalid_account", `Row ${sourceRow} has an invalid Account.`);
    if (role !== "cash" && role !== "investment") throw invalid("invalid_role", `Row ${sourceRow} has an invalid Role.`);
    assertCurrency(currency, sourceRow);
    assertEuro(currency, sourceRow);
    const valueMinor = parseMinorUnits(rawValue, sourceRow, "Value");
    const occurredAt = `${date}T12:00:00.000Z`;
    const accountExternalRef = `manual:${accountName.toLocaleLowerCase("en-GB")}:${role}:${currency}`;
    const snapshotKey = `${accountExternalRef}:${date}`;
    const duplicateRow = keys.get(snapshotKey);
    if (duplicateRow !== undefined) throw invalid("duplicate_balance_snapshot", `Row ${sourceRow} duplicates the account and date from row ${duplicateRow}.`);
    keys.set(snapshotKey, sourceRow);
    const sourceKey = fingerprint([MONEY_BALANCE_SNAPSHOT_FORMAT, date, accountName, rawValue!, role, currency!]);
    transactions.push({ sourceKey, sourceRow, provider: "manual", accountRole: role, accountExternalRef, accountName,
      occurredAt, completedAt: occurredAt, localDate: date, description: "Imported balance snapshot", amountMinor: 0,
      feeMinor: 0, taxMinor: 0, ...(currency === "EUR" ? { baseAmountMinor: 0, baseFeeMinor: 0, baseTaxMinor: 0, baseCurrency: "EUR" as const } : {}),
      balanceAfterMinor: valueMinor, currency, status: "completed", sourceType: "Balance snapshot", flowKind: "balance_adjustment", category: "adjustment" });
    balanceSnapshots.push({ accountExternalRef, date, observedAt: occurredAt, sourceRow, valueMinor, currency });
  }
  return result(MONEY_BALANCE_SNAPSHOT_FORMAT, digest, transactions, [], balanceSnapshots, accountPreviews(transactions), []);
}

function result(format: MoneyImportFormat, digest: string, transactions: MoneyLedgerTransaction[], investmentEvents: MoneyInvestmentEventInput[], balanceSnapshots: MoneyBalanceSnapshotInput[], accounts: MoneyImportAccountPreview[], warnings: string[]): ParsedMoneyImport {
  const dates = transactions.map((item) => item.localDate).sort();
  const duplicateCount = transactions.length - new Set(transactions.map((item) => item.sourceKey)).size;
  const duplicateWarning = duplicateCount > 0 ? `${duplicateCount} duplicate source row${duplicateCount === 1 ? "" : "s"} will be skipped during import.` : undefined;
  return { format, digest, rowCount: transactions.length, dateRange: { from: dates[0]!, to: dates.at(-1)! }, accounts, transactions, investmentEvents, balanceSnapshots,
    warnings: duplicateWarning ? [...warnings, duplicateWarning] : warnings };
}

function accountPreviews(transactions: readonly MoneyLedgerTransaction[]): MoneyImportAccountPreview[] {
  const grouped = new Map<string, MoneyLedgerTransaction[]>();
  for (const transaction of transactions) {
    const rows = grouped.get(transaction.accountExternalRef) ?? [];
    rows.push(transaction);
    grouped.set(transaction.accountExternalRef, rows);
  }
  return [...grouped.entries()].map(([externalRef, accountRows]) => {
    const latest = accountRows.findLast((row) => row.status === "completed" && row.balanceAfterMinor !== undefined);
    return { externalRef, name: accountRows[0]!.accountName, product: accountRows[0]!.accountRole, currency: accountRows[0]!.accountRole === "investment" ? "EUR" : accountRows[0]!.currency,
      rowCount: accountRows.length, completedCount: accountRows.filter((row) => row.status === "completed").length,
      revertedCount: accountRows.filter((row) => row.status === "reverted").length,
      ...(latest?.balanceAfterMinor === undefined ? {} : { endingBalanceMinor: latest.balanceAfterMinor }), reconciliationMismatchCount: reconciliationMismatches(accountRows) };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function reconciliationMismatches(rows: readonly MoneyLedgerTransaction[]) {
  let previous: number | undefined; let mismatches = 0;
  for (const row of rows) {
    if (row.status !== "completed" || row.balanceAfterMinor === undefined) continue;
    if (row.flowKind === "balance_adjustment") { previous = row.balanceAfterMinor; continue; }
    if (previous !== undefined && previous + row.amountMinor - row.feeMinor - row.taxMinor !== row.balanceAfterMinor) mismatches += 1;
    previous = row.balanceAfterMinor;
  }
  return mismatches;
}

function buildBalanceSnapshots(transactions: readonly MoneyLedgerTransaction[], sourceSequenceIsChronological = false) {
  const latest = new Map<string, MoneyBalanceSnapshotInput>();
  for (const row of transactions) {
    if (row.status !== "completed" || row.balanceAfterMinor === undefined) continue;
    const key = `${row.accountExternalRef}:${row.localDate}`;
    const candidate = { accountExternalRef: row.accountExternalRef, date: row.localDate, observedAt: row.completedAt ?? row.occurredAt, sourceRow: row.sourceRow, valueMinor: row.balanceAfterMinor, currency: row.currency };
    const current = latest.get(key);
    if (sourceSequenceIsChronological || !current || current.observedAt < candidate.observedAt || (current.observedAt === candidate.observedAt && current.sourceRow < candidate.sourceRow)) latest.set(key, candidate);
  }
  return [...latest.values()].sort((a, b) => a.date.localeCompare(b.date) || a.accountExternalRef.localeCompare(b.accountExternalRef));
}

function cashFlow(type: string, amount: number, description: string): MoneyFlowKind {
  if (/^(closing transaction|balance migration to another region or legal entity)$/i.test(description.trim())) return "balance_adjustment";
  if (type === "Card Payment" && /^hype$/i.test(description.trim())) return "transfer";
  if (type === "Card Payment" || type === "ATM") return amount < 0 ? "spend" : "refund";
  if (type === "Card Refund" || type === "CARD_CREDIT") return "refund";
  if (type === "Interest") return "investment_income";
  return "transfer";
}
/** The category a flow kind implies. Spending and refunds start uncategorized; category rules decide them. */
export function inferMoneyCategory(flowKind: MoneyFlowKind): MoneyCategory {
  if (flowKind === "transfer") return "transfer";
  if (flowKind === "balance_adjustment") return "adjustment";
  if (flowKind === "investment_income" || flowKind === "income") return "income";
  if (flowKind === "fee") return "fees";
  if (flowKind === "tax") return "taxes";
  if (flowKind === "trade") return "investments";
  return "uncategorized";
}
function tradingFlow(type: string): MoneyFlowKind { return type.includes("BUY") || type.includes("SELL") || type === "STOCK SPLIT" || type.startsWith("POSITION TRANSFER") ? "trade" : type === "DIVIDEND" ? "investment_income" : type.includes("FEE") ? "fee" : type.includes("TAX") ? "tax" : "transfer"; }
function tradingEventKind(type: string): MoneyInvestmentEventKind { return type.includes("BUY") ? "buy" : type.includes("SELL") ? "sell" : type === "DIVIDEND" ? "dividend" : type.includes("FEE") ? "fee" : type.includes("TAX") ? "tax" : type === "STOCK SPLIT" ? "split" : type.startsWith("POSITION TRANSFER") ? "position_transfer" : "cash_transfer"; }
function tradingSignedAmount(type: string, total: number) { return type.includes("BUY") ? -Math.abs(total) : type.includes("SELL") ? Math.abs(total) : total; }
function portfolioFlow(type: string, amount: number): MoneyFlowKind { return type === "BUY" || type === "SELL" || type === "MIGRATION" ? "trade" : type === "INTEREST_PAYMENT" ? "investment_income" : type === "CARD_TRANSACTION" ? (amount < 0 ? "spend" : "refund") : type === "TAX_OPTIMIZATION" ? "tax" : "transfer"; }
function portfolioEventKind(type: string, category: string | undefined): MoneyInvestmentEventKind | undefined { return type === "BUY" ? "buy" : type === "SELL" ? "sell" : type === "INTEREST_PAYMENT" ? "dividend" : type === "TAX_OPTIMIZATION" ? "tax" : type === "MIGRATION" ? "position_transfer" : category === "DELIVERY" ? "delivery" : undefined; }
function sparkasseFlow(type: string, amount: number, description: string, accountHolder: string): MoneyFlowKind {
  if (SPARKASSE_FEE_TYPES.has(type)) return "fee";
  if (SPARKASSE_TAX_TYPES.has(type)) return "tax";
  if (SPARKASSE_SPEND_TYPES.has(type) && amount < 0 && /\b(revolut|trade republic)\b/i.test(description)) return "transfer";
  if (SPARKASSE_SPEND_TYPES.has(type)) return amount < 0 ? "spend" : "refund";
  if (SPARKASSE_INCOME_TYPES.has(type) && amount > 0) return "income";
  if (SPARKASSE_TRANSFER_TYPE_SET.has(type)) {
    if (amount >= 0 || type === "BAREINLAGE" || type === "VERSCHIEDENE WERTE") return "transfer";
    return sparkasseBeneficiaryMatchesHolder(description, accountHolder) ? "transfer" : "spend";
  }
  throw new Error("Sparkasse transaction classification is incomplete.");
}

function sparkasseBeneficiaryMatchesHolder(description: string, accountHolder: string) {
  const holderTokens = normalizedIdentityTokens(accountHolder);
  if (holderTokens.length < 2) return false;
  const body = description.split(/\r?\n/).slice(1).join(" ");
  const beneficiary = body.split(/\biban\s+beg\.\s*:/i, 1)[0] ?? "";
  const beneficiaryTokens = new Set(normalizedIdentityTokens(beneficiary));
  return holderTokens.every((token) => beneficiaryTokens.has(token));
}

function normalizedIdentityTokens(value: string) {
  return value.toLocaleLowerCase("en-GB").normalize("NFKD").replace(/\p{Diacritic}/gu, "").match(/[a-z0-9]+/g) ?? [];
}

function decode(bytes: Uint8Array) { try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw invalid("invalid_encoding", "Money imports must use UTF-8 encoding."); } }
function rows(source: string, delimiter: string) { try { return parse(source, { bom: true, delimiter, quote: '"', relax_column_count: true, skip_empty_lines: false }) as string[][]; } catch { throw invalid("invalid_delimited_file", "The statement could not be parsed as a supported delimited export."); } }
function assertColumns(row: string[], count: number, sourceRow: number) { if (row.length !== count) throw invalid("invalid_row", `Row ${sourceRow} does not contain ${count} columns.`); }
function assertCurrency(value: string | undefined, sourceRow: number): asserts value is string { if (!value || !/^[A-Z]{3}$/.test(value)) throw invalid("invalid_currency", `Row ${sourceRow} has an invalid currency.`); }
function assertEuro(value: string, sourceRow: number) { if (value !== "EUR") throw invalid("unsupported_currency", `Row ${sourceRow} uses ${value}. This import currently supports EUR only.`); }
function parseMinorUnits(value: string | undefined, sourceRow: number, field: string) { if (!value || !/^-?\d+(?:\.\d+)?$/.test(value)) throw invalid("invalid_amount", `Row ${sourceRow} has an invalid ${field}.`); const negative = value.startsWith("-"); const [whole, fraction = ""] = (negative ? value.slice(1) : value).split("."); if (fraction.slice(2).replaceAll("0", "")) throw invalid("fractional_minor_units", `Row ${sourceRow} has unsupported fractional minor units in ${field}.`); const minor = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0")); if (!Number.isSafeInteger(minor)) throw invalid("amount_out_of_range", `Row ${sourceRow} has an out-of-range ${field}.`); return negative ? -minor : minor; }
function convertToEuroMinor(value: number, rate: string, sourceRow: number) { const normalized = decimal(rate, sourceRow, "FX Rate"); const [whole, fraction = ""] = normalized.split("."); const denominator = BigInt(`${whole}${fraction}`); if (denominator <= 0n) throw invalid("invalid_decimal", `Row ${sourceRow} has an invalid FX Rate.`); const numerator = BigInt(Math.abs(value)) * 10n ** BigInt(fraction.length); const rounded = (numerator + denominator / 2n) / denominator; const result = Number(rounded) * Math.sign(value); if (!Number.isSafeInteger(result)) throw invalid("amount_out_of_range", `Row ${sourceRow} has an out-of-range converted amount.`); return result; }
function parseCurrencyAmount(value: string | undefined, expected: string, sourceRow: number, field: string) { const match = /^([A-Z]{3})\s+(-?\d+(?:\.\d+)?)$/.exec(value ?? ""); if (!match || match[1] !== expected) throw invalid("invalid_amount", `Row ${sourceRow} has an invalid ${field}.`); return parseMinorUnits(match[2], sourceRow, field); }
function parseOptionalCurrencyAmount(value: string | undefined, expected: string, sourceRow: number, field: string) { if (!value) return undefined; const match = /^([A-Z]{3})\s+(-?\d+(?:\.\d+)?)$/.exec(value); if (!match || match[1] !== expected) throw invalid("invalid_amount", `Row ${sourceRow} has an invalid ${field}.`); return { currency: match[1]!, amount: decimal(match[2]!, sourceRow, field) }; }
function decimal(value: string, sourceRow: number, field: string) { const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value); if (!match) throw invalid("invalid_decimal", `Row ${sourceRow} has an invalid ${field}.`); const integralDigits = match[2]!.replace(/^0+(?=\d)/, "").length; const fractionalDigits = match[3]?.length ?? 0; if (integralDigits > 18 || fractionalDigits > 12) throw invalid("decimal_out_of_range", `Row ${sourceRow} has an out-of-range ${field}; at most 18 integral and 12 fractional digits are supported.`); const normalized = value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""); return normalized === "-0" ? "0" : normalized; }
function positiveDecimal(value: string, sourceRow: number, field: string) { const normalized = decimal(value, sourceRow, field); if (Number(normalized) <= 0) throw invalid("invalid_decimal", `Row ${sourceRow} requires a positive ${field}.`); return normalized; }
function investmentQuantity(eventKind: MoneyInvestmentEventKind, value: string, sourceRow: number, field: string) { return eventKind === "buy" || eventKind === "sell" || eventKind === "split" ? positiveDecimal(value, sourceRow, field) : decimal(value, sourceRow, field); }
function assertIndexedIdentity(value: string, sourceRow: number, field: string) { if (new TextEncoder().encode(value).byteLength > MONEY_INDEXED_IDENTITY_MAX_BYTES) throw invalid("indexed_identity_too_long", `Row ${sourceRow} has a ${field} longer than ${MONEY_INDEXED_IDENTITY_MAX_BYTES} UTF-8 bytes.`); }
function parseIsoTimestamp(value: string | undefined, sourceRow: number, field: string) { if (!value || !/^\d{4}-\d{2}-\d{2}T/.test(value)) throw invalid("invalid_date", `Row ${sourceRow} has an invalid ${field}.`); const date = new Date(value); if (Number.isNaN(date.getTime()) || !validCalendarDate(value.slice(0, 10))) throw invalid("invalid_date", `Row ${sourceRow} has an invalid ${field}.`); return date; }
function normalizedDate(value: string | undefined, sourceRow: number) { const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? ""); const local = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value ?? ""); const date = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : local ? `${local[3]}-${local[2]}-${local[1]}` : undefined; if (!date || !validCalendarDate(date)) throw invalid("invalid_date", `Row ${sourceRow} has an invalid Date.`); return date; }
function validCalendarDate(value: string) { const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value); if (!match) return false; const [, year, month, day] = match.map(Number); const date = new Date(Date.UTC(year!, month! - 1, day!)); return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day; }
function parseBerlinTimestamp(value: string | undefined, sourceRow: number, field: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(value ?? "");
  if (!match) throw invalid("invalid_date", `Row ${sourceRow} has an invalid ${field}.`);
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const calendar = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!validCalendarDate(calendar) || hour! > 23 || minute! > 59 || second! > 59) throw invalid("invalid_date", `Row ${sourceRow} has an invalid ${field}.`);
  const localMillis = Date.UTC(year!, month! - 1, day!, hour!, minute!, second!);
  const offset = berlinDayOffset(Date.UTC(year!, month! - 1, day!));
  const instant = offset === undefined ? berlinInstant(localMillis) : localMillis - offset;
  if (instant === undefined) throw invalid("invalid_date", `Row ${sourceRow} has a nonexistent Europe/Berlin time in ${field}.`);
  return new Date(instant);
}
/** The instant of a Berlin wall-clock time, given as if it were UTC. The hour repeated in autumn means its first occurrence (summer offset). */
function berlinInstant(localMillis: number) {
  const local = new Date(localMillis).toISOString().slice(0, 19).replace("T", " ");
  return [localMillis - 2 * 3_600_000, localMillis - 3_600_000].find((millis) => berlinParts(new Date(millis)) === local);
}
/** The Berlin wall-clock time of an instant, given as if it were UTC. */
export function berlinClock(value: Date) { return Date.parse(`${berlinParts(value).replace(" ", "T")}Z`); }
const BERLIN_DAY_CACHE_LIMIT = 4_096;
const berlinDayOffsets = new Map<number, number | undefined>();
/** The offset shared by every time of a Berlin day, or undefined when the clocks change that day and each time needs its own check. */
function berlinDayOffset(day: number) {
  if (berlinDayOffsets.has(day)) return berlinDayOffsets.get(day);
  const [first, last] = [day, day + 86_399_000].map((local) => local - (berlinInstant(local) ?? NaN));
  const offset = first === last ? first : undefined;
  // A file may name any date, so the cache starts over instead of growing with it.
  if (berlinDayOffsets.size >= BERLIN_DAY_CACHE_LIMIT) berlinDayOffsets.clear();
  berlinDayOffsets.set(day, offset);
  return offset;
}
const berlinFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function berlinParts(value: Date) { const parts = Object.fromEntries(berlinFormatter.formatToParts(value).map((part) => [part.type, part.value])); return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`; }
function sanitizeDescription(value: string) {
  let description = value.trim();
  for (let attempt = 0; attempt < 2 && /[ÃÂ]/.test(description); attempt += 1) {
    const repaired = Buffer.from(description, "latin1").toString("utf8");
    if (repaired === description || repaired.includes("�")) break;
    description = repaired;
  }
  return description.replace(/\b[A-Z]{2}\d{2}ZZZ[A-Z0-9]{1,28}\b/gi, "[account]").replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/gi, "[account]").replace(/\s+/g, " ").slice(0, 500);
}
function fingerprint(fields: readonly string[]) { return createHash("sha256").update(JSON.stringify(fields)).digest("hex"); }
function sameStrings(actual: readonly string[], expected: readonly string[]) { return actual.length === expected.length && expected.every((value, index) => actual[index] === value); }
function isZip(bytes: Uint8Array) { return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04; }
function invalid(code: string, message: string) { return new MoneyImportValidationError(code, message); }
