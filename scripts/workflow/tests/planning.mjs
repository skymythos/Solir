import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { modelTargets, suggestedSkills } from "../../workflow-scope.mjs";
import { project } from "./fixtures.mjs";

export function scopedBaseline(t) {
  const { cwd, write, flow, git } = project(t);
  write("other.ts", "dirty");
  flow("start", "job", "--", "main.ts", "new.ts", "other.ts");
  assert.throws(() => flow("start", "job", "--", "main.ts"), /EEXIST/);
  renameSync(join(cwd, "main.ts"), join(cwd, "new.ts"));
  const plan = flow("plan", "--since", "job");
  assert.match(plan, /main\.ts/);
  assert.match(plan, /new\.ts/);
  assert.doesNotMatch(plan, /other\.ts/);
  assert.throws(() => flow("plan", "--since", "job", "--", "private"), /ownership/);
  assert.throws(() => flow("changed", "--", "../private"), /Unsafe/);
  assert.equal(flow("model-plan", "--base", git("rev-parse", "HEAD")), "required=false");
  write("broken.mjs", "let = ;");
  assert.throws(() => flow("changed", "--", "broken.mjs"), /SyntaxError/);
  write("format.go", "package example\nfunc f(){}\n");
  assert.throws(() => flow("changed", "--", "format.go"), /format\.go/);
  write("format.go", "package example\n\nfunc f() {}\n");
  assert.match(flow("changed", "--", "format.go"), /changed 1 path/);
}

export function desktopScope(t) {
  const { cwd, write } = project(t);
  mkdirSync(join(cwd, "tests/e2e"), { recursive: true });
  const entry = "tests/e2e/cua-display-check.swift";
  write(entry, "import Foundation");
  write("tests/e2e/desktop-cua-suite.mjs", 'throw new Error("Unexpected native launch")');
  for (const name of ["selectors", "lifecycle"])
    write("tests/e2e/" + name + ".test.mjs", 'console.log("checked ' + name + '")');
  const results = execFileSync(
    process.execPath,
    [resolve("scripts/workflow.mjs"), "feature", "--", entry],
    {
      cwd,
      env: { HOME: cwd, PATH: process.env.PATH },
      encoding: "utf8",
    }
  );
  assert.match(results, /checked selectors/);
  assert.match(results, /checked lifecycle/);
}

export function formalScope() {
  assert.deepEqual(modelTargets(["docs/workflow.md", "packages/ui-react/src/Icon.tsx"]), []);
  assert.deepEqual(modelTargets(["internal/sandbox"]), ["model-clef"]);
  for (const file of [
    "internal/identifier/segment.go",
    "internal/bridgeindex/store.go",
    "internal/statefile/write.go",
    "crates/pqc-updater/src/args.rs",
    "apps/desktop/src-tauri/src/browser_slot.rs",
    "packages/stave/src/state/sessionViewBinding.ts",
    "packages/stave/src/state/tabSafety.ts",
    "packages/stave/src/types/workspace.ts",
    "packages/stave/src/scheduler/clock.ts",
    "packages/stave/src/types/fileDocument.ts",
    "packages/stave/src/state/fileDocuments.ts",
    "packages/stave/src/state/approvals.ts",
  ]) {
    assert.deepEqual(modelTargets([file]), ["model-clef"], file);
  }
  assert.deepEqual(modelTargets(["crates/native-modules/src/store.rs"]), ["model-i18n"]);
  for (const file of [
    "internal/clef/coordination_wakeup.go",
    "internal/clef/handlers_orchestration.go",
    "internal/clef/orchestration/repair.go",
    "internal/bridgeindex/github.go",
    "internal/plugins/github/pr_watch.go",
    "internal/sessionlog/log.go",
    "packages/stave/src/controllers/sendReceipt.ts",
    "packages/stave/src/clef/projectConfig.ts",
    "proto/solir/clef/v1/workspace.proto",
  ]) {
    assert.deepEqual(modelTargets([file]), ["model-clef", "model-coordination"], file);
  }
  for (const file of [
    "formal/clef/CoordinationWave.tla",
    "formal/clef/ProjectReply.tla",
    "formal/clef/Projects.lean",
    "formal/clef/project_checks.py",
    "packages/stave/src/types/threadDelivery.ts",
    "packages/ui-react/src/components/VerifiedChangeBar.tsx",
    "packages/ui-react/src/components/settings/CoordinationLimits.tsx",
  ]) {
    assert.deepEqual(modelTargets([file]), ["model-coordination"], file);
  }
  assert.deepEqual(modelTargets(["packages/ui-react/src/components/TopGlassBar.tsx"]), []);
  assert.deepEqual(modelTargets(["packages/i18n/locales/en-US/web.json"]), ["model-i18n"]);
  assert.deepEqual(modelTargets(["internal/clef/verification.go", "internal/sandbox/policy.go"]), [
    "model-clef",
    "model-coordination",
  ]);
}

export function sessionCap() {
  const config = readFileSync(".codex/config.toml", "utf8");
  const contract = readFileSync("AGENTS.md", "utf8");
  const workflow = readFileSync("docs/workflow.md", "utf8");
  const swarm = readFileSync(".agents/skills/solir-swarm-stage/SKILL.md", "utf8");
  const agents = config.split(/^\[agents\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
  assert.match(agents, /^max_concurrent_threads_per_session\s*=\s*12\s*$/m);
  assert.doesNotMatch(agents, /^\s*max_threads\s*=/m);
  assert.match(contract, /12 concurrent subagents per session/);
  assert.match(workflow, /^### Choose parallel work$/m);
  for (const guide of [contract, swarm])
    assert.match(guide, /docs\/workflow.md#choose-parallel-work/);
}

export function delegation(t) {
  const { cwd, flow, git } = project(t);
  const plan = (...paths) => flow("plan", "--", ...paths);
  const go = "internal/tools/tool.go";
  const ui = "packages/ui-react/src/Panel.tsx";
  assert.match(plan(go, "internal/tools/tool_test.go"), /Delegation: Work solo/);
  assert.match(plan("docs/workflow.md"), /Delegation: Work solo/);
  for (const paths of [
    ["packages", go],
    ["internal/tools", go, ui],
    [go, go, ui],
  ])
    assert.match(plan(...paths), /Narrow broad or overlapping/);
  for (const path of [
    "proto/schema.proto",
    "internal/clef/pb/schema.pb.go",
    "other/generated/a.ts",
  ])
    assert.match(plan(path, ui), /contract and generated outputs with one writer/);
  const hint = plan("internal/tool", go, ui);
  assert.match(hint, /solir-swarm-stage/);
  assert.match(hint, /authority, free slots and disjoint paths/);
  assert.throws(() => statSync(join(cwd, ".solir-verify-evidence")), /ENOENT/);
  assert.equal(git("status", "--porcelain"), "");
}

export function sharedWorkflow() {
  const contract = readFileSync("AGENTS.md", "utf8");
  assert.ok(contract.includes("docs/workflow.md"));
  assert.ok(readFileSync("docs/workflow.md", "utf8").includes("product-review.mjs"));
  for (const path of ["CLAUDE.md", "GEMINI.md", ".agents/rules/solir.md"]) {
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes("AGENTS.md") && text.includes("docs/workflow.md"), path);
  }
  for (const name of [
    "solir-solution-design",
    "solir-agent-runtime",
    "solir-agent-identity",
    "solir-product-design",
    "solir-interaction-state",
    "solir-architecture-taste",
    "verify-solir",
    "verify-solir-formal",
    "solir-swarm-stage",
  ]) {
    const path = ".agents/skills/" + name + "/SKILL.md";
    assert.ok(contract.includes(path), path);
    assert.ok(readFileSync(path, "utf8").includes("docs/workflow.md"), path);
  }
  assert.deepEqual(suggestedSkills(["docs/workflow.md"]), []);
  assert.ok(
    suggestedSkills(["packages/stave/src/controllers/approvalController.ts"]).includes(
      "solir-interaction-state"
    )
  );
}

export function runtimeSkills() {
  const hints = suggestedSkills([
    "internal/clef/handlers_codex_stream.go",
    "internal/sandbox/relay.go",
  ]);
  for (const name of ["solir-agent-runtime", "solir-agent-identity", "solir-solution-design"])
    assert.ok(hints.includes(name));
  assert.ok(
    !suggestedSkills(["packages/ui-react/src/Button.tsx"]).includes("solir-agent-identity")
  );
}

export function identitySkills() {
  for (const file of [
    "packages/ui-react/src/AccountSwitcher.tsx",
    "internal/clef/switch_account.go",
  ]) {
    const skills = suggestedSkills([file]);
    for (const name of ["solir-agent-identity", "solir-agent-runtime", "solir-interaction-state"])
      assert.ok(skills.includes(name));
  }
  assert.ok(
    !suggestedSkills(["packages/ui-react/src/AccountAvatar.tsx"]).includes("solir-agent-runtime")
  );
}

export function changeHints(t) {
  const { flow, git, cwd, write, commit } = project(t);
  const path = "internal/send.go";
  mkdirSync(join(cwd, "internal"));
  write(path, "submitSteer()\nplain()\n");
  git("add", path);
  commit("test: add send fixture");
  write(path, "submitSteer()\nrefreshToken(privateExample)\n");
  const plan = flow("plan", "--", path);
  assert.match(plan, /renewal ownership/);
  assert.doesNotMatch(plan, /privateExample|lost receipts/);
  write(path, "workerIsolationKey()\nplain()\n");
  const next = flow("plan", "--", path);
  assert.match(next, /lost receipts/);
  assert.match(next, /worker and egress/);
  assert.doesNotMatch(next, /renewal ownership/);
  assert.doesNotMatch(next, /in-place account switch/);
  write(path, "switchAccount(privateExample)\nplain()\n");
  const change = flow("plan", "--", path);
  assert.match(change, /project default.*in-place account switch/);
  assert.match(change, /context consent, session continuity and pending work/);
  assert.doesNotMatch(change, /privateExample/);
}
