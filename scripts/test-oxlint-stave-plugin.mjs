#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-oxlint-selftest-"));

try {
  const baseConfig = JSON.parse(fs.readFileSync(path.join(repoRoot, ".oxlintrc.json"), "utf8"));
  baseConfig.jsPlugins = [path.join(repoRoot, "scripts/oxlint-stave-plugin.mjs")];
  baseConfig.ignorePatterns = [];
  baseConfig.overrides = [];
  const cfgPath = path.join(tmpDir, "oxlint.json");
  fs.writeFileSync(cfgPath, JSON.stringify(baseConfig, null, 2));

  const badFile = path.join(tmpDir, "bad.tsx");
  fs.writeFileSync(
    badFile,
    `declare function useSlice<T>(selector: (s: MockState) => T): T;
declare function useOptionalSlice<T>(selector: (s: MockState) => T, fallback: T): T;

interface MockState {
  readonly blocksById: Record<string, { readonly id: string }>;
  readonly itemsByKey: Record<string, readonly string[]>;
  readonly mapByKey: Record<string, Record<string, string>>;
  readonly items: readonly string[];
  readonly count: number;
}

export function badLogicTernary(flag: boolean): string {
  const label = flag ? "yes" : "no";
  return label;
}

export function badElseReturn(x: number): number {
  if (x > 0) {
    return 1;
  } else {
    return 0;
  }
}

export function badDepth(a: boolean, b: boolean, c: boolean): number {
  if (a) {
    if (b) {
      if (c) {
        return 1;
      }
    }
  }
  return 0;
}

export function BadJsx(props: { mode: "a" | "b" | "c"; ok: boolean; run: (k: string) => void }) {
  return (
    <button
      type="button"
      data-kind={props.mode === "a" ? "1" : props.mode === "b" ? "2" : "3"}
      onClick={() => props.run(props.ok ? "go" : "stop")}
    >
      {props.ok ? "ok" : "no"}
    </button>
  );
}

export function badStoreSelectors(key: string) {
  const obj = useSlice((s) => ({ count: s.count }));
  const arr = useSlice((s) => [s.count]);
  const filtered = useSlice((s) => s.items.filter((x) => x.length > 0));
  const mapped = useOptionalSlice((s) => s.items.map((x) => x.trim()), []);
  const keys = useSlice((s) => Object.keys(s.mapByKey));
  const values = useSlice((s) => Object.values(s.mapByKey));
  const entries = useOptionalSlice((s) => Object.entries(s.mapByKey), []);
  const hot1 = useSlice((s) => s.blocksById);
  const hot2 = useOptionalSlice((s) => s.blocksById, {});
  const lit1 = useSlice((s) => s.itemsByKey[key] ?? []);
  const lit2 = useSlice((s) => s.mapByKey[key] ?? {});
  const lit3 = useSlice((s) => s.itemsByKey[key] || []);
  const lit4 = useOptionalSlice((s) => s.mapByKey[key] || {}, {});
  return { obj, arr, filtered, mapped, keys, values, entries, hot1, hot2, lit1, lit2, lit3, lit4 };
}
`
  );

  const goodFile = path.join(tmpDir, "good.tsx");
  fs.writeFileSync(
    goodFile,
    `declare function useSlice<T>(selector: (s: MockState) => T): T;
declare function useOptionalSlice<T>(selector: (s: MockState) => T, fallback: T): T;

interface MockState {
  readonly blocksById: Record<string, { readonly id: string }>;
  readonly blockDescriptorsBySession: Record<string, readonly string[]>;
  readonly itemsByKey: Record<string, readonly string[]>;
  readonly mapByKey: Record<string, Record<string, string>>;
  readonly items: readonly string[];
  readonly count: number;
}

const EMPTY_LIST: readonly string[] = Object.freeze([]);
const EMPTY_RECORD: Readonly<Record<string, string>> = Object.freeze({});

export type ConditionalType<T> = T extends string ? number : boolean;

export function goodGuard(flag: boolean): string {
  if (flag) return "yes";
  return "no";
}

export function goodDepth(a: boolean, b: boolean): number {
  if (!a) return 0;
  if (b) return 1;
  return 2;
}

export function GoodJsx(props: { active: boolean; title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-active={String(props.active)}
      onClick={props.onClick}
    >
      {props.active && props.title}
      {!props.active && "idle"}
    </button>
  );
}

export function goodStoreSelectors(sessionId: string, blockId: string) {
  const descriptors = useSlice((s) => s.blockDescriptorsBySession[sessionId] ?? EMPTY_LIST);
  const record = useOptionalSlice((s) => s.mapByKey[sessionId] ?? EMPTY_RECORD, EMPTY_RECORD);
  const singleBlock = useSlice((s) => s.blocksById[blockId]);
  const pendingCount = useSlice((s) => Object.values(s.mapByKey).filter((v) => Boolean(v)).length);
  const count = useSlice((s) => s.count ?? 0);
  return { descriptors, record, singleBlock, pendingCount, count };
}
`
  );

  const bin = path.join(repoRoot, "node_modules/.bin/vp");
  const badRes = spawnSync(bin, ["lint", "-c", cfgPath, "--format", "json", badFile], {
    encoding: "utf8",
  });
  const goodRes = spawnSync(bin, ["lint", "-c", cfgPath, "--format", "json", goodFile], {
    encoding: "utf8",
  });

  function diagnostics(result) {
    const { diagnostics } = JSON.parse(result.stdout);
    if (!Array.isArray(diagnostics)) throw new Error("Missing lint diagnostics");
    return diagnostics;
  }
  const badDiags = diagnostics(badRes);
  const goodDiags = diagnostics(goodRes);

  const counts = {};
  for (const d of badDiags) {
    counts[d.code] = (counts[d.code] || 0) + 1;
  }

  const expected = {
    "stave(no-logic-ternary)": 5,
    "eslint(no-else-return)": 1,
    "eslint(max-depth)": 1,
    "eslint(no-nested-ternary)": 1,
    "stave(no-allocating-slice-selector)": 7,
    "stave(no-hot-map-slice)": 2,
    "stave(no-inline-fallback-literal-in-slice)": 4,
  };

  for (const [code, want] of Object.entries(expected)) {
    if ((counts[code] || 0) !== want) {
      console.error(
        `OXLINT-STAVE-SELFTEST FAILED: rule ${code} got ${counts[code] || 0}, want ${want}`,
        counts
      );
      process.exit(1);
    }
  }

  if (goodDiags.length > 0) {
    console.error("OXLINT-STAVE-SELFTEST FAILED: false positives on good.tsx:", goodDiags);
    process.exit(1);
  }

  console.log(
    "OXLINT-STAVE-SELFTEST OK: All TS guard/ternary/store rules catch synthetic violations with 0 false positives."
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
