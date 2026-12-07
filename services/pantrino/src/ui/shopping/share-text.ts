import { byGroupOrder, formatAmount, type ExtraItem, type ShoppingLine } from "@tools-platform/service/kitchen-contract";
import type { KitchenLanguage } from "../language";

type ShoppingList = Readonly<{
  list: Readonly<{ toBuy: readonly ShoppingLine[]; once: readonly ExtraItem[]; weekly: readonly ExtraItem[] }>;
  groups: readonly string[];
  language: KitchenLanguage;
}>;

type Section = Readonly<{ heading: { kind: "everyWeek" | "alsoBuy" } | { kind: "group"; group: string }; items: readonly string[] }>;

/** What is left to buy, in the order the Shopping tab shows it. Bought weekly items are left out. */
function sections({ list, groups, language }: ShoppingList): Section[] {
  const groupOrder = [...new Set(list.toBuy.map((line) => line.section))].sort(byGroupOrder(groups));
  return [
    { heading: { kind: "everyWeek" as const }, items: list.weekly.filter((extra) => !extra.bought).map((extra) => extra.name) },
    { heading: { kind: "alsoBuy" as const }, items: list.once.map((extra) => extra.name) },
    ...groupOrder.map((group): Section => ({
      heading: { kind: "group", group },
      items: list.toBuy.filter((line) => line.section === group).map((line) => `${formatAmount(line.toBuy, line.unit, language)} ${line.ingredient}`),
    })),
  ].filter((section) => section.items.length);
}

/** One entry per thing to buy, such as "500 g Onions", for apps that keep each item as its own checkbox. */
export function shoppingItems(input: ShoppingList): string[] {
  return sections(input).flatMap((section) => section.items);
}

/**
 * Plain text for the system share sheet, so the shopping list can go to Notes, a chat, or mail. Items start with "- ",
 * which notes apps and Markdown editors show as a list.
 */
export function shoppingText({ title, labels, ...input }: ShoppingList & {
  title: string;
  labels: Readonly<{ everyWeek: string; alsoBuy: string; group: (group: string) => string }>;
}): string {
  return [title, ...sections(input).map(({ heading, items }) => [
    heading.kind === "group" ? labels.group(heading.group) : labels[heading.kind],
    ...items.map((item) => `- ${item}`),
  ].join("\n"))].join("\n\n");
}
