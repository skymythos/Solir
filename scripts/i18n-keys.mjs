export function toCamel(key) {
  return key.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((p, i) => {
    if (i === 0) return p[0].toLowerCase() + p.slice(1);
    return p[0].toUpperCase() + p.slice(1);
  }).join("");
}

export function toPascal(key) {
  const c = toCamel(key);
  return c[0].toUpperCase() + c.slice(1);
}

export function toUpperSnake(key) {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase();
}
