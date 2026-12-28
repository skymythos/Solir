import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  renameSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { review, template } from "./product-review.mjs";
import { crc32, deflateSync } from "node:zlib";
import { digest, modelTargets, suggestedSkills } from "./workflow-scope.mjs";

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), "solir-workflow-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  const git = (...args) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const commit = (message) =>
    git(
      "-c",
      "user.name=Tests",
      "-c",
      "user.email=tests@local",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      message
    );
  git("init", "-q", "-b", "main");
  write("main.ts", "base");
  write("other.ts", "base");
  git("add", ".");
  commit("test: create baseline");
  const invoke = (script, ...args) => {
    const result = spawnSync(process.execPath, [resolve("scripts/" + script + ".mjs"), ...args], {
      cwd,
      encoding: "utf8",
    });
    if (result.status !== 0) throw Error(result.stderr || "Unexpected exit");
    return result.stdout.trim();
  };
  return {
    cwd,
    git,
    commit,
    write,
    flow: (...args) => invoke("workflow", ...args),
    product: (...args) => invoke("product-review", ...args),
  };
}

test("scoped baseline preserves unrelated work, deletions and new files", (t) => {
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
});

test("desktop runner changes exercise the local contracts without opening a display", (t) => {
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
});

test("route affected models without a blanket formal run", () => {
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
    "packages/stave/src/controllers/sendReceipt.ts",
    "packages/stave/src/types/fileDocument.ts",
    "packages/stave/src/state/fileDocuments.ts",
    "packages/stave/src/state/approvals.ts",
  ]) {
    assert.deepEqual(modelTargets([file]), ["model-clef"], file);
  }
  assert.deepEqual(modelTargets(["crates/native-modules/src/store.rs"]), ["model-i18n"]);
  assert.deepEqual(modelTargets(["internal/clef/coordination_wakeup.go"]), [
    "model-clef",
    "model-coordination",
  ]);
  assert.deepEqual(modelTargets(["internal/clef/handlers_orchestration.go"]), [
    "model-clef",
    "model-coordination",
  ]);
  assert.deepEqual(modelTargets(["formal/clef/CoordinationWave.tla"]), ["model-coordination"]);
  assert.deepEqual(modelTargets(["packages/i18n/locales/en-US/web.json"]), ["model-i18n"]);
  assert.deepEqual(modelTargets(["internal/clef/verification.go", "internal/sandbox/policy.go"]), [
    "model-clef",
    "model-coordination",
  ]);
});

const localPlan = {
  model: "One draft per thread",
  owner: "Composer in the session view",
  impact: "Only the active draft changes, no new sends",
  verify: "Switch threads and check both drafts",
};

function fillSystemPlan(a) {
  Object.assign(a, localPlan, {
    trace: "Before: replace the draft. After: controller commits to the original session.",
    commit: "Accept the final event once",
    recovery: "Discard pending input and retain the last draft",
    budget: "No extra agent turns or network calls",
    ablation: "Reuse the existing draft store",
  });
  for (const m of a.modules)
    Object.assign(m, { contract: "Apply only to the matching draft", lifetime: "session" });
}

test("a settled request still needs its technical plan before dispatch or implementation", (t) => {
  const { flow, product, cwd } = project(t);
  const scopes = [
    "packages/ui-react/src/Composer.tsx",
    "packages/stave/src/controllers/chatController.ts",
  ];
  const hint = flow("plan", "--", ...scopes);
  assert.match(hint, /System plan required/);
  assert.match(hint, /product:check preview/);
  const record = template("exact", scopes);
  Object.assign(record.plan, { request: "Keep each draft", basis: "Existing behavior" });
  const system = record.plan.architecture;
  assert.equal(system.modules.length, 2);
  record.plan.architecture = localPlan;
  for (const stage of ["review", "dispatch", "implement"])
    assert.throws(() => review(record, stage, "draft", [scopes[0]]), /System plan/);
  record.plan.architecture = system;
  fillSystemPlan(system);
  review(record, "dispatch", "draft", [scopes[0]]);
  assert.throws(() => review(record, "seal", "draft"), /impact/);
  const second = system.modules.pop();
  assert.throws(
    () => review(record, "implement", "draft", [scopes[0]]),
    /Missing module assignment/
  );
  system.modules.push(second);
  second.paths = [scopes[0]];
  assert.throws(() => review(record, "dispatch", "draft"), /Overlapping/);
  assert.ok(template("fix", ["internal/sandbox/policy.go"]).plan.architecture.modules);
  const path = product("init", "risk", "fix", "--system", "--", "main.ts");
  assert.ok(JSON.parse(readFileSync(join(cwd, path))).plan.architecture.modules);
});

test("analysis is read-only, precise repairs need a basis and prototype permissions stay isolated", () => {
  const record = template("analysis", ["main.ts"]);
  record.plan.request = "Explore handoff";
  assert.throws(() => review(record, "implement", "read"), /read-only/);
  for (const kind of ["fix", "exact", "prototype"]) {
    const item = template(kind, ["main.ts"]);
    item.plan.request = "Restore scroll position";
    item.plan.basis = "Keep the existing reading position";
    if (kind !== "prototype")
      assert.throws(() => review(item, "implement", "item"), /Missing model/);
    Object.assign(item.plan.architecture, localPlan);
    if (kind === "prototype") {
      assert.throws(() => review(item, "implement", "item"), /isolated/);
      item.plan.scopes = ["prototype/item"];
      review(item, "implement", "item");
      item.plan.visual = true;
      assert.throws(() => review(item, "review", "item"), /real-page design/);
      continue;
    }
    review(item, "implement", "item");
    item.plan.newDecisions = true;
    assert.throws(() => review(item, "implement", "item"), /decision/);
  }
});

const pageOwner = "packages/ui-react/src/Composer.tsx";

function pageFixture(cwd, dir, write) {
  const modules = [
    "apps/canvas/src/main.tsx",
    "packages/ui-react/src/components/shell/SolirWorkspace.tsx",
    pageOwner,
  ];
  const sources = {};
  for (const path of modules) {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    write(path, "original");
    sources[path] = statSync(join(cwd, path)).mode + ":" + digest("original");
  }
  for (const name of ["base", "choice"]) {
    const folder = join(dir, "previews", name);
    mkdirSync(folder, { recursive: true });
    if (name === "choice") sources[pageOwner] = "changed";
    writeFileSync(join(folder, "index.html"), name);
    writeFileSync(
      join(folder, "build.json"),
      JSON.stringify({ modules, sources, build: digest(name) })
    );
  }
}

function journey(t) {
  const { cwd, write, product } = project(t);
  const path = product("init", "handoff", "design", "--", "main.ts", pageOwner);
  const dir = join(cwd, path, "..");
  const record = JSON.parse(readFileSync(join(cwd, path)));
  const save = () => write(path, JSON.stringify(record));
  const run = (phase, ...args) => product(phase, "handoff", ...args);
  const { plan } = record;
  pageFixture(cwd, dir, write);
  Object.assign(plan.preview, {
    owner: pageOwner,
    variant: "choice",
    viewport: "desktop",
    fixtures: "sample thread",
    control: "unchanged sidebar",
  });
  plan.request = "Continue the current thread in another runtime";
  fillSystemPlan(plan.architecture);
  plan.architecture.statechart = {
    states: "ready and sending",
    events: "submit",
    stale: "ignore old id",
    safety: "one receipt",
    progress: "on reconnect",
    model: "handoff",
  };
  const d = plan.design;
  Object.assign(d, {
    scene: "active thread",
    payoff: "preserve work",
    nonGoals: "new thread",
    copy: "Keep the destination",
    visuals: "Brand mark",
  });
  d.references = [
    { source: "A", lesson: "keep context" },
    { source: "B", lesson: "avoid reset" },
  ];
  Object.assign(d.style, { tokens: ["foreground"], forbid: "duplicate actions" });
  Object.assign(d.critique, {
    rejected: "modal",
    verified: "inline",
    tradeoff: "space",
    styleCheck: "legible",
  });
  const j = d.journeys[0];
  j.cancel = "keep old runtime";
  const image = (name, index, width = 1) => {
    const chunk = (name, data) => {
      const bytes = Buffer.alloc(data.length + 12);
      bytes.writeUInt32BE(data.length);
      bytes.write(name, 4);
      data.copy(bytes, 8);
      bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
      return bytes;
    };
    const header = Buffer.from("00000001000000010806000000", "hex");
    header.writeUInt32BE(width);
    const png = Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.from([0, ...Array(width).fill([index, 0, 0, 255]).flat()]))),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    writeFileSync(join(dir, name), png);
  };
  image("anchor.png", 1);
  image("before.png", 0);
  for (const [i, frame] of j.frames.entries()) {
    Object.assign(frame, { visible: "thread", screen: "chat", action: "continue" });
    image(frame.image, i + 2);
  }
  save();
  return { cwd, dir, write, record, run, save, image };
}

test("visual reviews bind the real page baseline, scoped variant and rendered owner", (t) => {
  const { cwd, dir, record, write, run, save, image } = journey(t);
  const p = record.plan.preview;
  delete record.plan.preview;
  save();
  assert.throws(() => run("review"), /real-page/);
  record.plan.preview = p;
  p.owner = "prototype/standalone.html";
  save();
  assert.throws(() => run("review"), /real Canvas/);
  p.owner = pageOwner;
  save();
  chmodSync(join(cwd, pageOwner), 0o600);
  assert.match(run("review"), /Current page/);
  image("choice.png", 3, 2);
  assert.throws(() => run("review"), /baseline size/);
  image("choice.png", 3);
  const build = run("review").split(" ").at(-1);
  record.approval = { by: "user", version: build, message: "Use this page" };
  save();
  const manifest = join(dir, "previews/choice/build.json");
  const original = JSON.parse(readFileSync(manifest));
  for (const [mutate, reason] of [
    [(m) => m.modules.pop(), /owner missing/],
    [(m) => m.modules.shift(), /Missing Canvas/],
    [
      (m) => {
        m.sources[m.modules[0]] = "replaced";
      },
      /outside scope/,
    ],
    [
      (m) => {
        m.sources[pageOwner] = m.sources[m.modules[0]];
      },
      /changed page/,
    ],
  ]) {
    const m = structuredClone(original);
    mutate(m);
    writeFileSync(manifest, JSON.stringify(m));
    assert.throws(() => run("review"), reason);
  }
  writeFileSync(manifest, JSON.stringify(original));
  writeFileSync(
    manifest,
    JSON.stringify({ ...original, sources: { ...original.sources, [pageOwner]: "other version" } })
  );
  assert.throws(() => run("implement", "--", pageOwner), /user decision/);
  writeFileSync(manifest, JSON.stringify(original));
  write(pageOwner, "changed after recording");
  assert.throws(() => run("review"), /baseline changed/);
  write(pageOwner, "original");
  writeFileSync(join(dir, "previews/choice/index.html"), "recreated shell");
  assert.throws(() => run("review"), /build changed/);
});

test("native previews require the actual owner and distinct binary artifacts", (t) => {
  const { record, cwd, run, save, write } = journey(t);
  const owner = "apps/ios/Sources/Window.swift";
  mkdirSync(join(cwd, "apps/ios/Sources"), { recursive: true });
  write(owner, "Window");
  const plan = record.plan;
  plan.scopes = [owner];
  plan.architecture = template("design", plan.scopes).plan.architecture;
  fillSystemPlan(plan.architecture);
  Object.assign(plan.preview, {
    surface: "mobile",
    owner,
    sourceHash: digest("Window"),
    baseBuild: "app",
    variantBuild: "app2",
  });
  write("app", "original");
  write("app2", "original");
  save();
  assert.throws(() => run("review"), /distinct native/);
  write("app2", "candidate");
  run("review");
  write(owner, "new window");
  assert.throws(() => run("review"), /Native page baseline changed/);
  write(owner, "Window");
  plan.preview.variantBuild = "mock.html";
  save();
  assert.throws(() => run("review"), /native build/);
});

test("design decision binds user, full journey, scopes and pixels", (t) => {
  const { record, run, save, image, dir } = journey(t);
  assert.throws(() => run("implement", "--", "main.ts"), /user decision/);
  const summary = run("review");
  assert.match(summary, /Blast radius Only the active draft/);
  const version = summary.split(" ").at(-1);
  record.approval = { by: "agent", version, message: "Approved" };
  save();
  assert.throws(() => run("implement", "--", "main.ts"), /user decision/);
  record.approval.by = "user";
  save();
  run("dispatch", "--", "main.ts");
  record.plan.architecture.budget = "One extra remote call";
  save();
  assert.throws(() => run("dispatch", "--", "main.ts"), /user decision/);
  record.plan.architecture.budget = "No extra agent turns or network calls";
  save();
  assert.throws(() => run("implement"), /owned paths/);
  assert.throws(() => run("implement", "--", "other.ts"), /scope/);
  assert.throws(() => run("dispatch", "--", "other.ts"), /scope/);
  image("entry.png", 9);
  assert.throws(() => run("implement", "--", "main.ts"), /user decision/);
  const frames = record.plan.design.journeys[0].frames;
  frames.pop();
  save();
  assert.throws(() => run("review"), /return/);
  symlinkSync(join(dir, "entry.png"), join(dir, "link.png"));
  record.plan.design.style.anchor = "link.png";
  save();
  assert.throws(() => run("review"), /regular file/);
});

test("delivery binds scenario, implementation, binary, inputs and actual frames", (t) => {
  const { record, run, save, write, image } = journey(t);
  record.approval = { by: "user", version: run("review").split(" ").at(-1), message: "Proceed" };
  write("app", "release");
  record.run = { surface: "tauri", build: "app", inputs: [], inputsUsed: ["keyboard", "mouse"] };
  save();
  run("implement", "--", "main.ts");
  record.run.surface = "preview";
  save();
  assert.throws(() => run("begin"), /shipped UI/);
  record.run.surface = "tauri";
  write(pageOwner, "implemented after preview");
  save();
  const capture = run("begin").split("\n")[0].split(" ").at(-1);
  const primary = {};
  Object.assign(record.outcome, {
    capture,
    finding: "context preserved",
    impact: "No other session changed",
    regression: "no duplicate",
    scenarios: { primary },
  });
  const frame = (step, i) => image(capture + "/primary-" + step + ".png", i);
  for (const step of ["before", "choice", "after"]) {
    primary[step] = { state: step, input: "mouse", metric: "400px" };
    frame(step, 1);
  }
  save();
  assert.throws(() => run("seal"), /Duplicate/);
  frame("choice", 2);
  frame("after", 3);
  assert.throws(() => run("seal"), /input mode/);
  primary.choice.input = "keyboard";
  save();
  run("seal");
  run("deliver");
  write("other.ts", "unrelated");
  run("deliver");
  frame("after", 4);
  assert.throws(() => run("deliver"), /Evidence/);
  frame("after", 3);
  write("app", "other build");
  assert.throws(() => run("deliver"), /capture again/);
  write("app", "release");
  write("main.ts", "edited");
  assert.throws(() => run("deliver"), /capture again/);
});

test("CI recovers an unadvertised comparison commit without changing refs", (t) => {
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
});

test("quick CI compares new branches with the default branch and checks a new root in full", (t) => {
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
});

test("pushes and PRs run the quick checks while integration and releases keep full gates", () => {
  const read = (name) => readFileSync(".github/workflows/" + name + ".yml", "utf8");
  const quick = read("ci");
  const integration = read("integration");
  const deep = read("deep-audit");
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
  assert.match(read("release-macos"), /uses: \.\/\.github\/workflows\/deep-audit\.yml/);
  assert.match(read("release-macos"), /build-macos:\s+needs: verify/);
  assert.match(deep, /if: inputs.release\s+run: make check-deep/);
  assert.match(deep, /!inputs.release .*\s+run: make check-nightly/);
});

test("integration runs Go tests and only Nightly adds race and timed fuzzing", () => {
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
});

test("the session cap and proactive delegation contract agree", () => {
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
});

test("planning distinguishes solo work, unresolved ownership and potential parallel work", (t) => {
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
});

test("runtime instructions and relevant skills point to the same workflow", () => {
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
});

function repairCapture(t, ...scopes) {
  const context = project(t);
  const { product, cwd, write } = context;
  const path = product("init", "repair", "fix", "--", ...scopes);
  const record = JSON.parse(readFileSync(join(cwd, path)));
  const save = () => write(path, JSON.stringify(record));
  Object.assign(record.plan, { request: "Resume", basis: "Restore the prior state" });
  Object.assign(record.plan.architecture, localPlan);
  record.run.surface = "daemon";
  return { ...context, path, record, save };
}

test("delivery survives staging and committing unchanged sources but rejects edits", (t) => {
  const { product, git, commit, cwd, write, path, save, record } = repairCapture(
    t,
    "main.ts",
    "new.ts"
  );
  write("new.ts", "feature");
  save();
  const capture = product("begin", "repair").split("\n")[0].split(" ").at(-1);
  Object.assign(record.outcome, { capture, finding: "verified", regression: "change", gaps: [] });
  write(join(path, "..", capture, "result.log"), "PASS");
  save();
  git("add", "new.ts");
  product("seal", "repair");
  git("restore", "--staged", "new.ts");
  product("deliver", "repair");
  git("add", "new.ts");
  commit("test: track a captured file");
  product("deliver", "repair");
  const file = join(cwd, "new.ts");
  const mode = statSync(file).mode;
  chmodSync(file, mode ^ 0o100);
  assert.throws(() => product("deliver", "repair"), /capture again/);
  chmodSync(file, mode);
  write("new.ts", "changed");
  assert.throws(() => product("deliver", "repair"), /capture again/);
  rmSync(file);
  assert.throws(() => product("deliver", "repair"), /capture again/);
});

test("legacy delivery accepts only the original permutation of all current sources", (t) => {
  const { product, git, cwd, write, path, save, record } = repairCapture(t, "main.ts", "new.ts");
  const capture = "legacy";
  const dir = join(path, "..", capture);
  const order = ["new.ts", "main.ts"];
  mkdirSync(join(cwd, dir));
  write("new.ts", "feature");
  Object.assign(record.outcome, { capture, finding: "verified", regression: "change", gaps: [] });
  save();
  const { version } = review(record, "review", "repair");
  const sources = Object.fromEntries(
    order.map((name) => {
      const file = join(cwd, name);
      return [name, [statSync(file).mode, digest(readFileSync(file))].join(":")];
    })
  );
  const binding = digest(JSON.stringify({ version, run: record.run, sources, build: null }));
  write(join(dir, "start.json"), JSON.stringify({ version, binding }));
  write(join(dir, "result.log"), "PASS");
  product("seal", "repair");
  git("add", "new.ts");
  assert.throws(() => product("deliver", "repair"), /capture again/);
  const file = join(dir, "source-order.json");
  for (const invalid of [
    ["main.ts"],
    ["new.ts", "new.ts"],
    ["new.ts", "other.ts"],
    order.toSorted(),
  ]) {
    write(file, JSON.stringify(invalid));
    assert.throws(() => product("deliver", "repair"), /capture again/);
  }
  write(file, JSON.stringify(order));
  product("deliver", "repair");
  write("main.ts", "changed");
  assert.throws(() => product("deliver", "repair"), /capture again/);
});

test("nonvisual delivery requires a nonempty log, a clean outcome and a matching receipt", (t) => {
  const { product, write, path, record, save } = repairCapture(t, "main.ts");
  save();
  const capture = product("begin", "repair").split("\n")[0].split(" ").at(-1);
  Object.assign(record.outcome, {
    capture,
    finding: "resumes",
    regression: "no duplication",
    gaps: ["restart"],
  });
  save();
  const log = join(path, "..", capture, "result.log");
  write(log, "");
  assert.throws(() => product("seal", "repair"), /gaps/);
  record.outcome.gaps = [];
  save();
  assert.throws(() => product("seal", "repair"), /Empty/);
  write(log, "PASS");
  product("seal", "repair");
  assert.throws(() => product("seal", "repair"), /EEXIST/);
  write(log, "FAIL");
  assert.throws(() => product("deliver", "repair"), /Evidence/);
});

test("an approved style cannot authorize a journey or substitute a new keyframe", (t) => {
  const { record, run, save, image, dir } = journey(t);
  const { plan } = record;
  plan.kind = "style";
  Object.assign(plan.design, { board: "choice.png", keyframe: "result.png", journeys: [] });
  save();
  record.approval = {
    by: "user",
    version: run("review").split(" ").at(-1),
    message: "Use this style",
  };
  save();
  assert.throws(() => run("implement", "--", "main.ts"), /Style approval/);
  const next = template("design", plan.scopes);
  next.plan.preview = structuredClone(plan.preview);
  next.plan.request = "New handoff";
  next.plan.design = structuredClone(plan.design);
  Object.assign(next.plan.design.style, { preset: "handoff", version: record.approval.version });
  next.plan.design.journeys = [
    {
      id: "primary",
      cancel: "Stay",
      frames: ["entry", "choice", "result", "return"].map((stage) => ({
        stage,
        screen: "Thread",
        visible: stage,
        action: "Continue",
        image: stage + ".png",
      })),
    },
  ];
  next.plan.architecture = plan.architecture;
  const folder = join(dir, "..", "journey");
  cpSync(dir, folder, { recursive: true });
  const invoke = (phase) =>
    execFileSync(
      process.execPath,
      [resolve("scripts/product-review.mjs"), phase, "journey", "--", "main.ts"],
      { cwd: join(dir, "../../.."), stdio: "pipe" }
    );
  writeFileSync(join(folder, "record.json"), JSON.stringify(next));
  invoke("review");
  assert.throws(() => invoke("implement"), /user decision/);
  image("result.png", 10);
  assert.throws(() => invoke("review"), /user decision/);
});

function draftSolution() {
  const r = template("architecture", ["packages/stave/src/controllers/chatController.ts"]);
  const { plan } = r;
  plan.request = "Protect drafts when a final reply arrives in another window";
  fillSystemPlan(plan.architecture);
  const s = plan.solution;
  s.operation = "Dictate in A then switch to B";
  s.call = "applyFinal(viewKey, generation, text)";
  s.rollback = "Disable automatic insertion and preserve manual typing";
  s.evidence = [
    { id: "lost", kind: "observed", source: "Replay 1", finding: "A final overwrote B" },
    { id: "idea", kind: "hypothesis", source: "Trace 1", finding: "The window may have changed" },
    {
      id: "editor",
      kind: "code",
      source: "Editor fixture v1",
      finding: "Final carries a draft ID",
    },
    {
      id: "notes",
      kind: "documented",
      source: "Notes fixture v2",
      finding: "Blur cancels recording",
    },
  ];
  s.peers = [
    {
      product: "Test editor",
      decision: "bind",
      evidence: "editor",
      mechanism: "Pin the draft",
      takeaway: "Keep the origin ID",
      limit: "Cannot detect a deleted and recreated draft",
    },
    {
      product: "Test notes",
      decision: "bind",
      evidence: "notes",
      mechanism: "Stop on blur",
      takeaway: "Keep cancellation explicit",
      limit: "A temporary focus change loses work",
    },
  ];
  s.decisions = [
    {
      id: "bind",
      owner: plan.architecture.modules[0].name,
      question: "Where should the final go?",
      choice: "Originating draft",
      alternative: "Active draft",
      tradeoff: "Stale finals may be dropped",
      evidence: ["lost", "idea", "editor", "notes"],
    },
  ];
  s.scenarios = [
    ["success", "final", "Finish dictation", "A receives one final"],
    ["failure", "late", "Switch before final", "B remains unchanged"],
    ["control", "manual", "Type text", "Text remains editable"],
  ].map(([kind, id, trigger, expected]) => ({
    kind,
    id,
    trigger,
    expected,
    decision: "bind",
    verify: "Compare both drafts",
  }));
  s.metrics = [
    {
      id: "overwrites",
      unit: "drafts",
      baseline: { value: 1, evidence: "lost" },
      target: 0,
      measure: "Count unintended overwrites",
    },
  ];
  return r;
}

test("architecture decisions require grounded evidence, owned modules and a failure case each", () => {
  for (const [change, expected] of [
    [
      (s) => {
        s.decisions[0].owner = "another writer";
      },
      /owner/,
    ],
    [
      (s) => {
        s.decisions[0].evidence = ["absent"];
      },
      /Unknown evidence/,
    ],
    [
      (s) => {
        s.decisions[0].evidence = ["idea"];
      },
      /hypotheses/,
    ],
    [
      (s) => {
        s.decisions[0].alternative = s.decisions[0].choice;
      },
      /distinct alternative/,
    ],
    [
      (s) => {
        s.scenarios[0].decision = "missing";
      },
      /Unknown decision/,
    ],
    [
      (s) => {
        s.decisions.push({ ...s.decisions[0], id: "uncovered" });
      },
      /failure case/,
    ],
    [
      (s) => {
        s.scenarios.pop();
      },
      /control/,
    ],
    [
      (s) => {
        s.scenarios[1].id = "final";
      },
      /distinct scenario/,
    ],
    [
      (s) => {
        s.metrics[0].baseline.evidence = "idea";
      },
      /observed evidence/,
    ],
    [
      (s) => {
        s.metrics[0].target = "low";
      },
      /numeric target/,
    ],
  ]) {
    const r = draftSolution();
    change(r.plan.solution);
    assert.throws(() => review(r, "review", "drafts"), expected);
  }
  const legacy = draftSolution();
  delete legacy.plan.solution;
  assert.throws(() => review(legacy, "review", "drafts"), /System solution required/);
  assert.ok(template("design", ["main.ts"], true).plan.solution);
  assert.equal(template("exact", ["main.ts"], true).plan.solution, undefined);
});

test("peer comparisons must inform a decision and disclose research gaps", () => {
  const r = draftSolution();
  const s = r.plan.solution;
  const inspect = () => review(r, "review", "drafts");
  const second = s.peers[1];
  second.evidence = "idea";
  assert.throws(inspect, /primary evidence/);
  second.evidence = "notes";
  s.decisions[0].evidence.pop();
  assert.throws(inspect, /Link peer evidence/);
  s.decisions[0].evidence.push("notes");
  second.product = " TEST  Editor ";
  assert.throws(inspect, /Duplicate peer/);
  s.peers.pop();
  assert.throws(inspect, /peerGap/);
  s.peerGap = "Second editor has no accessible implementation. Cancellation remains unverified.";
  inspect();
  delete s.peers;
  assert.throws(inspect, /peer comparison/);
});

test("proposal review shows the rationale and binds observations and measurements to delivery", (t) => {
  const { product, write } = project(t);
  const r = draftSolution();
  const path = product("init", "drafts", "architecture", "--", ...r.plan.scopes);
  const s = r.plan.solution;
  s.metrics[0].baseline = null;
  write(path, JSON.stringify(r));
  const text = product("review", "drafts");
  for (const value of [
    s.operation,
    s.call,
    s.decisions[0].alternative,
    s.evidence[0].finding,
    s.peers[0].takeaway,
    s.peers[1].limit,
    s.scenarios[1].expected,
    "unmeasured",
    s.rollback,
  ])
    assert.ok(text.includes(value));
  const { version } = review(r, "review", "drafts");
  r.approval = { by: "user", version, message: "Use the originating draft" };
  review(r, "implement", "drafts", r.plan.scopes);
  r.outcome.impact = "Only the originating draft changed";
  assert.throws(() => review(r, "seal", "drafts"), /passing result/);
  for (const item of s.scenarios)
    r.outcome.results[item.id] = {
      passed: true,
      observed: item.expected,
      proof: "result.log " + item.id,
    };
  assert.throws(() => review(r, "deliver", "drafts"), /measurement/);
  r.outcome.measurements.overwrites = {
    actual: 0,
    comparison: "Met target",
    proof: "result.log late",
  };
  review(r, "seal", "drafts");
  r.outcome.results.late.passed = false;
  assert.throws(() => review(r, "deliver", "drafts"), /passing result/);
  s.evidence[0].finding = "Different repro";
  assert.throws(() => review(r, "implement", "drafts", r.plan.scopes), /user decision/);
});

test("runtime and identity proposals route to the relevant skills without burdening local repairs", () => {
  const hints = suggestedSkills([
    "internal/clef/handlers_codex_stream.go",
    "internal/sandbox/relay.go",
  ]);
  for (const name of ["solir-agent-runtime", "solir-agent-identity", "solir-solution-design"])
    assert.ok(hints.includes(name));
  assert.ok(
    !suggestedSkills(["packages/ui-react/src/Button.tsx"]).includes("solir-agent-identity")
  );
});

test("an account switch routes UI reviews to identity, runtime and interaction checks", () => {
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
});

test("plan distinguishes changed lines on the same path without disclosing the diff", (t) => {
  const { flow, git, cwd, write } = project(t);
  const path = "internal/send.go";
  mkdirSync(join(cwd, "internal"));
  write(path, "submitSteer()\nplain()\n");
  git("add", path);
  git(
    "-c",
    "user.name=Tests",
    "-c",
    "user.email=tests@local",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "test: add send fixture"
  );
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
});
