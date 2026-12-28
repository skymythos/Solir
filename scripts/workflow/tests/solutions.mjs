import assert from "node:assert/strict";
import { review, template } from "../../product-review.mjs";
import { fillSystemPlan, project } from "./fixtures.mjs";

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

export function architectureEvidence() {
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
}

export function peerComparison() {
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
}

export function proposalDelivery(t) {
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
}
