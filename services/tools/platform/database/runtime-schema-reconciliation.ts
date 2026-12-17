import type postgres from "postgres";
import { RESERVED_SHORT_LINKS } from "../../products/links/reserved.js";

type ConstraintRow = Readonly<{ name: string; definition: string }>;

export function moneyImportConstraintRepairs(constraints: readonly ConstraintRow[]) {
  const definitions = new Map(constraints.map((constraint) => [constraint.name, constraint.definition]));
  return {
    provider: !definitions.get("money_accounts_provider_check")?.includes("'sparkasse'"),
    format: !definitions.get("money_imports_format_check")?.includes("'sparkasse_cash_statement_v1'")
      || !definitions.get("money_imports_format_check")?.includes("'revolut_savings_statement_v1'"),
    category: !definitions.get("money_transactions_category_check")?.includes("'transfer'")
      || !definitions.get("money_transactions_category_check")?.includes("'adjustment'")
      || !definitions.get("money_transactions_category_check")?.includes("'personal_care'")
      || !definitions.get("money_category_rules_category_check")?.includes("'personal_care'")
      || !definitions.get("money_transactions_category_check")?.includes("'software'")
      || !definitions.get("money_transactions_category_check")?.includes("'recreation'")
      || !definitions.get("money_category_rules_category_check")?.includes("'software'")
      || !definitions.get("money_category_rules_category_check")?.includes("'recreation'"),
  };
}

export async function reconcileRuntimeSchema(database: postgres.Sql) {
  await database.begin(async (transaction) => {
    const constraints = await transaction<ConstraintRow[]>`
      select conname name, pg_get_constraintdef(oid) definition
      from pg_constraint
      where conrelid in ('tools.money_accounts'::regclass, 'tools.money_imports'::regclass, 'tools.money_transactions'::regclass, 'tools.money_category_rules'::regclass)
        and conname in ('money_accounts_provider_check', 'money_imports_format_check', 'money_transactions_category_check', 'money_category_rules_category_check')`;
    const repairs = moneyImportConstraintRepairs(constraints);
    if (repairs.provider) {
      await transaction`alter table tools.money_accounts drop constraint if exists money_accounts_provider_check`;
      await transaction`alter table tools.money_accounts add constraint money_accounts_provider_check check (provider in ('revolut', 'portfolio_export', 'manual', 'sparkasse'))`;
    }
    if (repairs.format) {
      await transaction`alter table tools.money_imports drop constraint if exists money_imports_format_check`;
      await transaction`alter table tools.money_imports add constraint money_imports_format_check check (format in ('revolut_cash_statement_v1', 'revolut_savings_statement_v1', 'revolut_trading_statement_v1', 'portfolio_transaction_export_v1', 'money_balance_snapshot_v1', 'sparkasse_cash_statement_v1'))`;
    }
    if (repairs.category) {
      await transaction`alter table tools.money_transactions drop constraint if exists money_transactions_category_check`;
      await transaction`alter table tools.money_transactions add constraint money_transactions_category_check check (category in ('housing', 'groceries', 'dining', 'transport', 'shopping', 'health', 'personal_care', 'travel', 'subscriptions', 'software', 'education', 'entertainment', 'recreation', 'gifts', 'taxes', 'fees', 'cash', 'investments', 'income', 'transfer', 'adjustment', 'other', 'uncategorized'))`;
      await transaction`alter table tools.money_category_rules drop constraint if exists money_category_rules_category_check`;
      await transaction`alter table tools.money_category_rules add constraint money_category_rules_category_check check (category in ('housing', 'groceries', 'dining', 'transport', 'shopping', 'health', 'personal_care', 'travel', 'subscriptions', 'software', 'education', 'entertainment', 'recreation', 'gifts', 'taxes', 'fees', 'cash', 'investments', 'income', 'transfer', 'adjustment', 'other', 'uncategorized'))`;
    }
    const [kindCheck] = await transaction<{ definition: string }[]>`
      select pg_get_constraintdef(oid) definition from pg_constraint
      where conrelid = 'tools.bodyshop_records'::regclass and conname = 'bodyshop_records_kind_check'`;
    if (!kindCheck?.definition.includes("'workout'")) {
      await transaction`alter table tools.bodyshop_records drop constraint if exists bodyshop_records_kind_check`;
      await transaction`alter table tools.bodyshop_records add constraint bodyshop_records_kind_check check (kind in ('food', 'entry', 'template', 'weight', 'checkin', 'allocation', 'setting', 'workout'))`;
    }
    const [unitCheck] = await transaction<{ definition: string }[]>`
      select pg_get_constraintdef(oid) definition from pg_constraint
      where conrelid = 'tools.kitchen_ingredients'::regclass and conname = 'kitchen_ingredients_unit_check'`;
    if (!unitCheck?.definition.includes("'can'")) {
      await transaction`alter table tools.kitchen_ingredients drop constraint if exists kitchen_ingredients_unit_check`;
      await transaction`alter table tools.kitchen_ingredients add constraint kitchen_ingredients_unit_check check (unit in ('g', 'ml', 'piece', 'can'))`;
    }
    const reportChecks = new Map((await transaction<ConstraintRow[]>`
      select conname name, pg_get_constraintdef(oid) definition from pg_constraint
      where conrelid = 'tools.dev_feedback'::regclass and conname in ('dev_feedback_state_check', 'dev_feedback_app_check')`).map((row) => [row.name, row.definition]));
    if (!reportChecks.get("dev_feedback_state_check")?.includes("'tracked'")) {
      await transaction`alter table tools.dev_feedback drop constraint if exists dev_feedback_state_check`;
      await transaction`alter table tools.dev_feedback add constraint dev_feedback_state_check check (state in ('open', 'tracked', 'done'))`;
    }
    if (!reportChecks.get("dev_feedback_app_check")?.includes("'moodinator'")) {
      await transaction`alter table tools.dev_feedback drop constraint if exists dev_feedback_app_check`;
      await transaction`alter table tools.dev_feedback add constraint dev_feedback_app_check check (app in ('tools', 'pantrino', 'dotally', 'zen-mode', 'moodinator'))`;
    }
    await transaction`insert into tools.money_import_transactions (import_id, transaction_id)
      select import_id, id from tools.money_transactions on conflict do nothing`;
    const now = new Date();
    for (const link of RESERVED_SHORT_LINKS) {
      await transaction`insert into tools.short_links (slug, target_url, note, enabled, clicks, created_at, updated_at)
        values (${link.slug}, ${link.targetUrl}, ${link.note}, ${link.enabled}, 0, ${now}, ${now}) on conflict (slug) do nothing`;
    }
  });
}
