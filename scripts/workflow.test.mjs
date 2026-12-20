import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { review, template } from "./product-review.mjs";
import { crc32, deflateSync } from "node:zlib";
import { modelTargets, suggestedSkills } from "./workflow-scope.mjs";

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), "solir-workflow-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  const git = (...args) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  write("main.ts", "base");
  write("other.ts", "base");
  git("add", ".");
  git(
    "-c",
    "user.name=Tests",
    "-c",
    "user.email=tests@local",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "test: create baseline"
  );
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
});

test("route affected models without a blanket formal run", () => {
  assert.deepEqual(modelTargets(["docs/workflow.md", "packages/ui-react/src/Icon.tsx"]), []);
  assert.deepEqual(modelTargets(["internal/sandbox"]), ["model-clef"]);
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
  assert.match(flow("plan", "--", ...scopes), /System plan required/);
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
      continue;
    }
    review(item, "implement", "item");
    item.plan.newDecisions = true;
    assert.throws(() => review(item, "implement", "item"), /decision/);
  }
});

function journey(t) {
  const { cwd, write, product } = project(t);
  const path = product("init", "handoff", "design", "--", "main.ts");
  const dir = join(cwd, path, "..");
  const record = JSON.parse(readFileSync(join(cwd, path)));
  const save = () => write(path, JSON.stringify(record));
  const run = (phase, ...args) => product(phase, "handoff", ...args);
  const { plan } = record;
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
  const image = (name, index) => {
    const chunk = (name, data) => {
      const bytes = Buffer.alloc(data.length + 12);
      bytes.writeUInt32BE(data.length);
      bytes.write(name, 4);
      data.copy(bytes, 8);
      bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
      return bytes;
    };
    const png = Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", Buffer.from("00000001000000010806000000", "hex")),
      chunk("IDAT", deflateSync(Buffer.from([0, index, 0, 0, 255]))),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    writeFileSync(join(dir, name), png);
  };
  image("anchor.png", 1);
  for (const [i, frame] of j.frames.entries()) {
    Object.assign(frame, { visible: "thread", screen: "chat", action: "continue" });
    image(frame.image, i + 2);
  }
  save();
  return { cwd, dir, write, record, run, save, image };
}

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

test("integration runs Go tests and only Nightly adds race and timed fuzzing", () => {
  const make = readFileSync("Makefile", "utf8");
  assert.match(make, /^check-go: check-go-static test-go$/m);
  assert.match(make, /^check-nightly: check-deep race check-fuzz$/m);
  assert.match(make, /^check-deep: check-gate check-formal$/m);
  assert.match(readFileSync(".github/workflows/deep-audit.yml", "utf8"), /run: make check-nightly/);
  assert.doesNotMatch(
    readFileSync(".github/workflows/ci.yml", "utf8"),
    /check-nightly|\bcheck-fuzz\b|\brace\b/
  );
  assert.doesNotMatch(readFileSync("scripts/solir-quality.py", "utf8"), /["']race["']|check-fuzz/);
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

test("nonvisual delivery requires a nonempty log, a clean outcome and a matching receipt", (t) => {
  const { product, cwd, write } = project(t);
  const path = product("init", "repair", "fix", "--", "main.ts");
  const record = JSON.parse(readFileSync(join(cwd, path)));
  const save = () => write(path, JSON.stringify(record));
  Object.assign(record.plan, { request: "Resume", basis: "Restore the prior state" });
  Object.assign(record.plan.architecture, localPlan);
  record.run.surface = "daemon";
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
  const next = template("design", ["main.ts"]);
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
