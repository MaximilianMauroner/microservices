import { defineConfig } from "drizzle-kit";
import { consumePushHandoff } from "./postgres-push-guard.js";

const databaseUrl = consumePushHandoff(process.env);

export default defineConfig({
  dialect: "postgresql",
  schema: "./postgres-schema.ts",
  dbCredentials: { url: databaseUrl },
  schemaFilter: ["tools"],
  tablesFilter: [
    "check_runs", "observations", "incidents", "heartbeats", "monitor_overrides",
    "scheduled_task_runs", "feedback_forms", "feedback_form_members", "feedback_submissions", "checker_states",
    "history_partitions", "money_accounts", "money_imports", "money_import_transactions", "money_instruments",
    "money_instrument_aliases", "money_market_series", "money_daily_prices", "money_fx_rates",
    "money_inflation_indices", "money_transactions", "money_duplicate_pairs", "money_investment_events",
    "money_category_rules", "money_balance_snapshots", "money_transfer_rules", "money_transfer_pair_rules",
    "auth_users", "auth_sessions", "auth_accounts", "auth_verifications", "people", "product_grants",
    "oauth_clients", "oauth_refresh_tokens", "oauth_access_tokens", "oauth_consents",
    "kitchens", "kitchen_person_settings", "kitchen_members", "kitchen_ingredients", "kitchen_recipes", "kitchen_recipe_lines",
    "kitchen_plan_entries", "kitchen_plan_lines", "kitchen_stock", "kitchen_leftovers", "kitchen_extras", "kitchen_applied_actions", "kitchen_catalog_products", "kitchen_catalog_refresh", "dev_feedback", "bodyshop_records", "bodyshop_imports", "short_links", "short_link_days", "review_rounds", "review_items", "review_images", "bodyshop_commands"
  ],
});
