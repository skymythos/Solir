import { resolve } from "node:path";
import ts from "typescript";
import { memberName, name, unwrap } from "./quality-web-nodes.mjs";
import { webPolicyFile } from "./quality-sources.mjs";
import {
  checkTimer,
  checkTimedCall,
  timerOptions,
  displayOrBoundary,
} from "./quality-web-time.mjs";
import { limitField, wireField } from "./quality-values.mjs";

const k = ts.SyntaxKind;
const ordering = new Set([
  k.GreaterThanToken,
  k.GreaterThanEqualsToken,
  k.LessThanToken,
  k.LessThanEqualsToken,
]);
const equals = new Set([
  k.EqualsToken,
  k.EqualsEqualsToken,
  k.EqualsEqualsEqualsToken,
  k.ExclamationEqualsToken,
  k.ExclamationEqualsEqualsToken,
]);
const limits = new Set([
  "min",
  "max",
  "clamp",
  "bounded",
  "slice",
  "substring",
  "substr",
  "take",
  "limit",
  "truncate",
  "Array",
  "ArrayBuffer",
  "Uint8Array",
]);

function exits(node) {
  if (ts.isBlock(node)) node = node.statements.at(-1);
  return (
    node &&
    [k.ReturnStatement, k.ThrowStatement, k.ContinueStatement, k.BreakStatement].includes(node.kind)
  );
}

function branches(node, report) {
  if (!node.elseStatement) return;
  if (exits(node.thenStatement))
    report("guard-clause-else", node.elseStatement, "Move the alternative after the early exit");
  if (ts.isIfStatement(node.parent) && node.parent.elseStatement === node) return;
  let depth = 0;
  for (let next = node.elseStatement; next && ts.isIfStatement(next); next = next.elseStatement)
    depth++;
  if (depth > 2) report("branch-chain", node, "Use at most two else-if branches");
}

function arithmetic(n) {
  n = unwrap(n);
  if (ts.isNumericLiteral(n)) return true;
  if (!ts.isBinaryExpression(n)) return false;
  return (
    [
      k.AsteriskToken,
      k.LessThanLessThanToken,
      k.AsteriskAsteriskToken,
      k.PlusToken,
      k.MinusToken,
      k.SlashToken,
    ].includes(n.operatorToken.kind) &&
    arithmetic(n.left) &&
    arithmetic(n.right)
  );
}

function amount(node) {
  let n = unwrap(node);
  if (!n) return;
  if (ts.isPrefixUnaryExpression(n) && [k.MinusToken, k.PlusToken].includes(n.operator))
    n = unwrap(n.operand);
  if (ts.isNumericLiteral(n) && ![0, 1].includes(Number(n.text))) return n;
  if (ts.isBigIntLiteral(n) && BigInt(n.text.replace(/n$/u, "")) > 1n) return n;
  if (ts.isBinaryExpression(n) && arithmetic(n)) return n;
}

function closed(type) {
  if (!type) return false;
  if (type.isUnion()) return type.types.every(closed);
  return Boolean(
    type.flags &
    (ts.TypeFlags.StringLiteral |
      ts.TypeFlags.BooleanLiteral |
      ts.TypeFlags.EnumLike |
      ts.TypeFlags.Undefined |
      ts.TypeFlags.Null)
  );
}

function discriminant(key, ctx) {
  const field = memberName(key, ctx.checker);
  if (wireField.test(field)) return field;
  if (field !== "type" && field !== "kind") return;
  let owner = name(key.expression);
  if (ts.isPropertyAssignment(key.parent)) {
    const source = key.parent.parent.parent;
    if (ts.isVariableDeclaration(source)) owner = name(source.name);
    if (ts.isCallExpression(source)) owner = name(source.expression);
  }
  if (
    /^(?:frame|packet|event|message|msg|intent|envelope|payload|publish|dispatch|emit|notify)$/iu.test(
      owner
    )
  )
    return field;
}

function wireValue(field, node, other, ctx) {
  const val = unwrap(node);
  if (!field || !val || !ts.isStringLiteralLike(val) || !val.text) return;
  const { checker, report } = ctx;
  if (other && closed(checker.getTypeAtLocation(other))) return;
  if (closed(checker.getContextualType(node))) return;
  report("wire-literal", val, "Name or narrow the " + field + " discriminator");
}

function namedPolicy(node) {
  const decl = ts.findAncestor(node, ts.isVariableDeclaration);
  if (
    !decl ||
    !ts.isVariableDeclarationList(decl.parent) ||
    !(decl.parent.flags & ts.NodeFlags.Const)
  )
    return "";
  if (!ts.isVariableStatement(decl.parent.parent)) return "";
  if (!ts.isSourceFile(decl.parent.parent.parent)) {
    if (decl.name === node && /^(?:minimum|maximum)[A-Z]/u.test(name(node))) return name(node);
    return "";
  }
  if (decl.name === node) return name(decl.name);
  const value = decl.initializer;
  if (!value || !ts.isAsExpression(value) || value.type.getText() !== "const") return "";
  if (!ts.isObjectLiteralExpression(value.expression)) return "";
  return name(decl.name);
}

function fieldValue(key, value, ctx, other) {
  if (!key || !value) return;
  const field = memberName(key, ctx.checker);
  const policy = namedPolicy(key);
  if (limitField.test(field) && !policy) checkAmount(value, field, ctx);
  if (!policy || other) wireValue(discriminant(key, ctx), value, other, ctx);
  if (timerOptions.test(field) && !other && !displayOrBoundary(ctx.path, policy, value)) {
    if (
      ts.isVariableDeclaration(key.parent) &&
      ts.isPropertyAccessExpression(value) &&
      /^(?:expiresAt|expiresAtMs|deadline|deadlineMs|timeoutMs)$/u.test(value.name.text)
    )
      return;
    ctx.report("time-boundary", key, "Move " + field + " to its transport boundary");
  }
}

function checkAmount(node, kind, ctx) {
  const value = amount(node);
  if (value) ctx.report("magic-number", value, "Name the " + kind + " limit");
}

function binary(node, ctx) {
  const { left, right, operatorToken: op } = node;
  if (ordering.has(op.kind)) {
    checkAmount(right, "threshold", ctx);
    checkAmount(left, "threshold", ctx);
  }
  if (equals.has(op.kind)) {
    fieldValue(left, right, ctx, left);
    if (op.kind !== k.EqualsToken) fieldValue(right, left, ctx, right);
    if (op.kind === k.EqualsToken && timerOptions.test(memberName(left, ctx.checker)))
      ctx.report("time-boundary", left, "Move timeout configuration to the transport");
  }
  if (
    [k.PlusToken, k.MinusToken].includes(op.kind) &&
    ts.isCallExpression(left) &&
    name(left.expression) === "now"
  ) {
    checkAmount(right, "duration", ctx);
  }
}

function checkCall(node, ctx) {
  const method = name(node.expression);
  if (limits.has(method)) for (const arg of node.arguments ?? []) checkAmount(arg, method, ctx);
  if (!limits.has(method) && node.arguments?.some((v) => amount(v))) {
    const params = ctx.checker.getResolvedSignature(node)?.getParameters();
    for (const [i, arg] of node.arguments.entries()) {
      const param = params?.[i]?.getName();
      if (param && limitField.test(param)) checkAmount(arg, param, ctx);
    }
  }
  checkTimedCall(node, method, ctx);
  const sequence = unwrap(node.expression).expression;
  if (
    ["includes", "indexOf", "lastIndexOf"].includes(method) &&
    sequence &&
    ts.isArrayLiteralExpression(sequence) &&
    node.arguments?.length
  ) {
    const input = node.arguments[0];
    const field = discriminant(input, ctx);
    if (field) for (const item of sequence.elements) wireValue(field, item, input, ctx);
  }
  if (
    ["dispatch", "emit", "call", "notify", "subscribe"].includes(method) &&
    node.arguments?.length
  )
    wireValue(method, node.arguments[0], null, ctx);
}

function productRule(n, ctx) {
  checkTimer(n, ctx);
  if (ts.isJsxAttribute(n) && n.initializer && limitField.test(name(n.name))) {
    const input = n.initializer;
    if (ts.isJsxExpression(input)) checkAmount(input.expression, name(n.name), ctx);
    if (
      ts.isStringLiteral(input) &&
      Number.isFinite(Number(input.text)) &&
      ![0, 1].includes(Math.abs(Number(input.text)))
    )
      ctx.report("magic-number", input, "Name the " + name(n.name) + " limit");
  }
  if (ts.isBinaryExpression(n)) binary(n, ctx);
  if (ts.isPropertyAssignment(n)) fieldValue(n.name, n.initializer, ctx);
  if (ts.isPropertyDeclaration(n) && n.initializer) fieldValue(n.name, n.initializer, ctx);
  if (ts.isParameter(n) && n.initializer) fieldValue(n.name, n.initializer, ctx);
  if (ts.isShorthandPropertyAssignment(n) && timerOptions.test(n.name.text))
    ctx.report("time-boundary", n, "Transport owns timeout configuration");
  if (ts.isVariableDeclaration(n) && n.initializer) {
    fieldValue(n.name, n.initializer, ctx);
    if (
      ts.isArrayBindingPattern(n.name) &&
      ts.isCallExpression(n.initializer) &&
      name(n.initializer.expression) === "useState"
    ) {
      const value = n.name.elements[0];
      if (value && ts.isBindingElement(value) && !closed(ctx.checker.getTypeAtLocation(value.name)))
        fieldValue(value.name, n.initializer.arguments[0], ctx);
    }
  }
  if (ts.isCallExpression(n) || ts.isNewExpression(n)) checkCall(n, ctx);
  if (ts.isSwitchStatement(n)) {
    const field = discriminant(n.expression, ctx);
    for (const clause of n.caseBlock.clauses)
      if (ts.isCaseClause(clause)) wireValue(field, clause.expression, n.expression, ctx);
  }
}

function analyze(source, path, checker) {
  const findings = [];
  function report(rule, node, message) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push({
      rule,
      path,
      line: line + 1,
      column: character + 1,
      message,
    });
  }
  const product = /^(?:packages|apps)\//u.test(path);
  const ctx = { path, checker, report };
  function visit(n) {
    if (ts.isConditionalExpression(n)) report("ternary", n, "Use a guard or exhaustive mapping");
    if (ts.isIfStatement(n)) branches(n, report);
    if (product) productRule(n, ctx);
    ts.forEachChild(n, visit);
  }
  for (const error of source.parseDiagnostics) {
    const { line, character } = source.getLineAndCharacterOfPosition(error.start);
    findings.push({
      rule: "parse",
      path,
      line: line + 1,
      column: character + 1,
      message: ts.flattenDiagnosticMessageText(error.messageText, " "),
    });
  }
  visit(source);
  return findings;
}

export function webFindings(paths, virtual) {
  const files = paths.filter(webPolicyFile);
  const options = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    skipLibCheck: true,
    strict: true,
    noEmit: true,
    types: [],
  };
  const host = ts.createCompilerHost(options, true);
  if (virtual) {
    const sources = new Map(files.map((p) => [resolve(p), virtual(p)]));
    host.fileExists = (p) => sources.has(resolve(p));
    host.readFile = (p) => sources.get(resolve(p));
    host.getSourceFile = (p, target) => {
      const raw = host.readFile(p);
      if (raw !== undefined) return ts.createSourceFile(p, raw, target, true);
    };
  }
  const program = ts.createProgram(files, options, host);
  const checker = program.getTypeChecker();
  return files.flatMap((path) => {
    const source = program.getSourceFile(path);
    if (!source) throw new Error("Incomplete TypeScript analysis for " + path);
    return analyze(source, path, checker);
  });
}
