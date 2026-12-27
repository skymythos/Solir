import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { production, webSource } from "./quality-sources.mjs";
import { clientPolicyReport, policyReport, enforcePolicy } from "./quality-policy.mjs";
import { architectureBudget, compareArchitecture } from "./quality-dsm.mjs";
import { architecture, cochanges, staveChanges, staveDependencies } from "./quality-graph.mjs";

const baseline = "deps/quality.json";
const evidence = ".solir-verify-evidence/quality";
const read = (path) => readFileSync(path, "utf8");
const run = (cmd, args, input) =>
  execFileSync(cmd, args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
const git = (...args) => run("git", args);
const roots = [
  "apps",
  "cmd",
  "crates",
  "internal",
  "packages",
  "scripts",
  "vite.config.ts",
  "vitest.config.ts",
];

export { production };

function inventory() {
  const paths = git(
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    ...roots
  ).split("\0");
  return paths
    .filter(production)
    .filter((path) => existsSync(path) && lstatSync(path).isFile())
    .sort();
}

export function cloneCoverage(paths, formats, contents = read) {
  const compared = new Set(Object.values(formats).flatMap((format) => Object.keys(format.sources)));
  const belowMinimum = [];
  for (const path of paths) {
    if (compared.has(path)) continue;
    if (contents(path).split("\n").length >= 5) throw new Error("Clone scan omitted " + path);
    belowMinimum.push(path);
  }
  return { files: paths.length, compared: paths.length - belowMinimum.length, belowMinimum };
}

function scanClones(paths) {
  const dir = mkdtempSync(join(tmpdir(), "solir-clones-"));
  try {
    run("pnpm", ["quality:clones", "--output", dir, ...paths]);
    const { statistics, duplicates } = JSON.parse(read(join(dir, "jscpd-report.json")));
    if (!statistics.total.sources) throw new Error("No source files scanned");
    const blocks = duplicates.map(({ firstFile: a, secondFile: b, fragment, lines }) => {
      const [left, right] = [a.name, b.name].sort();
      const hash = createHash("sha256")
        .update(fragment.trim().replace(/\s+/g, " "))
        .digest("hex")
        .slice(0, 20);
      return {
        id: [left, right, hash].join(" "),
        lines,
        locations: [a, b].map(({ name, start, end }) => ({ name, start, end })),
      };
    });
    return {
      summary: statistics.total,
      blocks,
      coverage: cloneCoverage(paths, statistics.formats),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function compareClones(blocks, previous) {
  const counts = new Map();
  for (const id of previous) counts.set(id, (counts.get(id) ?? 0) + 1);
  const added = [];
  for (const block of blocks) {
    const remaining = counts.get(block.id) ?? 0;
    if (remaining) counts.set(block.id, remaining - 1);
    if (!remaining) added.push(block);
  }
  const removed = [...counts.values()].reduce((a, b) => a + b, 0);
  return { added, removed };
}

function graphs(paths, lines) {
  const prefix = read("go.mod").match(/^module (\S+)/m)[1] + "/";
  const go = paths.filter((path) => path.endsWith(".go") && !path.startsWith("scripts/"));
  const imports = JSON.parse(
    run(
      "go",
      ["run", fileURLToPath(new URL("quality-imports.go", import.meta.url))],
      JSON.stringify(go)
    )
  );
  const backend = go.map((path) => ({
    path,
    lines: lines[path],
    references: imports[path],
    imports: imports[path]
      .filter((id) => id.startsWith(prefix))
      .map((id) => id.slice(prefix.length)),
  }));
  const graph = JSON.parse(
    run("node_modules/.bin/depcruise", [
      "packages",
      "apps/canvas/src",
      "--config",
      ".dependency-cruiser.cjs",
      "-T",
      "json",
    ])
  );
  if (graph.summary.error) throw new Error(JSON.stringify(graph.summary.violations));
  const sources = graph.modules.filter((m) => lines[m.source] && webSource(m.source));
  const covered = new Set(sources.map((m) => m.source));
  for (const path of paths) {
    if (
      /^(packages|apps\/canvas\/src)\//.test(path) &&
      webSource(path) &&
      lines[path] &&
      !covered.has(path)
    )
      throw new Error("Dependency scan omitted " + path);
  }
  const web = sources.map((m) => ({
    path: m.source,
    lines: lines[m.source],
    references: m.dependencies.map((dep) => dep.resolved),
    imports: m.dependencies.map((dep) => dirname(dep.resolved)),
  }));
  const layers = staveDependencies(sources);
  return { go: architecture(backend), web: { ...architecture(web), layers } };
}

export function parseChanges(log) {
  const commits = [];
  for (const token of log.split("\0")) {
    if (!token) continue;
    if (/^@@[a-f0-9]{40}$/.test(token)) {
      commits.push([]);
      continue;
    }
    if (!commits.length) throw new Error("Invalid Git history");
    commits.at(-1).push(token.replace(/^\n/, ""));
  }
  return commits;
}

function history() {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true")
    throw new Error("Full history required for co-change analysis");
  const revision = git("rev-parse", "HEAD").trim();
  const since = process.env.QUALITY_SINCE;
  let range = revision;
  if (since) {
    if (!/^[a-f0-9]{40}$/.test(since)) throw new Error("Invalid history base revision");
    git("merge-base", "--is-ancestor", since, revision);
    range = since + ".." + revision;
  }
  const sources = git("ls-tree", "-rz", "--name-only", revision, "--", ...roots)
    .split("\0")
    .filter(production);
  const count = (...args) => Number(git("rev-list", "--count", ...args));
  const total = count(range);
  const nonMerge = count("--no-merges", range);
  const inRoots = count("--no-merges", range, "--", ...roots);
  const log = git(
    "log",
    "--no-merges",
    "-200",
    "--format=@@%H",
    "--name-only",
    "-z",
    range,
    "--",
    ...roots
  );
  const commits = parseChanges(log);
  const historical = commits
    .map((files) => files.filter(production))
    .filter((files) => files.length);
  return {
    revision,
    since,
    total,
    merges: total - nonMerge,
    outsideRoots: nonMerge - inRoots,
    older: inRoots - commits.length,
    ...cochanges(commits, new Set(sources)),
    includingRetiredAndBroad: { sampled: historical.length, stave: staveChanges(historical) },
  };
}

export function enforceInventory(blocks, large) {
  if (blocks.length) throw new Error("Remove all production clones before updating the inventory");
  if (Object.keys(large).length) throw new Error("Split production files over 500 effective lines");
}

export function changedDuplication(patch, blocks, newFiles = []) {
  const ranges = new Map();
  for (const { locations } of blocks) {
    for (const { name, start, end } of locations) {
      if (!ranges.has(name)) ranges.set(name, []);
      ranges.get(name).push([start, end]);
    }
  }
  let path = "";
  let total = 0;
  let copied = 0;
  function countLines(file, first, count) {
    if (!production(file)) return;
    total += count;
    const intervals = ranges.get(file) ?? [];
    for (let n = first; n < first + count; n++) {
      if (intervals.some(([a, b]) => a <= n && b >= n)) copied++;
    }
  }
  for (const { name, lines } of newFiles) countLines(name, 1, lines);
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ b/")) path = line.slice(6);
    if (!production(path)) continue;
    const hunk = line.match(/^@@ -[0-9,]+ \+(\d+)(?:,(\d+))? @@/);
    if (!hunk) continue;
    countLines(path, Number(hunk[1]), Number(hunk[2] ?? 1));
  }
  return { total, copied };
}

function pullRequestDelta(blocks, paths, graphs) {
  const base = process.env.QUALITY_BASE;
  if (!base || /^0+$/.test(base)) return;
  if (!/^[0-9a-f]{40}$/.test(base)) throw new Error("Invalid base revision");
  if (git("ls-tree", "--name-only", base, "--", baseline).trim()) {
    const original = JSON.parse(git("show", base + ":" + baseline));
    enforceArchitecture(compareArchitecture(graphs, original));
    const { added } = compareClones(blocks, original.clones);
    if (added.length)
      throw new Error(
        "New clone fingerprints relative to " +
          base +
          ": " +
          added.map((block) => block.id).join("\n")
      );
  }
  const patch = git("diff", "--no-ext-diff", "--no-renames", "--unified=0", base, "--", ...roots);
  const others = new Set(
    git("ls-files", "--others", "--exclude-standard", "-z", "--", ...roots).split("\0")
  );
  const files = paths
    .filter((name) => others.has(name))
    .map((name) => ({
      name,
      lines: read(name).match(/[^\n]*\n|[^\n]+$/g)?.length ?? 0,
    }));
  const delta = changedDuplication(patch, blocks, files);
  console.log("New code duplication", delta);
  if (delta.copied * 100 > delta.total * 3) throw new Error("Over 3% duplicated lines in new code");
}

export function enforceArchitecture({ failures }) {
  if (failures.length) throw new Error("Architecture regressions\n" + failures.join("\n"));
}

function printArchitecture({ comparison }) {
  for (const [name, { current, previous, matched }] of Object.entries(comparison)) {
    console.log(
      name,
      "modules",
      current.modules,
      "propagation (%)",
      current.propagation,
      "previous",
      previous.propagation,
      "largest cyclic group",
      current.cycles[0]?.length ?? 0,
      "matched modules",
      matched.modules,
      "pairs",
      matched.before.pairs,
      "->",
      matched.after.pairs
    );
  }
}

async function analyze(mode) {
  const paths = inventory();
  if (mode === "client-policy") {
    const client = await clientPolicyReport(paths);
    console.log("Client policy coverage", client.coverage, "violations", client.findings.length);
    return enforcePolicy(client);
  }
  const policy = await policyReport(paths);
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, "policy.json"), JSON.stringify(policy, null, 2) + "\n");
  console.log("Policy coverage", policy.coverage, "violations", policy.findings.length);
  if (mode === "policy") return enforcePolicy(policy);
  const lines = Object.fromEntries(
    paths.map((path) => [
      path,
      read(path)
        .split("\n")
        .filter((line) => line.trim() && !line.trimStart().startsWith("//")).length,
    ])
  );
  const large = Object.fromEntries(Object.entries(lines).filter(([, count]) => count > 500));
  const graphsByLanguage = graphs(paths, lines);
  const { summary, blocks, coverage } = scanClones(paths);
  const sizes = Object.values(lines);
  const inventoryStats = {
    ...coverage,
    effectiveLines: sizes.reduce((sum, n) => sum + n, 0),
    maxEffectiveLines: Math.max(...sizes),
  };
  const snapshot = {
    clones: blocks.map((block) => block.id).sort(),
    large,
    ...architectureBudget(graphsByLanguage),
  };
  const previous = JSON.parse(read(baseline));
  const { added, removed } = compareClones(blocks, previous.clones);
  const report = {
    summary,
    inventory: inventoryStats,
    policy: { coverage: policy.coverage, violations: policy.findings.length },
    blocks,
    large,
    graphs: graphsByLanguage,
    architecture: compareArchitecture(graphsByLanguage, previous),
    added,
    removed,
  };
  if (mode === "history") report.history = history();
  writeFileSync(join(evidence, "architecture.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(
    "Production files",
    coverage.files,
    "compared",
    coverage.compared,
    "below minimum",
    coverage.belowMinimum.length,
    "maximum effective lines",
    inventoryStats.maxEffectiveLines
  );
  console.log(
    "Clones",
    summary.clones,
    "duplicate lines",
    summary.duplicatedLines,
    summary.percentage + "%",
    "added",
    added.length,
    "removed",
    removed
  );
  printArchitecture(report.architecture);
  console.table(graphsByLanguage.web.layers);
  for (const [name, count] of Object.entries(large)) console.error("Oversized file", name, count);
  if (report.history) {
    const { ranking, stave, includingRetiredAndBroad, ...coverage } = report.history;
    console.log("History", coverage);
    console.table(ranking.slice(0, 10));
    console.log(
      "Stave touched",
      stave.touched,
      "all three",
      stave.together,
      "broader sample",
      includingRetiredAndBroad.sampled
    );
    console.table(stave.pairs);
    console.table(stave.hotspots);
  }
  console.log("Report", join(evidence, "architecture.json"));
  for (const block of added) console.error("New clone", block.locations);
  enforcePolicy(policy);
  enforceInventory(blocks, large);
  enforceArchitecture(report.architecture);
  pullRequestDelta(blocks, paths, graphsByLanguage);
  if (mode === "baseline") {
    writeFileSync(baseline, JSON.stringify(snapshot, null, 2) + "\n");
    return;
  }
  if (removed) throw new Error("Prune retired fingerprints with pnpm quality:baseline");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? "check";
  if (!["baseline", "check", "history", "policy", "client-policy"].includes(mode))
    throw new Error("Invalid quality mode");
  await analyze(mode);
}
