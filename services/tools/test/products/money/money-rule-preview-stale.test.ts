import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { postgresMoneyRepository } from "../../../products/money/money-repository.js";
import { saveMoneyTransferRule, updateMoneyCategory } from "../../../products/money/money-route-handlers.js";

function fakeSql(handlers: Readonly<{
  categoryTargets?: () => unknown[];
  transferRows?: () => unknown[];
  onInsert?: (query: string) => void;
}>): Sql {
  const exec = ((strings: TemplateStringsArray | string, ...values: unknown[]) => {
    if (typeof strings === "string") return { __fragment: strings };
    const text = strings.join("?");
    const lower = text.toLowerCase();
    if (lower.includes("lock table")) return Promise.resolve([]);
    if (lower.includes("insert into tools.money_category_rules") || lower.includes("insert into tools.money_transfer_rules")) {
      handlers.onInsert?.(text);
      return Promise.resolve([]);
    }
    if (lower.includes("delete from tools.money_category_rules")) return Promise.resolve([]);
    if (lower.includes("coalesce(max(priority)")) return Promise.resolve([{ next_priority: 100 }]);
    if (lower.includes("owned_categoryrules")) return Promise.resolve([]);
    if (lower.includes("effective.id is not null visible")) return Promise.resolve(handlers.categoryTargets?.() ?? []);
    if (lower.includes("a.display_name account_name") && lower.includes("t.transfer_group_id is null and t.transfer_disposition is null")) return Promise.resolve(handlers.transferRows?.() ?? []);
    if (lower.includes("select count(*)::text count")) return Promise.resolve([{ count: "0" }]);
    if (lower.includes("select * from") || lower.includes("with savings_duplicates")) return { __fragment: text, values };
    return Promise.resolve([]);
  }) as unknown as Sql;
  (exec as unknown as { begin: (...args: unknown[]) => Promise<unknown> }).begin = async (...args: unknown[]) => {
    const callback = typeof args[0] === "function" ? args[0] : args[1];
    return await (callback as (tx: Sql) => Promise<unknown>)(exec);
  };
  (exec as unknown as { array: (items: unknown[]) => unknown }).array = (items: unknown[]) => items;
  return exec;
}

describe("money rule preview staleness (MR9)", () => {
  it("rejects saving a transfer rule when matching rows change with the same count", async () => {
    let inserted = false;
    let rows = [{
      id: "00000000-0000-4000-8000-00000000000a",
      provider: "revolut",
      account_name: "Revolut",
      source_type: "Transfer",
      description: "REVOLUT TOPUP",
      amount_minor: "-1000",
      currency: "EUR",
      local_date: "2026-06-01"
    }];
    const repo = postgresMoneyRepository(fakeSql({
      transferRows: () => rows,
      onInsert: () => { inserted = true; }
    })).owner("owner");

    const rule = {
      provider: "revolut",
      sourceType: "Transfer",
      descriptionMatch: "contains" as const,
      matchValue: "revolut topup",
      amountSign: "negative" as const,
      disposition: "internal_transfer" as const
    };
    const preview = await repo.previewTransferRule(rule);
    expect(preview.matchCount).toBe(1);
    expect(preview.previewToken).toMatch(/^[0-9a-f]{64}$/);

    // Row A is resolved and row B (€1,000) arrives: matchCount is still 1.
    rows = [{
      id: "00000000-0000-4000-8000-00000000000b",
      provider: "revolut",
      account_name: "Revolut",
      source_type: "Transfer",
      description: "REVOLUT TOPUP",
      amount_minor: "-100000",
      currency: "EUR",
      local_date: "2026-06-02"
    }];

    await expect(repo.createTransferRule({
      ...rule,
      actor: "operator@example.test",
      expectedMatchCount: preview.matchCount,
      previewToken: preview.previewToken
    })).rejects.toMatchObject({ code: "rule_preview_stale" });
    expect(inserted).toBe(false);

    // Re-previewing and saving with the current token succeeds.
    const refreshed = await repo.previewTransferRule(rule);
    expect(refreshed.previewToken).not.toBe(preview.previewToken);
    await repo.createTransferRule({
      ...rule,
      actor: "operator@example.test",
      expectedMatchCount: refreshed.matchCount,
      previewToken: refreshed.previewToken
    });
    expect(inserted).toBe(true);
  });

  it("rejects saving a category rule when matching rows change with the same count", async () => {
    let inserted = false;
    let targets = [{
      id: "00000000-0000-4000-8000-00000000001a",
      account_id: "00000000-0000-4000-8000-000000000001",
      account_name: "Revolut",
      local_date: "2026-06-01",
      flow_kind: "spend",
      transfer_group_id: null,
      transfer_disposition: null,
      description: "CAFE",
      mcc: null,
      source_type: "Card Payment",
      amount_minor: "-1000",
      currency: "EUR",
      category: "uncategorized",
      category_origin: "source",
      category_rule_id: null,
      visible: true
    }];
    const repo = postgresMoneyRepository(fakeSql({
      categoryTargets: () => targets,
      onInsert: () => { inserted = true; }
    })).owner("owner");

    const rule = {
      matchField: "description" as const,
      matchOperator: "equals" as const,
      matchValue: "cafe",
      category: "dining" as const
    };
    const preview = await repo.previewCategoryRule(rule);
    expect(preview.matchCount).toBe(1);
    expect(preview.previewToken).toMatch(/^[0-9a-f]{64}$/);

    // Row A is no longer matching and row B (€1,000) arrives: matchCount is still 1.
    targets = [{
      ...targets[0]!,
      id: "00000000-0000-4000-8000-00000000001b",
      amount_minor: "-100000",
      local_date: "2026-06-02"
    }];

    await expect(repo.saveCategoryRule({
      ...rule,
      actor: "operator@example.test",
      expectedMatchCount: preview.matchCount,
      previewToken: preview.previewToken
    })).rejects.toMatchObject({ code: "rule_preview_stale" });
    expect(inserted).toBe(false);

    // Re-previewing and saving with the current token succeeds.
    const refreshed = await repo.previewCategoryRule(rule);
    expect(refreshed.previewToken).not.toBe(preview.previewToken);
    await repo.saveCategoryRule({
      ...rule,
      actor: "operator@example.test",
      expectedMatchCount: refreshed.matchCount,
      previewToken: refreshed.previewToken
    });
    expect(inserted).toBe(true);
  });

  it("tells an older open page without previewToken to reload the page and preview again", async () => {
    const requestInput = (url: string, body: unknown) => ({
      request: new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://tools.example" },
        body: JSON.stringify(body)
      }),
      params: {},
      context: {
        principal: { subject: "owner", email: "operator@example.test" },
        runtime: { publicOrigin: "https://tools.example", moneyImports: { owner: () => ({}) } }
      }
    }) as never;

    const categoryResponse = await updateMoneyCategory(requestInput("https://tools.example/api/money/categories", {
      action: "saveRule",
      matchField: "description",
      matchOperator: "equals",
      matchValue: "cafe",
      category: "dining",
      expectedMatchCount: 1
    }));
    expect(categoryResponse.status).toBe(400);
    expect(await categoryResponse.json()).toEqual({
      error: "invalid_rule_preview",
      message: "This page is out of date. Reload the page and preview the rule again."
    });

    const transferResponse = await saveMoneyTransferRule(requestInput("https://tools.example/api/money/transfer-rules", {
      action: "createRule",
      provider: "revolut",
      descriptionMatch: "equals",
      matchValue: "revolut topup",
      amountSign: "negative",
      disposition: "internal_transfer",
      expectedMatchCount: 1
    }));
    expect(transferResponse.status).toBe(400);
    expect(await transferResponse.json()).toEqual({
      error: "invalid_rule_preview",
      message: "This page is out of date. Reload the page and preview the rule again."
    });
  });
});
