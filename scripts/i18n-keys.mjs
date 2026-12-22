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

export function auditNativeUsage(catalog, lockedKeys, retired, consumed, errors) {
  for (const [key, index] of Object.entries(retired)) {
    if (!Number.isInteger(index) || lockedKeys[index] !== key || !Object.hasOwn(catalog, key)) {
      errors.push(`[Gate 2] Invalid retired native slot ${index} for "${key}"`);
    }
  }
  for (const key of Object.keys(catalog)) {
    const live = consumed(key);
    const reserved = Object.hasOwn(retired, key);
    if (live && reserved) errors.push(`[Gate 2] Retired native key still referenced: "${key}"`);
    if (!live && !reserved) errors.push(`[Gate 2] Dead native.json key never referenced across any surface: "${key}"`);
  }
}
