import { byGroupOrder, formatAmount, type ExtraItem, type ShoppingLine } from "@tools-platform/service/kitchen-contract";
import type { KitchenLanguage } from "../language";

/**
 * Plain text for the system share sheet, so the shopping list can go to Notes, Reminders, a chat, or mail. Items start
 * with "- ", which notes apps and Markdown editors show as a list.
 */
type Section = Readonly<{ heading?: string; lines: readonly string[] }>;

function note(title: string, sections: readonly Section[]): string {
  return [title, ...sections.filter((section) => section.lines.length).map((section) => [section.heading, ...section.lines].filter(Boolean).join("\n"))].join("\n\n");
}

const item = (text: string) => `- ${text}`;

/**
 * Plain text for the system share sheet, so the shopping list can go to Notes, Reminders, a chat, or mail. Items start
 * with "- ", which notes apps and Markdown editors show as a list.
 */

export function shoppingText({ title, list, groups, language, labels }: {
  title: string;
  list: Readonly<{ toBuy: readonly ShoppingLine[]; once: readonly ExtraItem[]; weekly: readonly ExtraItem[] }>;
  groups: readonly string[];
  language: KitchenLanguage;
  labels: Readonly<{ everyWeek: string; alsoBuy: string; group: (group: string) => string }>;
}): string {
  const order = byGroupOrder(groups);
  const sections = [...new Set(list.toBuy.map((line) => line.section))].sort(order);
  return note(title, [
    { heading: labels.everyWeek, lines: list.weekly.filter((extra) => !extra.bought).map((extra) => item(extra.name)) },
    { heading: labels.alsoBuy, lines: list.once.map((extra) => item(extra.name)) },
    ...sections.map((section) => ({
      heading: labels.group(section),
      lines: list.toBuy.filter((line) => line.section === section).map((line) => item(`${formatAmount(line.toBuy, line.unit, language)} ${line.ingredient}`)),
    })),
  ]);
}
