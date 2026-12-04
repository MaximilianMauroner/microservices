import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type AstNode, parseTree, walkAst } from "../support/source-ast.js";

const toolsRoot = fileURLToPath(new URL("../../", import.meta.url));

/** Reviewed public server functions that intentionally require no browser session. */
const PUBLIC_SERVER_FUNCTIONS = new Set([
  "platform/auth/session.ts:getCurrentPrincipal",
  "products/feedback/server-functions.ts:getPublicFeedbackForm",
  "products/feedback/server-functions.ts:getSharedFeedbackResponse",
  "products/kitchen/server-functions.ts:getKitchenLanguage"
]);

const AUTH_MIDDLEWARE_FACTORIES = new Set([
  "requirePlatformSession",
  "requireSignedInSession",
  "requireProductAccess"
]);

function isAuthMiddlewareExpr(expr: AstNode | undefined, localAuthVars: Set<string>): boolean {
  if (!expr) return false;
  if (expr.type === "Identifier") {
    const name = expr.name as string;
    return AUTH_MIDDLEWARE_FACTORIES.has(name) || localAuthVars.has(name);
  }
  if (expr.type === "CallExpression") {
    const callee = expr.callee as AstNode | undefined;
    if (callee?.type === "Identifier") {
      return AUTH_MIDDLEWARE_FACTORIES.has(callee.name as string);
    }
  }
  return false;
}

function chainStartsWithCreateServerFn(root: AstNode | undefined): boolean {
  let cursor = root;
  while (cursor && cursor.type === "CallExpression") {
    const callee = cursor.callee as AstNode | undefined;
    if (callee?.type === "Identifier" && callee.name === "createServerFn") return true;
    if (callee?.type === "MemberExpression") {
      cursor = callee.object as AstNode | undefined;
    } else {
      break;
    }
  }
  return false;
}

function chainHasAuthMiddleware(root: AstNode | undefined, localAuthVars: Set<string>): boolean {
  let cursor = root;
  while (cursor && cursor.type === "CallExpression") {
    const callee = cursor.callee as AstNode | undefined;
    if (callee?.type === "MemberExpression") {
      const prop = callee.property as AstNode | undefined;
      if (prop?.type === "Identifier" && prop.name === "middleware") {
        const arg = ((cursor.arguments as AstNode[]) ?? [])[0];
        if (arg?.type === "ArrayExpression") {
          const elements = (arg.elements as Array<AstNode | null>) ?? [];
          if (elements.some((el) => el && isAuthMiddlewareExpr(el, localAuthVars))) return true;
        }
      }
      cursor = callee.object as AstNode | undefined;
    } else {
      break;
    }
  }
  return false;
}

describe("server function authorization boundary", () => {
  it("guards every createServerFn with auth middleware unless explicitly public", async () => {
    const discovered = new Set<string>();
    const unguarded: string[] = [];

    for (const { rel, ast } of await parseTree(toolsRoot, ["app", "platform", "products"], /\.(ts|tsx)$/, "createServerFn")) {
      const localAuthVars = new Set<string>();
      walkAst(ast, (node) => {
        if (node.type === "VariableDeclarator") {
          const id = node.id as AstNode | undefined;
          const init = node.init as AstNode | undefined;
          if (id?.type === "Identifier" && isAuthMiddlewareExpr(init, localAuthVars)) {
            localAuthVars.add(id.name as string);
          }
        }
      });

      walkAst(ast, (node) => {
        if (node.type !== "VariableDeclarator") return;
        const id = node.id as AstNode | undefined;
        const init = node.init as AstNode | undefined;
        if (id?.type !== "Identifier" || !chainStartsWithCreateServerFn(init)) return;

        const key = `${rel}:${id.name as string}`;
        discovered.add(key);
        if (!chainHasAuthMiddleware(init, localAuthVars) && !PUBLIC_SERVER_FUNCTIONS.has(key)) {
          unguarded.push(key);
        }
      });
    }

    expect(discovered.size).toBeGreaterThanOrEqual(30);
    expect(unguarded).toEqual([]);
    for (const entry of PUBLIC_SERVER_FUNCTIONS) {
      expect(discovered, `stale PUBLIC_SERVER_FUNCTIONS entry: ${entry}`).toContain(entry);
    }
  });
});
