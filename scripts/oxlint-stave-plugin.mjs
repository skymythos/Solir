const ALLOWED_JSX_LITERALS = new Set([
  "Solir", "⌘K", "Local", "Demo", "solird", "dir", "ms", "JSONL · Zero SQLite",
  "INV-09 SecuritySurface", "INV-12 Clean", "INV-13 Verified", "14.2k / 200k",
  "14,210 / 200,000", "~/.solir/runs/", "Claude Code", "Codex CLI", "Gemini CLI",
  "Auto Router", "solir-mcp (Builtin)", "MCP Server", "pqc-updater (TUF + ML-DSA-87)",
  "Security Core",
]);

const USER_FACING_ATTRS = new Set(["placeholder", "aria-label", "title"]);
const SECRET_FIELD_NAME_RE = /^(?:apiKey|api_key|secret|clientSecret|accessToken|authToken|password)$/i;
const LOGIC_BOUNDARY_NODES = new Set([
  "BlockStatement", "FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression",
  "VariableDeclarator", "ReturnStatement", "ExpressionStatement", "AssignmentExpression", "Program",
]);
const WRAPPER_EXPR_TYPES = new Set([
  "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression",
  "TSTypeAssertion", "ParenthesizedExpression", "ChainExpression",
]);
const ALLOCATING_ARRAY_METHODS = new Set(["filter", "map"]);
const ALLOCATING_OBJECT_METHODS = new Set(["keys", "values", "entries"]);

function isHardcodedProse(raw) {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || ALLOWED_JSX_LITERALS.has(text)) return false;
  if (/^[\s0-9+\-.:/·()⌘⌃⌥⇧%#]+$/.test(text)) return false;
  return /[a-zA-Z]{2,}|[\u4e00-\u9fff]/.test(text);
}

function isDirectJsxExpression(node) {
  let cur = node.parent;
  while (cur) {
    if (cur.type === "JSXExpressionContainer") return true;
    if (LOGIC_BOUNDARY_NODES.has(cur.type)) return false;
    cur = cur.parent;
  }
  return false;
}

function getPropertyKeyName(keyNode, computed) {
  if (computed || !keyNode) return null;
  if (keyNode.type === "Identifier") return keyNode.name;
  if (keyNode.type === "Literal" && typeof keyNode.value === "string") return keyNode.value;
  return null;
}

function matchesCalleeName(callee, target) {
  if (!callee) return false;
  if (callee.type === "Identifier") return callee.name === target;
  return callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && callee.property.name === target;
}

function isSliceHookCall(node) {
  if (!node || node.type !== "CallExpression" || node.arguments.length === 0) return false;
  return matchesCalleeName(node.callee, "useSlice") || matchesCalleeName(node.callee, "useOptionalSlice");
}

function isFnExpr(node) {
  return Boolean(node && (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression"));
}

function unwrapExpr(node) {
  let cur = node;
  while (cur && WRAPPER_EXPR_TYPES.has(cur.type)) {
    cur = cur.expression;
  }
  return cur;
}

function walkSubtree(node, visitor) {
  if (!node || typeof node !== "object") return;
  if (isFnExpr(node) || node.type === "FunctionDeclaration") return;
  visitor(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent" || !value) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === "string") walkSubtree(item, visitor);
      }
      continue;
    }
    if (typeof value === "object" && typeof value.type === "string") {
      walkSubtree(value, visitor);
    }
  }
}

function collectReturnedExpressions(fnNode) {
  if (!isFnExpr(fnNode)) return [];
  if (fnNode.body.type !== "BlockStatement") return [fnNode.body];
  const out = [];
  for (const stmt of fnNode.body.body) {
    walkSubtree(stmt, (n) => {
      if (n.type === "ReturnStatement" && n.argument) out.push(n.argument);
    });
  }
  return out;
}

function isAllocatingSelectorExpr(rawNode) {
  const node = unwrapExpr(rawNode);
  if (!node) return false;
  if (node.type === "ObjectExpression" || node.type === "ArrayExpression") return true;
  if (node.type !== "CallExpression") return false;
  const callee = unwrapExpr(node.callee);
  if (!callee || callee.type !== "MemberExpression" || callee.computed) return false;
  if (callee.property.type !== "Identifier") return false;
  const method = callee.property.name;
  if (ALLOCATING_ARRAY_METHODS.has(method)) return true;
  const obj = unwrapExpr(callee.object);
  return Boolean(obj && obj.type === "Identifier" && obj.name === "Object" && ALLOCATING_OBJECT_METHODS.has(method));
}

function isHotMapMember(rawNode, paramName) {
  const node = unwrapExpr(rawNode);
  if (!node) return false;
  if (node.type === "LogicalExpression") return isHotMapMember(node.left, paramName);
  if (node.type !== "MemberExpression" || node.computed) return false;
  const obj = unwrapExpr(node.object);
  return Boolean(
    obj &&
      obj.type === "Identifier" &&
      obj.name === paramName &&
      node.property.type === "Identifier" &&
      node.property.name === "blocksById"
  );
}

function findHotMapReturnNode(fnNode) {
  if (!isFnExpr(fnNode) || !Array.isArray(fnNode.params) || fnNode.params.length === 0) return null;
  const param = fnNode.params[0];
  if (!param || param.type !== "Identifier") return null;
  for (const expr of collectReturnedExpressions(fnNode)) {
    if (isHotMapMember(expr, param.name)) return expr;
  }
  return null;
}

function collectInlineFallbackLiterals(fnNode) {
  if (!isFnExpr(fnNode)) return [];
  const out = [];
  walkSubtree(fnNode.body, (n) => {
    if (n.type !== "LogicalExpression") return;
    if (n.operator !== "??" && n.operator !== "||") return;
    const right = unwrapExpr(n.right);
    if (right && (right.type === "ArrayExpression" || right.type === "ObjectExpression")) {
      out.push(n.right);
    }
  });
  return out;
}

function getSingleReturnedIdentifier(body) {
  if (body.type === "Identifier") return body.name;
  if (body.type !== "BlockStatement" || body.body.length !== 1) return null;
  const stmt = body.body[0];
  if (stmt.type !== "ReturnStatement" || !stmt.argument || stmt.argument.type !== "Identifier") return null;
  return stmt.argument.name;
}

function isIdentitySelectorFn(fnNode) {
  if (!isFnExpr(fnNode) || !Array.isArray(fnNode.params) || fnNode.params.length !== 1) return false;
  const param = fnNode.params[0];
  if (!param || param.type !== "Identifier") return false;
  return getSingleReturnedIdentifier(fnNode.body) === param.name;
}

function isStaveIntentOrControllerFile(filename) {
  const normalized = String(filename || "").replace(/\\/g, "/");
  if (normalized.endsWith("/secretsController.ts")) return false;
  return normalized.includes("/packages/stave/src/intents/") || normalized.includes("/packages/stave/src/controllers/");
}

function hasKindKey(nodes, expectedType) {
  if (!Array.isArray(nodes)) return false;
  for (const item of nodes) {
    if (item.type === expectedType && getPropertyKeyName(item.key, item.computed) === "kind") return true;
  }
  return false;
}

function isReqInitPropertyValue(objNode) {
  const parent = objNode.parent;
  if (!parent || parent.type !== "Property" || parent.value !== objNode) return false;
  return getPropertyKeyName(parent.key, parent.computed) === "reqInit";
}

function isRestrictedSecretObject(objNode, filename) {
  if (hasKindKey(objNode.properties, "Property")) return true;
  if (objNode.parent && objNode.parent.type === "CallExpression" && matchesCalleeName(objNode.parent.callee, "dispatch")) return true;
  if (isReqInitPropertyValue(objNode)) return true;
  return isStaveIntentOrControllerFile(filename);
}

function reportSecretEntries(context, entries, expectedType) {
  for (const entry of entries) {
    if (entry.type !== expectedType) continue;
    const name = getPropertyKeyName(entry.key, entry.computed);
    if (name && SECRET_FIELD_NAME_RE.test(name)) {
      context.report({ node: entry, messageId: "rawSecretIntent", data: { field: name } });
    }
  }
}

export default {
  meta: { name: "stave" },
  rules: {
    "no-logic-ternary": {
      meta: {
        type: "problem",
        docs: { description: "Ban ternary ConditionalExpressions outside direct JSX render/prop expressions." },
        messages: {
          noLogicTernary: "Ternary expressions are banned outside direct JSX prop/render expressions. Use guard clauses (early return), an exhaustive Record lookup table, or a small helper function.",
        },
        schema: [],
      },
      create(context) {
        return {
          ConditionalExpression(node) {
            if (!isDirectJsxExpression(node)) context.report({ node, messageId: "noLogicTernary" });
          },
        };
      },
    },
    "no-switch": {
      meta: {
        type: "problem",
        docs: { description: "INV-06: Ban switch statements in product React code." },
        messages: {
          noSwitch: "INV-06: switch statements are banned in product React code. Use a compile-time exhaustive Record<Union['kind'], Handler> lookup table.",
        },
        schema: [],
      },
      create(context) {
        return {
          SwitchStatement(node) {
            context.report({ node, messageId: "noSwitch" });
          },
        };
      },
    },
    "no-hardcoded-ui-copy": {
      meta: {
        type: "problem",
        docs: { description: "i18n Gate 3: Ban raw hardcoded user-facing prose in product React JSX." },
        messages: {
          hardcodedCopy: 'i18n Gate 3: Hardcoded UI text "{{text}}" is banned in product components. Add a key in packages/i18n and render via t(...).',
        },
        schema: [],
      },
      create(context) {
        return {
          JSXText(node) {
            if (isHardcodedProse(node.value)) {
              context.report({ node, messageId: "hardcodedCopy", data: { text: node.value.replace(/\s+/g, " ").trim().slice(0, 48) } });
            }
          },
          JSXAttribute(node) {
            const name = node.name && node.name.name;
            if (!USER_FACING_ATTRS.has(name)) return;
            if (!node.value || node.value.type !== "Literal" || typeof node.value.value !== "string") return;
            if (isHardcodedProse(node.value.value)) {
              context.report({ node: node.value, messageId: "hardcodedCopy", data: { text: node.value.value.slice(0, 48) } });
            }
          },
        };
      },
    },
    "no-full-store-slice": {
      meta: {
        type: "problem",
        docs: { description: "INV-07: Ban useSlice((s) => s) full-store identity selectors." },
        messages: {
          fullStoreSlice: "INV-07: useSlice identity selector subscribes to the entire StaveState on every mutation. Select atomic fields instead.",
        },
        schema: [],
      },
      create(context) {
        return {
          CallExpression(node) {
            if (!matchesCalleeName(node.callee, "useSlice") || node.arguments.length === 0) return;
            if (isIdentitySelectorFn(node.arguments[0])) context.report({ node: node.arguments[0], messageId: "fullStoreSlice" });
          },
        };
      },
    },
    "no-allocating-slice-selector": {
      meta: {
        type: "problem",
        docs: { description: "INV-07: Ban useSlice/useOptionalSlice selectors returning fresh objects, arrays, or filter/map/Object.keys/values/entries allocations." },
        messages: {
          allocatingSliceSelector: "INV-07: useSlice/useOptionalSlice selector allocates a fresh object/array per snapshot, causing React useSyncExternalStore render loops. Select stable slices and derive in component render.",
        },
        schema: [],
      },
      create(context) {
        return {
          CallExpression(node) {
            if (!isSliceHookCall(node)) return;
            const selector = node.arguments[0];
            for (const expr of collectReturnedExpressions(selector)) {
              if (isAllocatingSelectorExpr(expr)) {
                context.report({ node: expr, messageId: "allocatingSliceSelector" });
              }
            }
          },
        };
      },
    },
    "no-hot-map-slice": {
      meta: {
        type: "problem",
        docs: { description: "INV-07: Ban direct useSlice/useOptionalSlice subscriptions to the hot blocksById map." },
        messages: {
          hotMapSlice: "INV-07: Direct subscription to hot s.blocksById re-renders on every streaming token. Subscribe to blockDescriptorsBySession or useBlock(blockId) instead.",
        },
        schema: [],
      },
      create(context) {
        return {
          CallExpression(node) {
            if (!isSliceHookCall(node)) return;
            const badNode = findHotMapReturnNode(node.arguments[0]);
            if (badNode) context.report({ node: badNode, messageId: "hotMapSlice" });
          },
        };
      },
    },
    "no-inline-fallback-literal-in-slice": {
      meta: {
        type: "problem",
        docs: { description: "INV-07: Ban inline [] or {} fallbacks via ?? or || inside useSlice/useOptionalSlice selectors." },
        messages: {
          inlineFallbackLiteral: "INV-07: Inline [] or {} fallback inside useSlice/useOptionalSlice allocates a fresh reference per snapshot. Hoist a frozen module-level EMPTY_* constant instead.",
        },
        schema: [],
      },
      create(context) {
        return {
          CallExpression(node) {
            if (!isSliceHookCall(node)) return;
            for (const litNode of collectInlineFallbackLiterals(node.arguments[0])) {
              context.report({ node: litNode, messageId: "inlineFallbackLiteral" });
            }
          },
        };
      },
    },
    "no-raw-secret-intent": {
      meta: {
        type: "problem",
        docs: { description: "P2: Ban raw apiKey/secret fields in Stave dispatch intents and Clef RPC payloads." },
        messages: {
          rawSecretIntent: 'P2: Raw secret field "{{field}}" is banned in Stave intents / Clef RPC payloads. Route secrets exclusively via secrets.set -> secureStorage.setSecret.',
        },
        schema: [],
      },
      create(context) {
        const filename = context.filename || context.getFilename();
        const inIntents = String(filename || "").replace(/\\/g, "/").includes("/packages/stave/src/intents/");
        return {
          ObjectExpression(node) {
            if (isRestrictedSecretObject(node, filename)) reportSecretEntries(context, node.properties, "Property");
          },
          TSTypeLiteral(node) {
            if (inIntents || hasKindKey(node.members, "TSPropertySignature")) {
              reportSecretEntries(context, node.members, "TSPropertySignature");
            }
          },
        };
      },
    },
  },
};
