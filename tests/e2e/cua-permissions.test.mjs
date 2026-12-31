import assert from "node:assert/strict";
import test from "node:test";
import { docsApproval, overviewApproval, parallelWorkers } from "./cua-permissions.mjs";

function control(role, label, enabled = true) {
  return { role, label, enabled, value: "" };
}

test("native approval requires exactly one matching worker command and one bound action", () => {
  const target = control("AXStaticText", "make docs-check");
  const detail = control("AXStaticText", "Claude requests Bash execution");
  const reject = control("AXButton", "Reject");
  const allow = control("AXButton", "Allow once");
  const active = [target, detail, reject, allow];
  assert.equal(docsApproval(active), allow);
  for (const entry of active)
    assert.equal(docsApproval(active.filter((item) => item !== entry)), null);
  for (const extra of [target, allow, control("AXButton", "Always allow")]) {
    assert.equal(docsApproval([...active, extra]), null);
  }
  assert.equal(docsApproval([detail, reject, target, allow]), null);
  assert.equal(
    docsApproval([target, detail, reject, control("AXPopUpButton", "Allow once")]),
    null
  );
  assert.equal(
    docsApproval([control("AXStaticText", "make docs-check-alt"), detail, reject, allow]),
    null
  );
});

test("one approval belongs below the selected Overview row and moves out of a hidden list", () => {
  const tab = control("AXCheckBox", "Threads");
  const waiting = control("AXButton", "Waiting on you 1");
  const item = control("AXButton", "Review Check documentation");
  const action = control("AXButton", "Allow once");
  const card = [
    control("AXStaticText", "make docs-check"),
    control("AXStaticText", "Claude requests Bash execution"),
    control("AXButton", "Reject"),
    action,
  ];
  const list = [tab, waiting, item, ...card];
  assert.deepEqual(overviewApproval([item, ...list]), { item, action });
  for (const missing of list)
    assert.equal(overviewApproval(list.filter((row) => row !== missing)), null);
  assert.equal(overviewApproval([...card, ...list]), null);
  assert.equal(overviewApproval([...list, control("AXButton", "All threads")]), null);
  assert.equal(overviewApproval([tab, ...card, waiting, item]), null);
});

test("parallel execution requires both live rows, matching counts and no approval", () => {
  const both = [
    control("AXButton", "Overview · 2 running"),
    control("AXButton", "Working 2"),
    control("AXStaticText", "I started two threads"),
    control("AXButton", "Review Review the README"),
    control("AXButton", "Review Check documentation"),
  ];
  assert.equal(parallelWorkers(both), true);
  for (const row of both) assert.equal(parallelWorkers(both.filter((el) => el !== row)), false);
  assert.equal(
    parallelWorkers([control("AXButton", "Overview · 1 running"), ...both.slice(1)]),
    false
  );
  assert.equal(parallelWorkers([...both, control("AXButton", "Allow once")]), false);
});
