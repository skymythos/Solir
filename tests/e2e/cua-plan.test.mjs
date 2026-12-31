import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { evidenceDir } from "../../scripts/workflow-scope.mjs";
import { MissingView } from "./cua-ax-helpers.mjs";
import { createReport, finishReport, runPlan, saveReport } from "./cua-plan.mjs";

function suite(t, filter) {
  const dir = mkdtempSync(join(evidenceDir(), "solir-cua-plan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = createReport(filter);
  const save = () => saveReport(dir, report);
  const events = [];
  let sessionDir;
  function drive(name) {
    events.push(name);
    const file = join(sessionDir, name + ".png");
    const pixel =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    writeFileSync(file, pixel, "base64");
    writeFileSync(join(sessionDir, name + ".ax.json"), JSON.stringify([{ role: "AXWindow" }]));
    return { status: "PASS", screenshots: [file] };
  }
  async function execute(action = drive) {
    const open = async (session, run) => {
      events.push("open " + session.group);
      sessionDir = join(dir, session.group);
      mkdirSync(sessionDir);
      try {
        session.accessoryAtLaunch = true;
        await run(action);
        session.accessoryAtFinish = true;
      } finally {
        events.push("close " + session.group);
        session.runtimeGroupReleased = true;
        session.closed = true;
      }
    };
    await runPlan(report, open, save);
    report.displayReleased = true;
    save();
  }
  const read = (ledger) => JSON.parse(readFileSync(join(dir, "cua-desktop-" + ledger + ".json")));
  return { dir, report, events, execute, save, drive, read };
}

test("only a complete run with independent cleanup can publish a full ledger", async (t) => {
  const run = suite(t);
  await run.execute();
  assert.equal(Object.keys(run.report.journeys).length, 14);
  assert.deepEqual(run.report.sessions.auto.active, ["permissionAuto"]);
  assert.deepEqual(run.report.sessions.full.active, ["permissionFull"]);
  assert.deepEqual(run.report.sessions.delivery.active, ["projectDelivery"]);
  assert.deepEqual(run.report.sessions.proposals.active, ["projectSuggestions"]);
  assert.deepEqual(run.report.sessions.decisions.active, ["decisionSettings"]);
  assert.equal(existsSync(join(run.dir, "cua-desktop-summary.json")), false);
  assert.equal(finishReport(run.dir, true, true), true);
  const result = run.read("summary");
  assert.equal(result.status, "PASS");
  assert.equal(result.runnerCleanup, true);
  assert.equal(existsSync(join(run.dir, "cua-desktop-pending.json")), false);
});

test("focus rejects unknown or repeated targets and cannot certify all journeys", async (t) => {
  for (const filter of ["", " , ", "shell", "workbench,workbench", "workbench,unknown"]) {
    assert.throws(() => createReport(filter), /unique desktop journeys/);
  }
  const run = suite(t, "workbench");
  await run.execute();
  assert.deepEqual(run.events, ["open project", "workbench", "close project"]);
  assert.equal(finishReport(run.dir, true, true), true);
  assert.deepEqual(Object.keys(run.read("focused").journeys), ["workbench"]);
  assert.equal(existsSync(join(run.dir, "cua-desktop-summary.json")), false);
});

test("missing UI blocks dependent steps but allows another isolated group after cleanup", async (t) => {
  const run = suite(t, "projectOnboarding,workbench,computerUse");
  await run.execute((name) => {
    if (name === "projectOnboarding") throw new MissingView("Missing access review");
    return run.drive(name);
  });
  assert.deepEqual(run.events, [
    "open project",
    "close project",
    "open desktop",
    "computerUse",
    "close desktop",
  ]);
  assert.equal(finishReport(run.dir, true, true), false);
  const { journeys } = run.read("failure");
  assert.equal(journeys.projectOnboarding.status, "FAIL");
  assert.equal(journeys.workbench.status, "BLOCKED");
  assert.equal(journeys.computerUse.status, "PASS");
});

test("a refused action stops other live input even when its own group closes", async (t) => {
  const run = suite(t, "computerUse,skillsAndChat");
  await assert.rejects(
    run.execute(() => {
      throw new Error("Background refused");
    }),
    /Background refused/
  );
  assert.deepEqual(run.events, ["open desktop", "close desktop"]);
  assert.equal(finishReport(run.dir, false, true), false);
  const result = run.read("failure");
  assert.equal(result.journeys.skillsAndChat.status, "BLOCKED");
  assert.equal(result.status, "BLOCKED");
});

test("a missing view cannot suppress a session cleanup failure", async (t) => {
  const { report, save } = suite(t, "modelManagement,skillsAndChat");
  await assert.rejects(
    runPlan(
      report,
      () => {
        throw new MissingView("failed setup");
      },
      save
    ),
    /failed setup/
  );
  assert.deepEqual(Object.keys(report.sessions), ["providers"]);
});

for (const [reason, breakProof] of [
  [
    "missing launch policy",
    (run) => {
      delete run.report.sessions.navigation.accessoryAtLaunch;
    },
  ],
  [
    "lost background policy",
    (run) => {
      run.report.sessions.navigation.accessoryAtFinish = false;
    },
  ],
  [
    "missing screenshot",
    (run) => {
      run.report.journeys.destinations.screenshots = [];
    },
  ],
  [
    "missing result",
    (run) => {
      delete run.report.journeys.destinations;
    },
  ],
  [
    "lost sidecar",
    (run) => {
      run.report.sessions.navigation.runtimeGroupReleased = false;
    },
  ],
  [
    "incomplete session cleanup",
    (run) => {
      run.report.sessions.navigation.closed = false;
    },
  ],
  ["removed capture", (run) => rmSync(run.report.journeys.destinations.screenshots[0])],
  [
    "corrupt PNG",
    (run) => writeFileSync(run.report.journeys.destinations.screenshots[0], "broken"),
  ],
  [
    "missing accessibility snapshot",
    (run) => rmSync(join(run.dir, "navigation", "destinations.ax.json")),
  ],
  [
    "reused capture",
    (run) => {
      run.report.journeys.workbench.screenshots = run.report.journeys.projectOnboarding.screenshots;
    },
  ],
  [
    "linked capture",
    (run) => {
      const file = run.report.journeys.destinations.screenshots[0];
      rmSync(file);
      symlinkSync(run.report.journeys.workbench.screenshots[0], file);
    },
  ],
  [
    "missing driver release",
    (run) => {
      run.report.displayReleased = false;
    },
  ],
  [
    "WindowServer cleanup",
    (run) => {
      run.cleanup = false;
    },
  ],
]) {
  test("a run with " + reason + " cannot pass", async (t) => {
    const run = suite(t);
    await run.execute();
    breakProof(run);
    run.save();
    assert.equal(finishReport(run.dir, true, run.cleanup ?? true), false);
    assert.equal(run.read("failure").status, "BLOCKED");
    assert.equal(existsSync(join(run.dir, "cua-desktop-summary.json")), false);
  });
}
