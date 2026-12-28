import { runTestProcess } from "./verification-scope.mjs";
import { webSource } from "./quality-sources.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  architectureScope,
  changes,
  changeHints,
  check,
  delegationHint,
  evidenceDir,
  localPath,
  modelTargets,
  regularFile,
  since,
  snapshot,
  suggestedSkills,
  taskId,
} from "./workflow-scope.mjs";

const start = Date.now();
function run(tool, args) {
  const result = spawnSync(tool, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  check(result.status === 0, tool + " failed");
}

function checkSyntax(path, text) {
  check(!/^(?:<<<<<<< |>>>>>>> |=======$)/m.test(text), "Merge markers in " + path);
  if (path.endsWith(".json")) JSON.parse(text);
  if (path.endsWith(".mjs")) run(process.execPath, ["--check", path]);
  if (path.endsWith(".py"))
    run("python3", [
      "-B",
      "-c",
      "import sys; compile(open(sys.argv[1],'rb').read(),sys.argv[1],'exec')",
      path,
    ]);
  if (path.endsWith(".sh")) run("bash", ["-n", path]);
}

function selectWebChecks(path, format, lint) {
  const source = /^(packages|apps\/canvas)\/.*\/?src\//.test(path) && !path.includes("/generated/");
  if (!source && !path.startsWith("tests/")) return;
  const script = webSource(path);
  if (script || path.endsWith(".css")) format.push(path);
  if (script) lint.push(path);
}

function checkGoFormat(go) {
  const root = execFileSync("go", ["env", "GOROOT"], { encoding: "utf8" }).trim();
  const result = spawnSync(join(root, "bin", "gofmt"), ["-l", ...go], { encoding: "utf8" });
  check(result.status === 0 && !result.stdout, result.stderr || result.stdout || "gofmt failed");
}

function quick(files) {
  const format = [],
    go = [],
    lint = [];
  for (const path of files) {
    if (!existsSync(path)) continue;
    const bytes = regularFile(path);
    if (bytes.includes(0)) continue;
    checkSyntax(path, bytes.toString());
    if (path.endsWith(".go")) go.push(path);
    selectWebChecks(path, format, lint);
  }
  if (go.length) checkGoFormat(go);
  if (format.length)
    run("node_modules/.bin/vp", ["fmt", "-c", ".oxfmtrc.json", "--check", ...format]);
  if (lint.length)
    run("node_modules/.bin/vp", ["lint", "--deny-warnings", "-c", ".oxlintrc.json", ...lint]);
}

async function feature(files) {
  const deadline = Date.now() + 15000;
  const go = new Set(),
    tests = new Set(),
    web = [];
  const swift = new Set();
  let depaware = false;
  const labels = files.some((file) =>
    /^internal\/plugins\/catalog[^/]*\.go$|^scripts\/(check-i18n|plugin-keys\/|i18n-keys)/.test(
      file
    )
  );
  const python = files.some((file) => /^scripts\/(test-)?solir-quality\.py$/.test(file));
  function select(file) {
    if (/^(internal|packages|cmd|scripts\/internal\/goguard)\/.*\.go$/.test(file)) {
      if (existsSync(dirname(file))) go.add("./" + dirname(file));
      return;
    }
    if (file === "scripts/solir-go-guard.go") return go.add("./scripts/internal/goguard");
    if (/^(scripts\/check-go-depaware(_test)?\.go|deps\/solird-depaware\.txt)$/.test(file)) {
      depaware = true;
      return;
    }
    if (/^(packages|apps\/canvas)\//.test(file) && webSource(file) && existsSync(file))
      return web.push(file);
    if (/^apps\/desktop\/native\/(browser[^/]*|tests\/BrowserStorageChecks)\.swift$/.test(file))
      return swift.add("test-browser-storage");
    if (/^apps\/desktop\/native\/(solir-speech\/.*|tests\/SpeechReceiptChecks)\.swift$/.test(file))
      return swift.add("test-speech-receipts");
    selectNodeTests(file);
  }
  function addTests(directory, pattern) {
    for (const name of readdirSync(directory)) {
      if (pattern.test(name)) tests.add(directory + "/" + name);
    }
  }
  function selectNodeTests(file) {
    if (/^(scripts\/quality[.-]|deps\/quality\.json|knip\.json)/.test(file))
      return addTests("scripts", /^quality(?:-.*)?\.test\.mjs$/u);
    if (/^scripts\/(stop-test-process|run-e2e)\.sh$/.test(file))
      return tests.add("scripts/solir-canvas-display.test.mjs");
    if (/^(scripts|tests)\/.*\.test\.mjs$/.test(file) && existsSync(file)) return tests.add(file);
    if (/^tests\/e2e\/.*\.(mjs|sh|swift)$/.test(file))
      return addTests("tests/e2e", /\.test\.mjs$/u);
    if (/^scripts\/(solir-(canvas|virtual)-display|verification-scope)\.mjs$/.test(file)) {
      tests.add("scripts/solir-canvas-display.test.mjs");
      return tests.add("scripts/solir-virtual-display.test.mjs");
    }
    if (
      /^(scripts\/(workflow|model-scope|product-)|AGENTS\.md|CLAUDE\.md|GEMINI\.md|docs\/workflow|\.agents\/|\.codex\/config\.toml$|Makefile|package\.json|\.github\/workflows|solir\.yaml)/.test(
        file
      )
    )
      return tests.add("scripts/workflow.test.mjs");
    if (!/^scripts\/(check-i18n|plugin-keys\/|i18n-keys|(test-)?solir-quality\.py)/.test(file))
      console.log("No automatic feature test, review scope:", file);
  }
  files.forEach(select);
  const execute = (tool, args) => {
    const remaining = deadline - Date.now();
    check(remaining > 0, "Feature budget exhausted, incomplete");
    return runTestProcess(tool, args, remaining);
  };
  if (tests.size) await execute(process.execPath, ["--test", "--test-concurrency=2", ...tests]);
  if (labels) await execute(process.execPath, ["scripts/check-i18n.mjs", "--self-test"]);
  if (swift.size) {
    check(process.platform === "darwin", "Swift checks require a macOS runner");
    await execute("make", [...swift]);
  }
  if (python) await execute("python3", ["-B", "scripts/test-solir-quality.py"]);
  if (depaware) await execute("make", ["check-depaware"]);
  if (go.size) await execute("go", ["test", "-p", "2", ...go]);
  if (web.length)
    await execute("node_modules/.bin/vp", ["test", "related", "--run", "--maxWorkers=2", ...web]);
}

function takeRoots(args) {
  const separator = args.indexOf("--");
  if (separator < 0) return [];
  const roots = args.splice(separator).slice(1).map(localPath);
  check(roots.length, "Specify owned paths after --");
  return roots;
}

function baselineChanges(id, roots) {
  const file = ".solir-verify-evidence/baselines/" + taskId(id) + ".json";
  const before = JSON.parse(regularFile(file));
  if (!roots.length) return since(before, before.roots.map(localPath));
  return since(before, roots);
}

function scope(command, args) {
  const roots = takeRoots(args);
  if (command === "start") {
    check(args.length === 1 && roots.length, "start <task> -- <owned paths>");
    const file = evidenceDir("baselines") + "/" + taskId(args[0]) + ".json";
    writeFileSync(file, JSON.stringify({ roots, files: snapshot(roots) }), {
      flag: "wx",
      mode: 0o600,
    });
    console.log("Baseline saved:", file);
    return [];
  }
  if (args.length === 2 && args[0] === "--since") return baselineChanges(args[1], roots);
  if (args.length === 2 && args[0] === "--base") return changes(roots, args[1]);
  check(!args.length, "Use --since <task> or --base <commit> before -- <paths>");
  if (roots.length && (command === "plan" || command === "models")) return roots;
  return changes(roots);
}

function showPlanningScope({ groups, reasons }) {
  console.log(
    "Code planning before decomposition:",
    [...groups.keys()].join(", ") || "discover owners first"
  );
  console.log("State the model, writer, blast radius and proof before editing.");
  if (reasons.length) {
    console.log("System plan required:", reasons.join(", "));
    console.log(
      "For proposals, trace one operation, cite alternatives and show failure, control and cost inline."
    );
  } else
    console.log(
      "Use product:check init <task> <kind> --system -- <paths> for shared interfaces, concurrency, storage, trust or costs."
    );
}

function showPlan(files, models, mode, ref) {
  console.log(files.join("\n"));
  if (mode !== "--since") {
    let base = "HEAD";
    if (mode === "--base") base = ref;
    for (const hint of changeHints(files, base)) console.log("Diff hint:", hint);
  }
  const scopePlan = architectureScope(files);
  if (!files.length || files.some((path) => !path.endsWith(".md"))) showPlanningScope(scopePlan);
  console.log("Delegation:", delegationHint(files, scopePlan.groups));
  console.log("Suggested only:", ["changed", "feature", ...models].join(", "));
  if (files.some((p) => /^(apps|packages\/(ui-react|stave|i18n))\//.test(p)))
    console.log(
      "For UI previews use the current page and product:check preview. Capture the baseline before editing. Never rebuild the shell in standalone HTML."
    );
}

async function main([command, ...args]) {
  check(
    ["start", "plan", "changed", "feature", "models", "model-plan"].includes(command),
    "Use start, plan, changed, feature or models"
  );
  const [mode, ref] = args;
  const files = scope(command, args);
  if (command === "start") return;
  if (command === "model-plan")
    return console.log("required=" + Boolean(modelTargets(files).length));
  console.log(command, files.length, "path(s)");
  const models = modelTargets(files);
  const skills = suggestedSkills(files);
  if (skills.length) console.log("Relevant skills:", skills.join(", "));
  if (command === "plan") return showPlan(files, models, mode, ref);
  if (command === "models") {
    for (const target of models) run("make", [target]);
    if (!models.length)
      console.log("No model matched. Check semantic changes against the spec map.");
    return;
  }
  quick(files);
  if (command === "feature") await feature(files);
}

try {
  await main(process.argv.slice(2));
  if (process.argv[2] !== "model-plan") console.log("Elapsed", Date.now() - start, "ms");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
