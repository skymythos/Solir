import ts from "typescript";

export const HAN = /\p{Script=Han}/u;
const emoji = /\p{Extended_Pictographic}/u;
const placeholder = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export function placeholders(text) {
  return Array.from(text.matchAll(placeholder), (match) => match[1]).toSorted();
}

export function parseCatalog(file, source, errors) {
  const catalog = JSON.parse(source);
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) {
    throw new Error("[Gate 1] Expected a flat translation object in " + file);
  }
  const parsed = ts.parseJsonText(file, source);
  const seen = new Set();
  for (const item of parsed.statements[0].expression.properties) {
    const key = item.name.text;
    const id = file + ":" + (parsed.getLineAndCharacterOfPosition(item.getStart(parsed)).line + 1);
    if (seen.has(key)) errors.push("[Gate 1] Duplicate translation " + key + " in " + id);
    seen.add(key);
    const value = catalog[key];
    if (!key.trim() || typeof value !== "string" || !value.trim()) {
      throw new Error("[Gate 1] Expected a key and nonempty string in " + id);
    }
    if (/[{}]/.test(value.replace(placeholder, ""))) errors.push("[Gate 1] Malformed placeholder in " + id);
    if (HAN.test(key) || (!file.startsWith("zh-CN/") && HAN.test(value))) errors.push("[Gate 4] Unexpected Han text in " + id);
    if (emoji.test(value)) errors.push("[Gate 3] Replace emoji with a Lucide icon in " + id);
  }
  return catalog;
}

function registerTranslator(node, bindings) {
  if (!ts.isObjectBindingPattern(node.name) || !node.initializer || !ts.isCallExpression(node.initializer)) return;
  const { expression, arguments: args } = node.initializer;
  if (!ts.isIdentifier(expression) || !["useTranslation", "useI18n"].includes(expression.text)) return;
  let namespace = args[0];
  if (namespace && ts.isArrayLiteralExpression(namespace)) namespace = namespace.elements[0];
  for (const item of node.name.elements) {
    if ((item.propertyName ?? item.name).text === "t") bindings.set(item.name.text, namespace?.text ?? "web");
  }
}

function callNamespace(callee, bindings) {
  if (ts.isIdentifier(callee)) return bindings.get(callee.text);
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "t") return "web";
}

function validateCall(call, namespace, catalogs, report) {
  const [key, args] = call.arguments;
  if (!key) return;
  if (ts.isTemplateExpression(key) && key.head.text === "codes:") return;
  if (ts.isTemplateExpression(key) || (ts.isBinaryExpression(key) && key.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
    report("Enumerate translation keys instead of assembling them at runtime");
    return;
  }
  if (!ts.isStringLiteralLike(key)) return;
  const parts = key.text.split(":");
  const name = parts.pop();
  const dictionary = catalogs[parts[0] ?? namespace];
  if (!dictionary || !Object.hasOwn(dictionary, name)) {
    report("Unknown translation " + key.text);
    return;
  }
  if (args && !ts.isObjectLiteralExpression(args)) return;
  const names = new Set();
  for (const property of args?.properties ?? []) {
    if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) return;
    names.add(property.name.text);
  }
  const expected = new Set(placeholders(dictionary[name]));
  if (names.size !== expected.size || ![...expected].every((field) => names.has(field))) {
    report("Placeholder mismatch for " + key.text + " expected [" + [...expected] + "] received [" + [...names] + "]");
  }
}

function jsxCharacter(entity, value) {
  const code = Number(value.replace(/^x/i, "0x"));
  if (code > 0x10ffff) return entity;
  return String.fromCodePoint(code);
}

function checkCopy(node, report) {
  if (!ts.isStringLiteralLike(node) && !ts.isJsxText(node) && !ts.isTemplateLiteralToken(node)) return;
  let text = node.text;
  if (ts.isJsxText(node) || ts.isJsxAttribute(node.parent)) {
    text = text.replace(/&#(x[0-9a-f]+|[0-9]+);/gi, jsxCharacter);
  }
  if (HAN.test(text)) report("Move Han text to packages/i18n/locales/zh-CN");
  if (emoji.test(text)) report("Replace emoji with a Lucide icon");
}

export function webAudit(catalogs, errors) {
  const unused = new Set(Object.keys(catalogs.web));
  function collect(file, source) {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function visit(node, scope) {
      let bindings = scope;
      if (ts.isBlock(node)) bindings = new Map(scope);
      function report(message) {
        const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
        errors.push("[Web] " + file + ":" + line + " " + message);
      }
      checkCopy(node, report);
      if (ts.isVariableDeclaration(node)) registerTranslator(node, bindings);
      if (ts.isCallExpression(node)) {
        const namespace = callNamespace(node.expression, bindings);
        if (namespace) validateCall(node, namespace, catalogs, report);
      }
      if (ts.isStringLiteralLike(node)) {
        const call = node.parent;
        const namespace = ts.isCallExpression(call) && callNamespace(call.expression, bindings);
        if (!namespace || namespace === "web" || node.text.startsWith("web:")) unused.delete(node.text.replace(/^web:/, ""));
      }
      ts.forEachChild(node, (child) => visit(child, bindings));
    }
    visit(ast, new Map([["t", "web"]]));
  }
  function collectPluginFields(file, source) {
    const fields = /^[ \t]*(?:LabelKey|DescriptionKey):[ \t]*"([^"\n]+)"/gm;
    for (const [, key] of source.matchAll(fields)) {
      if (!Object.hasOwn(catalogs.web, key)) {
        errors.push("[Web] " + file + " Unknown translation " + key);
        continue;
      }
      if (placeholders(catalogs.web[key]).length) errors.push("[Web] " + file + " Unexpected placeholder for " + key);
      unused.delete(key);
    }
  }
  function finish() {
    for (const key of unused) errors.push("[Gate 2] Unused web.json key " + key);
  }
  return { collect, collectPluginFields, finish };
}
