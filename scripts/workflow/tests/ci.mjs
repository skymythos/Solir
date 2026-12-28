import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { project } from "./fixtures.mjs";

function workflowFile(name) {
  return readFileSync(".github/workflows/" + name + ".yml", "utf8");
}

function auditStep(workflow, target) {
  const steps = workflow.split(/^      - name: /m);
  const matches = steps.filter((step) => step.split("\n").includes("        run: make " + target));
  assert.equal(matches.length, 1, target);
  return matches[0];
}

export function actionRuntimes() {
  const retired = [
    /(?:actions\/(?:checkout|setup-node)|pnpm\/action-setup)@v[1-4]\b/,
    /actions\/(?:setup-go|upload-artifact)@v[1-5]\b/,
    /actions\/download-artifact@v[1-6]\b/,
  ];
  for (const name of ["ci", "integration", "deep-audit", "release-macos"]) {
    const contents = workflowFile(name);
    for (const version of retired) assert.doesNotMatch(contents, version, name);
  }
}

export function nilAwayScope() {
  const make = readFileSync("Makefile", "utf8");
  assert.match(
    make,
    /^check-nilaway:\s+go run go\.uber\.org\/nilaway\/cmd\/nilaway@v[\w.-]+ \.\/\.\.\.$/m
  );
  assert.match(make, /^check-deep: check-gate check-formal\s+\$\(MAKE\) check-nilaway$/m);
  assert.doesNotMatch(workflowFile("deep-audit"), /go\.uber\.org\/nilaway/);
}

export function dependencyScope(t) {
  const { cwd, write, flow } = project(t);
  for (const dir of ["deps", "scripts"]) mkdirSync(join(cwd, dir));
  const inputs = [
    "deps/solird-depaware.txt",
    "scripts/check-go-depaware.go",
    "scripts/check-go-depaware_test.go",
  ];
  write("Makefile", "check-depaware:\n\t@echo inspected-dependencies\n");
  write(inputs[0], "example.org/library\n");
  for (const file of inputs.slice(1)) write(file, "package main\n");
  const result = flow("feature", "--", ...inputs);
  assert.doesNotMatch(result, /No automatic feature test/);
  assert.equal(result.match(/inspected-dependencies/g)?.length, 1);
  const make = readFileSync("Makefile", "utf8");
  assert.match(make, /^check-go-static: check-runner check-depaware$/m);
  assert.match(
    make,
    /^check-depaware:\s+go test .*check-go-depaware_test\.go\s+go run scripts\/check-go-depaware\.go$/m
  );
}

function leanBootstrap(deep, cwd, arch) {
  const setup = deep.split("- name: Install Lean 4\n        run: |\n")[1]?.split("\n\n")[0];
  assert.ok(setup);
  const script = [
    'brew() { echo "brew $*"; exit 0; }',
    'curl() { printf "invalid archive" > "${!#}"; }',
    'tar() { echo "unexpected extraction"; exit 0; }',
    setup,
  ].join("\n");
  return spawnSync("bash", ["-eo", "pipefail", "-c", script], {
    cwd,
    encoding: "utf8",
    env: { HOME: cwd, RUNNER_ARCH: arch, RUNNER_TEMP: cwd, PATH: "/usr/bin:/bin" },
  });
}

export function manualAuditRunner(t) {
  const deep = workflowFile("deep-audit");
  assert.match(
    deep,
    /workflow_dispatch:\s+inputs:\s+intel:\s+description: [^\n]+\s+type: boolean\s+default: false/
  );
  const runner = deep.split("\n").find((line) => line.trimStart().startsWith("runs-on:"));
  assert.equal(
    runner?.trim(),
    "runs-on: ${{ github.event_name == 'workflow_dispatch' && !inputs.release && inputs.intel && 'macos-26-intel' || 'macos-26' }}"
  );
  assert.match(workflowFile("release-macos"), /deep-audit\.yml\s+with:\s+release: true/);
  const { cwd } = project(t);
  const arm = leanBootstrap(deep, cwd, "ARM64");
  assert.equal(arm.status, 0, arm.stderr);
  assert.equal(arm.stdout.trim(), "brew install elan-init");
  const intel = leanBootstrap(deep, cwd, "X64");
  assert.equal(intel.status, 1, intel.stderr);
  assert.equal(intel.stdout.trim(), "elan-x86_64-apple-darwin.tar.gz: FAILED");
  assert.ok(deep.includes("timeout-minutes: ${{ inputs.intel && !inputs.release && 120 || 45 }}"));
  const nightly = auditStep(deep, "check-nightly");
  assert.ok(nightly.includes("VITEST_MAX_WORKERS: ${{ inputs.intel && '1' || '' }}"));
  assert.equal(deep.match(/VITEST_MAX_WORKERS/g)?.length, 1);
}

export function liveBundles() {
  const commands = execFileSync("make", ["-n", "test-e2e"], {
    encoding: "utf8",
    env: { ...process.env, MAKEFLAGS: "", MFLAGS: "" },
  });
  assert.match(commands, /^pnpm build$[\s\S]*^bash .*prove-solird-live\.sh$/m);
}

export function recoverBase(t) {
  const { cwd, git, flow } = project(t);
  const origin = project(t);
  mkdirSync(join(origin.cwd, "proto"));
  origin.write("proto/former.proto", 'syntax = "proto3";');
  origin.git("add", "proto");
  const base = origin.git(
    "-c",
    "user.name=Tests",
    "-c",
    "user.email=tests@local",
    "commit-tree",
    origin.git("write-tree"),
    "-m",
    "test: simulate the former branch tip"
  );
  const prepare = (revision) =>
    execFileSync("bash", [resolve("scripts/workflow-ensure-base.sh"), revision], {
      cwd,
      stdio: "pipe",
    });
  prepare(git("rev-parse", "HEAD"));
  prepare("0".repeat(40));
  assert.throws(() => prepare("HEAD"), /Invalid comparison commit/);
  git("remote", "add", "origin", origin.cwd);
  const refs = git("show-ref");
  assert.throws(() => flow("model-plan", "--base", base));
  prepare(base);
  assert.equal(git("ls-tree", "--name-only", base, "--", "proto"), "proto");
  assert.equal(flow("model-plan", "--base", base), "required=true");
  assert.equal(git("rev-parse", "--is-shallow-repository"), "false");
  assert.equal(git("show-ref"), refs);
  assert.throws(() => prepare("f".repeat(40)));
}

export function branchComparison(t) {
  const { cwd, git } = project(t);
  const base = (ref, before) =>
    execFileSync("bash", [resolve("scripts/workflow-ci-base.sh"), before, "main"], {
      cwd,
      env: { ...process.env, GITHUB_REF: "refs/heads/" + ref },
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const firstPush = "0".repeat(40);
  const head = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", head);
  assert.equal(base("topic", firstPush), head);
  assert.equal(base("main", head), head);
  const empty = base("main", firstPush);
  assert.equal(git("cat-file", "-t", empty), "tree");
  assert.equal(git("diff", "--name-only", empty, "HEAD"), "main.ts\nother.ts");
  assert.throws(() => base("topic", "HEAD"), /Invalid comparison commit/);
}

export function workflowTriggers() {
  const quick = workflowFile("ci");
  const integration = workflowFile("integration");
  const deep = workflowFile("deep-audit");
  const make = readFileSync("Makefile", "utf8");
  assert.match(quick, /^  push:/m);
  assert.match(quick, /^  pull_request:/m);
  assert.match(quick, /run: make check-go-guard$/m);
  assert.match(quick, /run: make .*check-ci-client$/m);
  assert.match(make, /^check-ci: check-go-guard check-ci-client$/m);
  assert.match(make, /^check-ci-client: check-ci-changes check-ci-policy check-workflow$/m);
  assert.match(make, /^check-ci-policy:\s+node scripts\/quality\.mjs client-policy$/m);
  assert.doesNotMatch(quick, /check-gate|check-deep|check-nightly|check-formal|go install/);
  assert.doesNotMatch(integration, /^  push:/m);
  assert.match(integration, /merge_group:/);
  assert.match(integration, /github.event.review.state == 'approved'/);
  assert.match(integration, /run: make check-gate/);
  assert.match(integration, /workflow.mjs models --base/);
  assert.match(workflowFile("release-macos"), /uses: \.\/\.github\/workflows\/deep-audit\.yml/);
  assert.match(workflowFile("release-macos"), /build-macos:\s+needs: verify/);
  assert.match(auditStep(deep, "check-deep"), /^        if: inputs\.release$/m);
  assert.match(auditStep(deep, "check-nightly"), /^        if: \$\{\{ !inputs\.release \}\}$/m);
}

export function nightlyChecks() {
  const make = readFileSync("Makefile", "utf8");
  assert.match(make, /^check-go: check-go-static test-go$/m);
  assert.match(make, /^check-nightly: check-deep race check-fuzz$/m);
  assert.match(make, /^check-deep: check-gate check-formal$/m);
  assert.match(readFileSync(".github/workflows/deep-audit.yml", "utf8"), /run: make check-nightly/);
  assert.doesNotMatch(
    readFileSync(".github/workflows/integration.yml", "utf8"),
    /check-nightly|\bcheck-fuzz\b|\brace\b/
  );
  assert.doesNotMatch(readFileSync("scripts/solir-quality.py", "utf8"), /["']race["']|check-fuzz/);
}
