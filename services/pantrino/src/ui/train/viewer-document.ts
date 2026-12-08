import { colorsFor, tint, type Scheme } from "../theme";

/** The 3D viewer page for one exercise, in the app's theme and colors. Throws when the template lost an anchor. */
export function viewerDocument(template: string, exercise: string | undefined, scheme: Scheme): string {
  const id = exercise !== undefined && /^[A-Za-z0-9_-]+$/.test(exercise) ? exercise : "";
  const root = `<html lang="en" data-theme="${scheme}" style="${viewerPalette(scheme)}">`;
  return fill(fill(template, '<html lang="en">', root), '<main data-exercise="">', `<main data-exercise="${id}">`);
}

/** The app colors as the CSS variables that studio.html reads, so the viewer matches the screens around it. */
export function viewerPalette(scheme: Scheme): string {
  const colors = colorsFor(scheme);
  const train = colors.pageInk.train;
  return Object.entries({
    page: colors.background, text: colors.foreground, muted: colors.mutedForeground, line: colors.controlBorder,
    control: colors.control, tile: tint(train, 10, colors.background), accent: colors.page.train, on: "#ffffff", ink: train,
  }).map(([name, value]) => `--${name}:${value}`).join(";");
}

function fill(template: string, anchor: string, value: string): string {
  if (template.split(anchor).length !== 2) throw new Error(`The viewer template needs exactly one ${anchor}`);
  return template.replace(anchor, () => value);
}
