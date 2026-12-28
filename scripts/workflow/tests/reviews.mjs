import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { review, template } from "../../product-review.mjs";
import { digest } from "../../workflow-scope.mjs";
import { fillSystemPlan, journey, localPlan, pageOwner, project } from "./fixtures.mjs";

export function implementationPlan(t) {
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
}

export function reviewBoundaries() {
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
}

export function visualPreview(t) {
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
}

export function nativePreview(t) {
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
}

export function designDecision(t) {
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
}

export function styleDecision(t) {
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
}
