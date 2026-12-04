import { parseSync } from "@babel/core";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type AstNode = {
  type: string;
  [key: string]: unknown;
};

export type SourceFile = { file: string; rel: string; source: string; ast: AstNode };

export function parseSource(filename: string, code: string): AstNode {
  const ast = parseSync(code, {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: {
      sourceType: "module",
      plugins: /\.[jt]sx$/.test(filename) ? ["typescript", "jsx"] : ["typescript"]
    }
  });
  if (!ast) throw new Error(`Failed to parse ${filename}`);
  return ast as unknown as AstNode;
}

export function walkAst(node: unknown, visit: (node: AstNode) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  const ast = node as AstNode;
  if (typeof ast.type === "string") visit(ast);
  for (const [key, value] of Object.entries(ast)) {
    if (key === "loc" || key === "comments" || key === "leadingComments" || key === "trailingComments") continue;
    if (value && typeof value === "object") walkAst(value, visit);
  }
}

/** Static imports, re-exports, and literal dynamic `import()` specifiers. */
export function importSpecifiers(ast: AstNode): string[] {
  const specs: string[] = [];
  walkAst(ast, (node) => {
    if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
      const value = (node.source as AstNode | null | undefined)?.value;
      if (typeof value === "string") specs.push(value);
    } else if (node.type === "CallExpression" && (node.callee as AstNode).type === "Import") {
      const arg = (node.arguments as AstNode[])[0];
      if (arg?.type === "StringLiteral") specs.push(arg.value as string);
    } else if (node.type === "ImportExpression") {
      const arg = node.source as AstNode | undefined;
      if (arg?.type === "StringLiteral") specs.push(arg.value as string);
    }
  });
  return specs;
}

export async function walkFiles(dir: string, pattern: RegExp, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkFiles(full, pattern, out);
    else if (pattern.test(entry.name)) out.push(full);
  }
  return out;
}

/** Parses every matching file under `roots` (relative to `base`). Skips files without `needle` when given. */
export async function parseTree(base: string, roots: string[], pattern: RegExp, needle?: string): Promise<SourceFile[]> {
  const files = (await Promise.all(roots.map((root) => walkFiles(path.join(base, root), pattern)))).flat();
  const parsed: SourceFile[] = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    if (needle && !source.includes(needle)) continue;
    parsed.push({ file, rel: path.relative(base, file), source, ast: parseSource(file, source) });
  }
  return parsed;
}
