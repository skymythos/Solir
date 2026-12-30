import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Language, Parser } from "web-tree-sitter";
import { limitField, wireField } from "./quality-values.mjs";

const grammars = {
  ".swift": import.meta.resolve("@repomix/tree-sitter-wasms/out/tree-sitter-swift.wasm"),
  ".rs": import.meta.resolve("@repomix/tree-sitter-wasms/out/tree-sitter-rust.wasm"),
  ".kt": import.meta.resolve("@repomix/tree-sitter-wasms/out/tree-sitter-kotlin.wasm"),
};
const languages = new Map();

async function parserFor(extension) {
  await Parser.init();
  const grammar = grammars[extension];
  if (!languages.has(extension)) {
    languages.set(extension, Language.load(fileURLToPath(grammar)));
  }
  const parser = new Parser();
  parser.setLanguage(await languages.get(extension));
  return parser;
}

function mask(text) {
  return text.replace(/[^\n]/g, " ");
}

function compatibleSource(extension, source) {
  if (extension === ".rs") return source.replace(/&raw\b(?!\s+(?:mut|const)\b)/gu, "&arg");
  if (extension !== ".swift") return source;
  return source
    .replace(/^#![^\n]*/u, mask)
    .replace(/^[ \t]*#(?:if|elseif|else|endif)\b[^\n]*/gmu, mask)
    .replace(/#(?:un)?available\([^)]*\)/gu, (x) => "true" + mask(x.slice(4)))
    .replace(/#"""[\s\S]*?"""#/gu, (x) => " " + x.slice(1, -1) + " ")
    .replace(/#"[^\n]*?"#/gu, (x) => '"' + mask(x.slice(1, -1)) + '"');
}

const boundaries = new Map([
  ["apps/desktop/src-tauri/src/native_wait.rs:host_reply", ["recv_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:host_connection", ["set_write_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:host_handshake", ["set_read_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:poll_host", ["park_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:next_drain_probe", ["park_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:next_update_check", ["sleep"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:update_client", ["connect_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:request", ["timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:receive", ["recv_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:transcript", ["recv_timeout"]],
  ["apps/desktop/src-tauri/src/native_wait.rs:observe", ["park_timeout"]],
  ["apps/desktop/native/solir-speech/Receipt.swift:wait", ["wait"]],
  ["apps/desktop/native/browser-transfers.swift:scheduleProgress", ["sleep"]],
  ["apps/desktop/native/media.swift:mediaTree", ["AXUIElementSetMessagingTimeout"]],
]);
const timerMethods = new Set([
  "timer",
  "Timer",
  "timerTask",
  "fixedRateTimer",
  "makeTimerSource",
  "interval",
  "interval_at",
  "timeoutInterval",
  "connect_timeout",
  "with_timeout",
  "set_timeout",
  "setTimeout",
  "setReadTimeout",
  "setConnectTimeout",
  "setWriteTimeout",
  "scheduleAtFixedRate",
  "scheduleWithFixedDelay",
  "wait_timeout",
  "wait_timeout_while",
  "awaitTimeout",
  "sleep",
  "sleep_until",
  "sleep_for",
  "park_timeout",
  "recv_timeout",
  "recv_deadline",
  "set_read_timeout",
  "set_write_timeout",
  "timeout",
  "timeout_at",
  "timeLimit",
  "delay",
  "withTimeout",
  "withTimeoutOrNull",
  "orTimeout",
  "completeOnTimeout",
  "postDelayed",
  "sendMessageDelayed",
  "scheduledTimer",
  "asyncAfter",
  "usleep",
  "nanosleep",
  "AXUIElementSetMessagingTimeout",
]);
const timingField =
  /^(?:(?:connect|read|write|request|resource|call|socket)?timeout(?:ms|millis|seconds)?|timeoutInterval(?:ForRequest|ForResource)?)$/iu;
const functionTypes = new Set(["function_item", "function_declaration", "init_declaration"]);
const branches = new Set(["if_statement", "if_expression"]);
const statementBlocks = new Set(["block", "statements", "expression_statement", "function_body"]);
const literalTypes = new Set([
  "integer_literal",
  "number_literal",
  "real_literal",
  "float_literal",
  "hex_literal",
  "oct_literal",
]);
const comparisons = new Set([
  "comparison_expression",
  "equality_expression",
  "binary_expression",
  "infix_expression",
]);
const assignments = new Set([
  "assignment",
  "assignment_expression",
  "property_declaration",
  "let_declaration",
  "value_argument",
  "field_initializer",
]);
const identifiers = /[A-Za-z_][A-Za-z0-9_]*$/u;

function functionName(node) {
  const field = node.childForFieldName("name");
  if (field) return field.text;
  return (
    node.namedChildren.find((x) => ["identifier", "simple_identifier"].includes(x.type))?.text ?? ""
  );
}

function isTest(node) {
  if (!["mod_item", "function_item"].includes(node.type)) return false;
  let prev = node.previousNamedSibling;
  while (prev?.type === "attribute_item") {
    if (/^#\[\s*(?:test|cfg\(test\))\s*\]$/u.test(prev.text)) return true;
    prev = prev.previousNamedSibling;
  }
  return false;
}

function exits(block) {
  if (
    [
      "return_expression",
      "throw_expression",
      "break_expression",
      "continue_expression",
      "control_transfer_statement",
    ].includes(block?.type)
  )
    return true;
  const last = block?.lastNamedChild;
  if (!last) return false;
  if (last.type === "expression_statement") return exits(last);
  return /^(?:return|throw|continue|break)\b/u.test(last.text);
}

function checkBranch(node, report) {
  const condition = node.childForFieldName("condition");
  if (condition && elapsed(condition)) {
    const consequence = node.childForFieldName("consequence") ?? condition.nextNamedSibling;
    if (consequence) checkElapsedOutcome(consequence, report);
  }
  const children = node.namedChildren;
  const index = node.children.findIndex((c) => c.type === "else" || c.type === "else_clause");
  if (index < 0) return;
  const prior = node.child(index - 1);
  let body = prior;
  if (prior?.type === "}") body = prior.previousNamedSibling;
  if (statementBlocks.has(node.parent.type) && exits(body))
    report("guard-clause-else", node, "Use a guard after an early exit");
  let n = children.at(-1);
  if (n?.type === "else_clause") n = n.lastNamedChild;
  let count = 0;
  while (n && branches.has(n.type)) {
    count++;
    n = n.lastNamedChild;
    if (n?.type === "else_clause") n = n.lastNamedChild;
  }
  if (count > 2) report("branch-chain", node, "Use at most two else-if branches");
}

function elapsed(condition) {
  if (condition.type === "let_condition")
    return (
      /^Err\s*\(/u.test(condition.firstNamedChild?.text) &&
      /\b(?:recv_timeout|wait_timeout|timeout)\s*\(/u.test(condition.lastNamedChild?.text)
    );
  const operator = condition.child(1)?.text;
  let clock;
  if ([">", ">="].includes(operator)) clock = condition.firstNamedChild;
  if (["<", "<="].includes(operator)) clock = condition.lastNamedChild;
  if (clock?.type !== "call_expression") return false;
  return /^(?:(?:.*::)?Instant::now|.+\.elapsed|System\.(?:nanoTime|currentTimeMillis)|Date|DispatchTime\.now)$/u.test(
    clock.firstNamedChild.text
  );
}

function checkElapsedOutcome(branch, report) {
  const value = branch.lastNamedChild;
  if (["statements", "block", "expression_statement"].includes(branch.type)) {
    if (value) checkElapsedOutcome(value, report);
    return;
  }
  if (/^(?:return\s+)?(?:true|Ok\(\s*(?:true|\(\))\s*\)|\.success\b.*)$/u.test(branch.text))
    report("timer-success", branch, "An elapsed deadline cannot confirm success");
}

function numericSyntax(node) {
  if (!node) return false;
  if (literalTypes.has(node.type)) return true;
  if (["unary_expression", "prefix_expression", "parenthesized_expression"].includes(node.type))
    return numericSyntax(node.lastNamedChild);
  if (
    ![
      "binary_expression",
      "multiplicative_expression",
      "additive_expression",
      "bitwise_operation",
    ].includes(node.type)
  )
    return false;
  return (
    ["*", "+", "-", "/", "<<", ">>"].includes(node.child(1)?.text) &&
    node.namedChildren.every(numericSyntax)
  );
}

function number(node) {
  if (!numericSyntax(node)) return false;
  if (node.namedChildCount === 1) return number(node.lastNamedChild);
  if (node.namedChildCount > 1) return true;
  let literal = node.text
    .replaceAll("_", "")
    .replace(/(?:i|u|f)(?:8|16|32|64|128|size)$|[lL]$/u, "");
  if (!/^0x/iu.test(literal)) literal = literal.replace(/[fF]$/u, "");
  const value = Number(literal);
  return value !== 0 && value !== 1;
}

function checkField(key, value, report) {
  if (!key || !value) return;
  const name = key.text.match(identifiers)?.[0];
  if (!name) return;
  if (timingField.test(name) && key.type !== "value_argument_label") {
    report("time-boundary", key, "Move the timeout into its transport policy");
  }
  if (limitField.test(name) && number(value))
    report("magic-number", value, "Name the " + name + " limit");
  if (
    wireField.test(name) &&
    ["line_string_literal", "string_literal", "raw_string_literal"].includes(value.type) &&
    value.text.length > 2
  )
    report("wire-literal", value, "Name the " + name + " discriminator");
}

function adjacent(n, side) {
  while (["disjunction_expression", "conjunction_expression"].includes(n?.type)) n = n[side];
  return n;
}

function timerReference(node) {
  if (!node) return false;
  if (
    !["scoped_identifier", "navigation_expression", "callable_reference", "identifier"].includes(
      node.type
    )
  )
    return false;
  const method = node.text.match(identifiers)?.[0];
  if (method === "interval") return node.type === "scoped_identifier";
  return timerMethods.has(method);
}

function checkValues(node, report) {
  if (comparisons.has(node.type)) {
    const op = node.child(1)?.text;
    const left = adjacent(node.firstNamedChild, "lastNamedChild");
    const right = adjacent(node.lastNamedChild, "firstNamedChild");
    if (["<", "<=", ">", ">="].includes(op)) {
      for (const part of [left, right])
        if (number(part)) report("magic-number", part, "Name the threshold");
    }
    if (["==", "!=", "===", "!=="].includes(op)) {
      checkField(left, right, report);
      checkField(right, left, report);
    }
  }
  if (assignments.has(node.type)) {
    const member = node.lastNamedChild;
    if (timerReference(member))
      report("time-boundary", member, "Only the scheduling boundary may bind a timer");
    if (
      node.type === "property_declaration" &&
      /^(?:(?:private|public|internal|static|fileprivate|final)\s+)*(?:let|const val)\s+/u.test(
        node.text
      ) &&
      ["source_file", "class_body", "enum_class_body"].includes(node.parent.type)
    )
      return;
    const children = node.children;
    const before =
      children.find((c) => c.type === "=")?.previousNamedSibling ??
      children.find((c) => c.type === ":")?.previousNamedSibling;
    if (before) checkField(before, node.lastNamedChild, report);
  }
}

function checkCall(node, owner, report) {
  const target = node.firstNamedChild;
  const method = target?.text.match(identifiers)?.[0];
  if (!method) return;
  const args = node.lastNamedChild;
  let values = args;
  if (args.firstNamedChild?.type === "value_arguments") values = args.firstNamedChild;
  const named = values.namedChildren
    .map((arg) => arg.firstNamedChild)
    .filter((n) => n?.type === "value_argument_label");
  const jvmWait =
    ["await", "get", "tryAcquire", "poll", "join", "wait", "sleep"].includes(method) &&
    values.namedChildren.some((n) =>
      /\b(?:TimeUnit|NANOSECONDS|MICROSECONDS|MILLISECONDS|SECONDS|MINUTES|HOURS|DAYS)\b/u.test(
        n.text
      )
    );
  const timedJoin =
    owner.includes(".kt:") && ["join", "wait"].includes(method) && values.namedChildCount > 0;
  const runLoop = method === "run" && named.some((n) => n.text === "until");
  const timed =
    timerMethods.has(method) ||
    timingField.test(method) ||
    jvmWait ||
    timedJoin ||
    runLoop ||
    named.some((n) => timingField.test(n.text));
  if (timed && !boundaries.get(owner)?.includes(method)) {
    report("time-boundary", target, "Use the designated owner of " + method);
  }
  if (timed && /^(?:(?:let|val|var)\s+)?_\s*=/u.test(node.parent?.text ?? ""))
    report("timer-success", node, "Check the wait result");
  if (
    timed &&
    node.parent?.type === "field_expression" &&
    /\.unwrap_or\(\s*(?:true|Ok\()/u.test(node.parent?.parent?.text ?? "")
  )
    report("timer-success", node, "A timeout cannot supply success");
  if (
    ["with_capacity", "take", "limit", "prefix", "min", "max", "clamp", "capacity"].includes(method)
  ) {
    for (const arg of values.namedChildren) {
      let value = arg;
      if (arg.type === "value_argument") value = arg.lastNamedChild;
      if (number(value)) report("magic-number", value, "Name the capacity or bound");
    }
  }
}

function inspect(tree, path) {
  const findings = [];
  const report = (rule, n, message) => {
    const { row, column } = n.startPosition;
    findings.push({
      path,
      line: row + 1,
      column: column + 1,
      rule,
      message,
    });
  };
  function walk(node, fn) {
    if (node.isError || node.isMissing) {
      report("parse", node, "Unrecognized native syntax");
      return;
    }
    if (isTest(node)) return;
    if (functionTypes.has(node.type)) fn = functionName(node);
    if (branches.has(node.type)) checkBranch(node, report);
    if (node.type === "ternary_expression")
      report("ternary", node, "Use a guard or exhaustive mapping");
    if (node.type === "call_expression") checkCall(node, path + ":" + fn, report);
    if (node.type === "use_as_clause" || node.type === "import") {
      const method = node.text.split(/\s+as\s+/u)[0].match(identifiers)?.[0];
      if (timerMethods.has(method)) report("time-boundary", node, "Import the scheduling boundary");
    }
    if (
      node.type === "identifier" &&
      node.parent?.type === "token_tree" &&
      timerMethods.has(node.text) &&
      node.nextNamedSibling?.type === "token_tree"
    ) {
      report("time-boundary", node, "Use the scheduling boundary outside macros");
    }
    checkValues(node, report);
    for (const child of node.namedChildren) walk(child, fn);
  }
  walk(tree.rootNode, "");
  if (tree.rootNode.hasError && !findings.some((f) => f.rule === "parse"))
    report("parse", tree.rootNode, "Invalid syntax");
  return findings;
}

export async function nativeFindings(paths, read = (file) => readFileSync(file, "utf8")) {
  const findings = [];
  for (const [extension, files] of Map.groupBy(paths, extname)) {
    if (!Object.hasOwn(grammars, extension)) continue;
    const parser = await parserFor(extension);
    try {
      for (const path of files) {
        const raw = read(path);
        const tree = parser.parse(compatibleSource(extension, raw));
        if (!tree) throw new Error("Incomplete parse of " + path);
        try {
          findings.push(...inspect(tree, path));
        } finally {
          tree.delete();
        }
      }
    } finally {
      parser.delete();
    }
  }
  return findings;
}
