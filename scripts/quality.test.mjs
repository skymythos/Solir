import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import {
  architecture,
  cochanges,
  layerDependencies,
  staveDependencies,
  staveLayers,
} from "./quality-graph.mjs";
import {
  changedDuplication,
  cloneCoverage,
  compareClones,
  enforceInventory,
  parseChanges,
  production,
} from "./quality.mjs";

test("propagation counts each reachable pair once including self and cycles", () => {
  const graph = architecture([
    { path: "a/main.go", lines: 20, imports: ["b", "b"], references: ["log"] },
    { path: "b/a.go", lines: 5, imports: ["c"], references: ["log"] },
    { path: "b/b.go", lines: 4, imports: ["c"], references: ["log"] },
    { path: "c/main.go", lines: 3, imports: ["b"], references: [] },
  ]);
  assert.equal(graph.propagation, 77.78);
  const b = graph.modules[1];
  assert.deepEqual([b.lines, b.fanIn, b.fanOut, b.vfi, b.vfo, b.cohesion], [9, 2, 1, 3, 2, 100]);
  assert.deepEqual(graph.cycles, [["b", "c"]]);
  assert.equal(graph.largestCyclePercent, 66.67);
  assert.equal(graph.pairs, 7);
  assert.throws(() => architecture([]));
});

test("co-change counts commits, deduplicates files and includes solo changes in the denominator", () => {
  const paths = ["a/x.go", "a/y.go", "b/z.go"];
  const data = cochanges([paths, paths, paths, ["a/y.go"], ["old/file.go"]], new Set(paths));
  assert.deepEqual([data.considered, data.withoutSources, data.sampled, data.broad], [5, 1, 4, 0]);
  assert.deepEqual(data.ranking, [{ a: "a", b: "b", count: 3, overlap: 75 }]);
});

test("retired clones never offset new pairs or extra copies", () => {
  const old = { id: "A B abc" };
  const fresh = { id: "A C abc" };
  assert.deepEqual(compareClones([old, old, fresh], [old.id, "X Y xyz"]), {
    added: [old, fresh],
    removed: 1,
  });
  assert.deepEqual(compareClones([old], [old.id]), { added: [], removed: 0 });
});

test("new lines count once across overlapping clones and skip generated code", () => {
  const patch =
    "+++ b/internal/a.go\n@@ -1,0 +1,10 @@\n@@ -20 +25 @@\n+++ b/internal/a.pb.go\n@@ -1 +1,100 @@";
  const locations = [
    { name: "internal/a.go", start: 5, end: 8 },
    { name: "internal/a.go", start: 7, end: 11 },
  ];
  assert.deepEqual(changedDuplication(patch, [{ locations }]), { total: 11, copied: 6 });
  assert.equal(production("packages/stave/src/t.test.ts"), false);
  assert.equal(production("crates/native-modules/src/lib.rs"), true);
});

test("untracked sources count exactly like the committed PR", () => {
  const blocks = [{ locations: [{ name: "internal/new.go", start: 3, end: 8 }] }];
  const files = [
    { name: "internal/new.go", lines: 12 },
    { name: "internal/other.go", lines: 21 },
  ];
  const patch =
    "+++ b/internal/new.go\n@@ -0,0 +1,12 @@\n+++ b/internal/other.go\n@@ -0,0 +1,21 @@";
  const local = changedDuplication("", blocks, files);
  assert.deepEqual(local, { total: 33, copied: 6 });
  assert.deepEqual(changedDuplication(patch, blocks), local);
});

test("the production inventory includes JavaScript and TypeScript modules and excludes declarations", () => {
  for (const ext of ["js", "jsx", "cjs", "mjs", "ts", "tsx", "cts", "mts"]) {
    assert.equal(production("packages/ui/src/view." + ext), true, ext);
    assert.equal(production("packages/ui/src/view.test." + ext), false, ext);
  }
  for (const ext of ["ts", "cts", "mts"]) {
    assert.equal(production("packages/ui/src/view.d." + ext), false, ext);
  }
});

test("the quick client policy rejects web and native violations without a Go module", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "solir-client-policy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "-q"], { cwd }).status, 0);
  mkdirSync(join(cwd, "apps"));
  const check = () =>
    spawnSync(process.execPath, [resolve("scripts/quality.mjs"), "client-policy"], {
      cwd,
      encoding: "utf8",
    });
  const web = join(cwd, "apps/view.ts");
  const native = join(cwd, "apps/view.swift");
  writeFileSync(web, "export const large = (n: number) => n > 42;");
  writeFileSync(native, "func large(_ n: Int) -> Bool { n > 42 }");
  const failed = check();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /magic-number.*view\.ts/);
  assert.match(failed.stderr, /magic-number.*view\.swift/);
  writeFileSync(web, "export const limit = 42;");
  writeFileSync(native, "let limit = 42");
  const passed = check();
  assert.equal(passed.status, 0, passed.stderr);
});

test("a refresh cannot turn duplicate or oversized code into accepted debt", () => {
  assert.doesNotThrow(() => enforceInventory([], {}));
  assert.throws(() => enforceInventory([{ id: "known" }], {}), /clones/);
  assert.throws(() => enforceInventory([], { "a.go": 501 }), /500/);
});

test("history accounts for broad changes separately", () => {
  const paths = Array.from({ length: 21 }, (_, i) => "p" + i + "/x.go");
  const data = cochanges([paths, paths.slice(0, 20)], new Set(paths));
  assert.equal(data.broad, 1);
  assert.equal(data.sampled, 1);
  assert.equal(data.withoutSources, 0);
});

test("layer dependencies preserve zeroes and separate types from runtime imports", () => {
  const modules = [
    {
      source: "a/x.ts",
      dependencies: [
        { resolved: "b/x.ts", dependencyTypes: ["local", "import"] },
        { resolved: "b/y.ts", dependencyTypes: ["local", "type-only", "import"] },
        { resolved: "b/z.ts", dependencyTypes: ["local", "type-import"] },
      ],
    },
    { source: "b/x.ts", dependencies: [] },
  ];
  assert.deepEqual(layerDependencies(modules, ["a", "b"]), [
    { from: "a", to: "b", types: 2, runtime: 1, reachable: 1, consumers: 1 },
    { from: "b", to: "a", types: 0, runtime: 0, reachable: 0, consumers: 0 },
  ]);
  assert.throws(() => layerDependencies(modules, ["missing"]), /Missing layer/);
});

test("the live dependency rules reject each reverse edge even without a file cycle", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "solir-layers-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const src = "packages/stave/src";
  const fixture = (path, code) => {
    const file = join(cwd, src, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, code);
  };
  for (const layer of ["state", "intents", "controllers", "di"]) {
    fixture(layer + "/leaf.ts", "export type Data = string; export const value = 1;");
  }
  fixture("intents/parser.ts", 'import type {Data} from "../state/leaf";');
  fixture("state/store.ts", 'export type Item = import("../intents/leaf").Data;');
  fixture("types/value.ts", 'export {value} from "../controllers/leaf";');
  fixture("controllers/read.ts", 'import {value} from "../intents/leaf";');
  fixture("controllers/context.ts", 'import type {Data} from "../di/leaf";');
  fixture("clef/import.ts", 'import type {Item} from "../state/store";');
  fixture("controllers/allowed.ts", 'import type {Data} from "../intents/leaf";');
  for (const ext of ["jsx", "mts", "cts", "cjs"]) {
    fixture("controllers/view." + ext, 'import {value} from "../state/leaf"; use(value);');
  }
  const result = spawnSync(
    resolve("node_modules/.bin/depcruise"),
    [src, "--config", resolve(".dependency-cruiser.cjs"), "-T", "json"],
    { cwd, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
  const {
    modules,
    summary: { violations },
  } = JSON.parse(result.stdout);
  const reads = layerDependencies(modules, [src + "/controllers", src + "/state"])[0];
  assert.deepEqual([reads.runtime, reads.reachable, reads.consumers], [4, 4, 4]);
  assert.deepEqual(violations.map((v) => v.rule.name).sort(), [
    "stave-controllers-do-not-import-composition",
    "stave-controllers-use-intent-types-only",
    "stave-intents-are-independent-of-state",
    "stave-state-owns-no-dispatch",
    "stave-store-construction-stays-in-composition",
    "stave-values-are-independent",
  ]);
});

test("runtime reachability includes nested and indirect imports and counts a diamond once", () => {
  const [controllers, intents, state] = staveLayers;
  const module = (source, ...targets) => ({
    source,
    dependencies: targets.map((resolved) => ({ resolved, dependencyTypes: ["local", "import"] })),
  });
  const read = controllers + "/sessions/read.ts";
  const selector = state + "/sessions/selector.ts";
  const store = state + "/store.ts";
  const parser = intents + "/parse.ts";
  const paths = [
    module(read, "shared/a.ts", "shared/b.ts"),
    module("shared/a.ts", selector),
    module("shared/b.ts", selector),
    module(selector),
    module(store),
    module(parser),
  ];
  const edge = staveDependencies(paths).find((x) => x.from === controllers && x.to === state);
  assert.deepEqual([edge.runtime, edge.reachable, edge.consumers], [0, 1, 1]);
  const via = (target) =>
    paths.map((x) => {
      if (x.source === "shared/b.ts") return module(x.source, target);
      return x;
    });
  assert.throws(() => staveDependencies(via(store)), /store construction/);
  assert.throws(() => staveDependencies(via(parser)), /runtime dependency/);
});

test("history keeps non-ASCII and multiline paths intact and honors empty ranges", () => {
  const marker = "@@" + "a".repeat(40) + "\0";
  const file = "apps/résumé\nname.ts";
  assert.deepEqual(
    parseChanges(marker + "\n" + file + "\0scripts/a.mjs\0" + marker + "\napps/b.go\0"),
    [[file, "scripts/a.mjs"], ["apps/b.go"]]
  );
  assert.deepEqual(parseChanges(""), []);
  assert.throws(() => parseChanges("scripts/a.mjs\0"), /Invalid Git history/);
});

test("Stave history counts nested edits once and distinguishes solo changes from an empty sample", () => {
  const [a, b, c] = staveLayers.map((name) => name + "/area/a.ts");
  const paths = new Set([a, b, c]);
  const { stave } = cochanges([[a, b, c, a], [a, b], [a], ["removed.ts"]], paths);
  assert.equal(stave.touched, 3);
  assert.equal(stave.together, 1);
  assert.deepEqual(
    stave.pairs.map(({ count, union, overlap }) => [count, union, overlap]),
    [
      [2, 3, 66.67],
      [1, 3, 33.33],
      [1, 2, 50],
    ]
  );
  assert.deepEqual(
    stave.hotspots.find((x) => x.file === a),
    { file: a, commits: 2 }
  );
  assert.ok(cochanges([], paths).stave.pairs.every((x) => x.overlap === null));
});

test("clone coverage deduplicates embedded languages and rejects unscanned files above the minimum", () => {
  const formats = {
    tsx: { sources: { "view.tsx": {} } },
    javascript: { sources: { "view.tsx": {}, "other.js": {} } },
  };
  const paths = ["view.tsx", "other.js", "tiny.ts"];
  assert.deepEqual(
    cloneCoverage(paths, formats, () => "a\nb\nc\n"),
    { files: 3, compared: 2, belowMinimum: ["tiny.ts"] }
  );
  assert.throws(() => cloneCoverage(paths, formats, () => "a\nb\nc\nd\ne"), /omitted tiny.ts/);
});
