import type { Scheme } from "../theme";

/** The 3D viewer page for one exercise, in the app's theme. Throws when the template lost an anchor. */
export function viewerDocument(template: string, exercise: string | undefined, scheme: Scheme): string {
  const id = exercise !== undefined && /^[A-Za-z0-9_-]+$/.test(exercise) ? exercise : "";
  return fill(fill(template, '<html lang="en">', `<html lang="en" data-theme="${scheme}">`), '<main data-exercise="">', `<main data-exercise="${id}">`);
}

function fill(template: string, anchor: string, value: string): string {
  if (template.split(anchor).length !== 2) throw new Error(`The viewer template needs exactly one ${anchor}`);
  return template.replace(anchor, () => value);
}
