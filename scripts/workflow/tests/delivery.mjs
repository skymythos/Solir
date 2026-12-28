import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { review } from "../../product-review.mjs";
import { digest } from "../../workflow-scope.mjs";
import { journey, localPlan, pageOwner, project } from "./fixtures.mjs";

export function visualReceipt(t) {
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
}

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

export function stableSources(t) {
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
}

export function legacySourceOrder(t) {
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
}

export function nonvisualReceipt(t) {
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
}
