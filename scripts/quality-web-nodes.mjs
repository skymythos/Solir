import ts from "typescript";
export function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node))
  )
    node = node.expression;
  return node;
}

export function name(node) {
  const n = unwrap(node);
  if (!n) return "";
  if (ts.isPropertyAccessExpression(n)) return n.name.text;
  if (ts.isElementAccessExpression(n)) return name(n.argumentExpression);
  if (ts.isComputedPropertyName(n)) return name(n.expression);
  if (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) return n.text;
  return "";
}

function stringValue(expr, checker) {
  const n = unwrap(expr);
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = stringValue(n.left, checker);
    const b = stringValue(n.right, checker);
    if (a !== undefined && b !== undefined) return a + b;
    return;
  }
  const type = checker.getTypeAtLocation(n);
  if (type.isStringLiteral()) return type.value;
}

export function memberName(node, checker) {
  const n = unwrap(node);
  if (!n) return "";
  if (ts.isComputedPropertyName(n)) return stringValue(n.expression, checker) ?? "";
  if (ts.isElementAccessExpression(n)) return stringValue(n.argumentExpression, checker) ?? "";
  return name(n);
}

export function localValue(node, checker) {
  let n = unwrap(node);
  const seen = new Set();
  while (n && ts.isIdentifier(n) && !seen.has(n)) {
    seen.add(n);
    const symbol = checker.getSymbolAtLocation(n);
    const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (!decl || decl.getSourceFile() !== node.getSourceFile()) break;
    if (ts.isBindingElement(decl) || ts.isImportSpecifier(decl)) return decl.propertyName ?? n;
    if (ts.isFunctionDeclaration(decl)) return decl;
    if (!ts.isVariableDeclaration(decl) || !decl.initializer) break;
    n = unwrap(decl.initializer);
  }
  return n;
}
