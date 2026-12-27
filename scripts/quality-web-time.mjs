import ts from "typescript";
import { localValue, memberName, name, unwrap } from "./quality-web-nodes.mjs";
const k = ts.SyntaxKind;
const clock = "packages/stave/src/scheduler/clock.ts";
const schedulingOwners = new Set([
  clock,
  "packages/stave/src/scheduler/index.ts",
  "packages/stave/src/clef/deadlines.ts",
]);
const rawTimers = new Set([
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "setImmediate",
  "setDeadline",
  "setReadTimeout",
  "setWriteTimeout",
  "withTimeout",
  "withDeadline",
  "timeoutAfter",
  "waitForTimeoutMs",
  "waitForTimeout",
  "sleep",
  "delay",
  "timeout",
  "timeoutSignal",
  "scheduleOnce",
]);
export const timerOptions =
  /^(?:(?:request|connect|read|write|idle|socket|client|signal|abort|handshake)[_-]?)?(?:timeout|deadline)(?:[_-]?(?:ms|millis|milliseconds|seconds|at))?$/iu;
const terminalStates =
  /(?:^|[.:/_-])(?:ok|success|succeeded|finished|done|complete|completed|ready|connected|accepted|confirmed)$/iu;
export function displayOrBoundary(path, policy, value) {
  if (
    path === "packages/ui-react/src/primitives/editorComparison.ts" &&
    policy === "editorDiffBudget"
  )
    return true;
  if (
    path === "packages/stave/src/clef/extensibilityMappers.ts" &&
    ts.isPropertyAccessExpression(value) &&
    value.getText() === "pb.timeoutMs"
  )
    return true;
  if (
    path === "packages/ui-react/src/components/conversation/DelegatedTasks.tsx" &&
    ts.isCallExpression(value) &&
    name(value.expression) === "completionNoticeUntil"
  )
    return true;
  if (path === "packages/ui-react/src/components/workbench/browser/BrowserFailurePage.tsx")
    return (
      ts.isCallExpression(value) &&
      name(value.expression) === "t" &&
      value.arguments[0]?.text === "page.timeout"
    );
  return (
    path === "packages/ui-react/src/components/workbench/useCodeNavigation.ts" &&
    ts.isStringLiteralLike(value) &&
    value.text === "codeNav.timeout"
  );
}

function timerUse(node, ctx) {
  const method = memberName(node, ctx.checker);
  if (!rawTimers.has(method)) return;
  if (
    ctx.path === clock &&
    ["setTimeout", "clearTimeout"].includes(method) &&
    ts.findAncestor(node, ts.isFunctionDeclaration)?.name?.text === "scheduleOnce"
  )
    return;
  if (method === "scheduleOnce" && schedulingOwners.has(ctx.path)) return;
  const parent = node.parent;
  if (ts.isIdentifier(node)) {
    if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return;
    if (ts.isPropertySignature(parent) || ts.isParameter(parent) || ts.isTypeReferenceNode(parent))
      return;
  }
  if (
    ["delay", "timeout", "sleep"].includes(method) &&
    !(ts.isCallExpression(parent) && parent.expression === node)
  ) {
    if (ts.isIdentifier(node) && !ts.isImportSpecifier(parent) && !ts.isBindingElement(parent))
      return;
    if (ts.isIdentifier(node) && ts.isBindingElement(parent) && !parent.propertyName) return;
    if (
      ts.isPropertyAccessExpression(node) &&
      name(node.expression) !== "AbortSignal" &&
      !ts.isVariableDeclaration(parent) &&
      !ts.isCallExpression(parent)
    )
      return;
  }
  ctx.report("time-boundary", node, "Use a named scheduler or transport policy for " + method);
}

function staticSuccess(node, checker, seen = new Set()) {
  node = localValue(node, checker);
  if (!node || seen.has(node)) return false;
  seen.add(node);
  if (node.kind === k.TrueKeyword) return true;
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const value = checker.getTypeAtLocation(node);
    return (
      value.intrinsicName === "true" ||
      (value.isStringLiteral() && terminalStates.test(value.value))
    );
  }
  if (ts.isStringLiteralLike(node)) return terminalStates.test(node.text);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.some((p) => {
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return false;
      if (
        !/^(?:ok|success|done|ready|state|status|connected|kind|type|event|action)$/iu.test(
          memberName(p.name, checker)
        )
      )
        return false;
      return staticSuccess(p.initializer ?? p.name, checker, seen);
    });
  return false;
}

function checkOutcome(call, arg, method, ctx) {
  const executor = ts.findAncestor(call, ts.isNewExpression);
  let resolver = "";
  if (executor && name(executor.expression) === "Promise")
    resolver = name(executor.arguments?.[0]?.parameters?.[0]?.name);
  function confirms(expr) {
    const value = name(localValue(expr, ctx.checker)) || name(expr);
    return value && (value === resolver || /^(?:resolve|succeed|confirmSuccess)$/u.test(value));
  }
  function inspect(n) {
    if (ts.isFunctionLike(n)) return;
    if (
      ts.isCallExpression(n) &&
      (confirms(n.expression) ||
        n.arguments.some(
          (v) =>
            ts.isObjectLiteralExpression(localValue(v, ctx.checker)) &&
            staticSuccess(v, ctx.checker)
        ) ||
        (/^(?:set|mark)(?:Ready|Done|Connected|Success|State|Status)$/iu.test(name(n.expression)) &&
          staticSuccess(n.arguments[0], ctx.checker)))
    ) {
      ctx.report("timer-success", arg, method + " cannot confirm successful completion");
      return;
    }
    if (ts.isReturnStatement(n) && staticSuccess(n.expression, ctx.checker))
      ctx.report("timer-success", arg, "An elapsed delay cannot return success");
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === k.EqualsToken &&
      /^(?:ok|status|state|ready|success)$/iu.test(name(n.left)) &&
      staticSuccess(n.right, ctx.checker)
    )
      ctx.report("timer-success", arg, "Use a matching receipt to confirm success");
    ts.forEachChild(n, inspect);
  }
  if (ts.isStatement(arg)) return inspect(arg);
  const callback = localValue(arg, ctx.checker);
  if (confirms(arg))
    return ctx.report("timer-success", arg, "An elapsed delay cannot fulfill the request");
  if (!ts.isFunctionLike(callback) || !callback.body) return;
  if (!ts.isBlock(callback.body) && staticSuccess(callback.body, ctx.checker)) {
    ctx.report("timer-success", arg, "An elapsed delay cannot produce a successful result");
    return;
  }
  inspect(callback.body);
}

function checksElapsed(expr) {
  const test = unwrap(expr);
  if (!ts.isBinaryExpression(test)) return false;
  const op = test.operatorToken.kind;
  let clock;
  if ([k.GreaterThanToken, k.GreaterThanEqualsToken].includes(op)) clock = unwrap(test.left);
  if ([k.LessThanToken, k.LessThanEqualsToken].includes(op)) clock = unwrap(test.right);
  if (!clock) return false;
  if (ts.isBinaryExpression(clock) && clock.operatorToken.kind === k.MinusToken)
    clock = unwrap(clock.left);
  return ts.isCallExpression(clock) && name(clock.expression) === "now";
}

function derivesDeadline(value, checker, seen = new Set()) {
  const n = unwrap(value);
  if (!n || seen.has(n)) return false;
  seen.add(n);
  if (ts.isNumericLiteral(n) || ts.isBinaryExpression(n)) return true;
  if (ts.isCallExpression(n) && name(n.expression) === "now") return true;
  if (!ts.isIdentifier(n)) return false;
  const decl = checker.getSymbolAtLocation(n)?.valueDeclaration;
  return Boolean(
    decl && ts.isVariableDeclaration(decl) && derivesDeadline(decl.initializer, checker, seen)
  );
}
export function checkTimer(n, ctx) {
  if (ts.isIfStatement(n) && checksElapsed(n.expression))
    checkOutcome(n, n.thenStatement, "Elapsed time", ctx);
  if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n))
    timerUse(n, ctx);
  if (
    ts.isStringLiteralLike(n) &&
    !schedulingOwners.has(ctx.path) &&
    /^(?:(?:node:)?timers(?:\/promises)?|.*\/scheduler\/clock(?:\.[jt]s)?)$/u.test(n.text)
  )
    ctx.report("time-boundary", n, "Import the scheduling boundary");

  if (ts.isJsxAttribute(n) && timerOptions.test(name(n.name)) && n.initializer) {
    const value = n.initializer.expression ?? n.initializer;
    if ([k.TrueKeyword, k.FalseKeyword].includes(value.kind)) return;
    ctx.report("time-boundary", n, "Use a named boundary for timer properties");
  }
}
export function checkTimedCall(node, method, ctx) {
  const callee = localValue(node.expression, ctx.checker);
  let target = callee;
  if (
    ts.isCallExpression(callee) &&
    ts.isPropertyAccessExpression(callee.expression) &&
    callee.expression.name.text === "bind"
  )
    target = localValue(callee.expression.expression, ctx.checker);
  method = memberName(target, ctx.checker) || method;
  if (method === "onExpiry" && derivesDeadline(node.arguments?.[0], ctx.checker))
    ctx.report(
      "time-boundary",
      node,
      "Use the original expiration from the receipt or its scheduling owner"
    );
  if (["wait", "waitAsync"].includes(method) && name(target.expression) === "Atomics")
    ctx.report("time-boundary", node, "Wait for a receipt at the transport boundary");
  if (
    ["schedule", "onExpiry", "scheduleOnce", "setTimeout", "setInterval", "watchClock"].includes(
      method
    )
  ) {
    if (
      method === "schedule" &&
      node.arguments?.length &&
      ts.isNumericLiteral(unwrap(node.arguments[0]))
    )
      ctx.report("time-boundary", node, "Select a named scheduler action");
    let handler = node.arguments?.at(-1);
    if (["setTimeout", "setInterval"].includes(method)) handler = node.arguments[0];
    if (handler) checkOutcome(node, handler, method, ctx);
  }
}
