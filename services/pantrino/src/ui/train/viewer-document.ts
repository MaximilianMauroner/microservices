import type { KitchenLanguage } from "../language";
import { colorsFor, tint, type Scheme } from "../theme";

/** Body types of the demo. male-average is the model as built; optimize-athlete.mjs adds the others as morph targets. */
export const DEMO_BODIES = ["female-lighter", "female-average", "female-heavier", "male-lighter", "male-average", "male-heavier"] as const;
export type DemoBody = (typeof DEMO_BODIES)[number];

/** A saved or posted body type, or male-average for anything else. */
export function demoBody(value: string | null | undefined): DemoBody {
  return DEMO_BODIES.find(body => body === value) ?? "male-average";
}

/** The 3D viewer page for one exercise, in the app's theme, language and body type. Throws when the template lost an anchor. */
export function viewerDocument(template: string, exercise: string | undefined, scheme: Scheme, language: KitchenLanguage, body: DemoBody = "male-average"): string {
  const id = exercise !== undefined && /^[A-Za-z0-9_-]+$/.test(exercise) ? exercise : "";
  const root = `<html lang="${language}" data-theme="${scheme}" style="${viewerPalette(scheme)}">`;
  return fill(fill(template, '<html lang="en">', root), '<main data-exercise="">', `<main data-exercise="${id}" data-body="${demoBody(body)}">`);
}

export function viewerPalette(scheme: Scheme): string {
  const colors = colorsFor(scheme);
  const train = colors.pageInk.train;
  return Object.entries({
    page: colors.background, text: colors.foreground, muted: colors.mutedForeground, line: colors.controlBorder,
    control: colors.control, tile: tint(train, 10, colors.background), accent: colors.page.train, on: colors.onPage, ink: train,
  }).map(([name, value]) => `--${name}:${value}`).join(";");
}

function fill(template: string, anchor: string, value: string): string {
  if (template.split(anchor).length !== 2) throw new Error(`The viewer template needs exactly one ${anchor}`);
  return template.replace(anchor, () => value);
}
