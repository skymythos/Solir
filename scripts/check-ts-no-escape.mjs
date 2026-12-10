#!/usr/bin/env node
// Solir Zero-Escape Guard for TypeScript / React product code.
// Bans @ts-ignore, @ts-expect-error, eslint-disable, and oxlint-disable
// across hand-written packages/*/src and apps/canvas/src (excluding generated/).

import fs from "node:fs";
import path from "node:path";

const ROOTS = ["packages", "apps/canvas/src", "apps/electron/src"];
const EXCLUDE_SEGMENTS = [
  `${path.sep}generated${path.sep}`,
  `${path.sep}dev-liquid-glass${path.sep}`,
  `${path.sep}node_modules${path.sep}`,
  `${path.sep}dist${path.sep}`,
];
const FORBIDDEN_RE =
  /(@ts-ignore\b|@ts-expect-error\b|eslint-disable(?:-next-line|-line)?\b|oxlint-disable(?:-next-line|-line)?\b)/;

function walk(dir, files) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (EXCLUDE_SEGMENTS.some((seg) => full.includes(seg))) continue;
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      files.push(full);
    }
  }
}

const files = [];
for (const root of ROOTS) {
  walk(path.resolve(process.cwd(), root), files);
}

const violations = [];
for (const file of files) {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(FORBIDDEN_RE);
    if (m) {
      const rel = path.relative(process.cwd(), file);
      violations.push(`${rel}:${i + 1}: forbidden escape directive "${m[1]}"`);
    }
  }
}

if (violations.length > 0) {
  for (const v of violations) console.error(`[ts-zero-escape] ${v}`);
  console.error(`TS-ZERO-ESCAPE FAILED: ${violations.length} violation(s).`);
  process.exit(1);
}

console.log(`TS-ZERO-ESCAPE OK: ${files.length} files checked, 0 escape directives.`);
