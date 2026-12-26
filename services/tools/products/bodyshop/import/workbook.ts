import { posix } from "node:path";
import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { BodyshopError } from "../domain.js";

/** One cell as stored: its value, its type, and whether a formula made it. */
export type Cell = Readonly<{ value: string; type: string; formula: boolean }>;
/** Rows by row number, then cells by column letter. */
export type Sheet = Readonly<{ name: string; rows: ReadonlyMap<number, ReadonlyMap<string, Cell>>; comments: ReadonlyMap<string, string> }>;

const MAX_EXTRACTED_BYTES = 160 * 1024 * 1024;

/**
 * Reads the named sheets of an xlsx file. Other sheets, images, and charts are not opened.
 * A missing sheet is left out of the result; the caller decides whether it is required.
 */
export function readWorkbook(bytes: Uint8Array, wanted: readonly string[]): Map<string, Sheet> {
  const budget = { used: 0 };
  const workbook = unzip(bytes, (name) => name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels" || name === "xl/sharedStrings.xml", { used: 0 });
  const sheets: { name: string; relationship: string }[] = [];
  let date1904 = false;
  parse(text(workbook, "xl/workbook.xml"), (parser) => parser.on("opentag", (tag) => {
    if (tag.name === "workbookPr") date1904 = ["1", "true"].includes(String(tag.attributes.date1904).trim());
    if (tag.name === "sheet") sheets.push({ name: String(tag.attributes.name ?? ""), relationship: String(tag.attributes["r:id"] ?? "") });
  }));
  if (date1904) throw new BodyshopError("This workbook uses the 1904 date system. Convert the dates to the 1900 date system before importing.");
  const targets = new Map<string, string>();
  parse(text(workbook, "xl/_rels/workbook.xml.rels"), (parser) => parser.on("opentag", (tag) => {
    if (tag.name === "Relationship") targets.set(String(tag.attributes.Id), resolve("xl", String(tag.attributes.Target ?? "")));
  }));
  const paths = new Map(sheets.filter((sheet) => wanted.includes(sheet.name)).map((sheet) => [sheet.name, targets.get(sheet.relationship) ?? ""]));
  const relationFiles = new Set([...paths.values()].map((path) => posix.join(posix.dirname(path), "_rels", `${posix.basename(path)}.rels`)));
  const parts = unzip(bytes, (name) => [...paths.values()].includes(name) || relationFiles.has(name), budget);
  // Excel writes xl/comments1.xml, other programs xl/comments/comment1.xml. Only the sheet's relations name the real part.
  const commentPaths = new Map([...paths.values()].map((path) => [path, commentTargets(parts, path)]));
  const commentFiles = new Set([...commentPaths.values()].flat());
  const commentParts = commentFiles.size ? unzip(bytes, (name) => commentFiles.has(name), budget) : {};
  const strings = sharedStrings(workbook["xl/sharedStrings.xml"] ? text(workbook, "xl/sharedStrings.xml") : "");

  const result = new Map<string, Sheet>();
  for (const [name, path] of paths) {
    if (!parts[path]) continue;
    result.set(name, { name, rows: cells(text(parts, path), strings), comments: comments(commentParts, commentPaths.get(path)!) });
  }
  return result;
}

/** `budget` is shared by passes that together must stay under the limit. */
function unzip(bytes: Uint8Array, keep: (name: string) => boolean, budget: { used: number }): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, { filter(file) {
      if (!keep(file.name)) return false;
      budget.used += file.originalSize;
      if (budget.used > MAX_EXTRACTED_BYTES) throw new BodyshopError("The workbook is too large to read.", "too_large");
      return true;
    } });
  } catch (error) {
    if (error instanceof BodyshopError) throw error;
    throw new BodyshopError("The file is not a readable xlsx workbook.");
  }
}

function text(files: Record<string, Uint8Array>, name: string): string {
  const file = files[name];
  if (!file) throw new BodyshopError(`The workbook has no ${name}.`);
  return new TextDecoder().decode(file);
}

function resolve(base: string, target: string): string {
  return target.startsWith("/") ? target.slice(1) : posix.normalize(posix.join(base, target));
}

function parse(xml: string, listen: (parser: SaxesParser) => void) {
  const parser = new SaxesParser();
  listen(parser);
  try {
    parser.write(xml).close();
  } catch {
    throw new BodyshopError("The workbook contains XML that cannot be read.");
  }
}

function sharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let value = "";
  let inText = false;
  let inPhonetic = false;
  if (!xml) return strings;
  parse(xml, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.name === "si") value = "";
      if (tag.name === "rPh") inPhonetic = true;
      if (tag.name === "t" && !inPhonetic) inText = true;
    });
    parser.on("text", (chunk) => { if (inText) value += chunk; });
    parser.on("closetag", (tag) => {
      if (tag.name === "t") inText = false;
      if (tag.name === "rPh") inPhonetic = false;
      if (tag.name === "si") strings.push(value);
    });
  });
  return strings;
}

function cells(xml: string, strings: readonly string[]): Map<number, Map<string, Cell>> {
  const rows = new Map<number, Map<string, Cell>>();
  let current: { row: number; column: string; type: string; value: string; formula: boolean } | undefined;
  let capture = false;
  parse(xml, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.name === "c") {
        const reference = /^([A-Z]+)(\d+)$/.exec(String(tag.attributes.r ?? ""));
        current = reference ? { row: Number(reference[2]), column: reference[1]!, type: String(tag.attributes.t ?? "n"), value: "", formula: false } : undefined;
      }
      if (!current) return;
      if (tag.name === "f") current.formula = true;
      if (tag.name === "v" || tag.name === "t") capture = true;
    });
    parser.on("text", (chunk) => { if (capture && current) current.value += chunk; });
    parser.on("closetag", (tag) => {
      if (tag.name === "v" || tag.name === "t") capture = false;
      if (tag.name !== "c" || !current) return;
      const value = current.type === "s" ? strings[Number(current.value)] ?? "" : current.value;
      if (value !== "" || current.formula) {
        const row = rows.get(current.row) ?? new Map<string, Cell>();
        row.set(current.column, { value, type: current.type, formula: current.formula });
        rows.set(current.row, row);
      }
      current = undefined;
    });
  });
  return rows;
}

function commentTargets(files: Record<string, Uint8Array>, sheetPath: string): string[] {
  const relations = posix.join(posix.dirname(sheetPath), "_rels", `${posix.basename(sheetPath)}.rels`);
  if (!files[relations]) return [];
  const targets: string[] = [];
  parse(text(files, relations), (parser) => parser.on("opentag", (tag) => {
    if (tag.name === "Relationship" && String(tag.attributes.Type ?? "").endsWith("/comments")) targets.push(resolve(posix.dirname(sheetPath), String(tag.attributes.Target ?? "")));
  }));
  return targets;
}

function comments(files: Record<string, Uint8Array>, targets: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const target of targets) {
    if (!files[target]) continue;
    let ref = "";
    let value = "";
    let inText = false;
    parse(text(files, target), (parser) => {
      parser.on("opentag", (tag) => {
        if (tag.name === "comment") { ref = String(tag.attributes.ref ?? ""); value = ""; }
        if (tag.name === "t") inText = true;
      });
      parser.on("text", (chunk) => { if (inText) value += chunk; });
      parser.on("closetag", (tag) => {
        if (tag.name === "t") inText = false;
        if (tag.name === "comment" && ref) found.set(ref, value.trim());
      });
    });
  }
  return found;
}
