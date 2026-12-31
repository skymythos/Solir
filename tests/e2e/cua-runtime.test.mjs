import assert from "node:assert/strict";
import test from "node:test";
import { docsApproval } from "./cua-permissions.mjs";
import { parseProcessProbe } from "./cua-runtime-checks.mjs";
import { FOLLOW_UP, WORKER_TITLE } from "./cua-fixtures.mjs";
import { emptyEdit } from "./cua-coordination.mjs";
import { fixtureLink, loadedPage } from "./cua-journeys-browser.mjs";
import { findElement } from "./cua-ax-helpers.mjs";
import { projectOpened } from "./cua-journeys-core.mjs";
import { selectedAccess } from "./cua-access.mjs";
import {
  resultStaged,
  reviewReady,
  suggestedCard,
  suggestionQueued,
} from "./cua-journeys-suggestions.mjs";
import {
  permissionChoices,
  selectedPermission,
  workerOpenButton,
} from "./cua-journeys-runtime.mjs";

function control(role, label, enabled = true) {
  return { role, label, enabled, value: "" };
}

test("an opened project needs a fresh coordinator in Auto with no active threads", () => {
  const automatic = control("AXButton", "Conversation permissions · Auto");
  const read = control("AXButton", "Conversation permissions · Plan");
  const main = [
    control("AXHeading", "sample-repo"),
    control("AXButton", "sample-repo"),
    control("AXHeading", "Working in the original folder"),
    control("AXStaticText", "Original folder"),
  ];
  const ready = [...main, automatic];
  assert.equal(projectOpened(ready), true);
  for (const element of ready) {
    assert.equal(projectOpened(ready.filter((item) => item !== element)), false);
  }
  assert.equal(projectOpened([...ready, control("AXTextField", "Folder Path")]), false);
  assert.equal(projectOpened([...main, read]), false);
  assert.equal(selectedAccess([read], "Plan"), true);
  assert.equal(selectedAccess([automatic, control("AXButton", "Manual")], "Manual"), false);
});

const accessMode = [control("AXButton", "Conversation permissions · Auto · Manual")];
const mainModel = control("AXPopUpButton", "Select model · Sonnet 4.6 · High");
const workerModel = control("AXPopUpButton", "Select model · Opus 4.6 · Max");
const stop = control("AXButton", "Stop generating");
const back = control("AXButton", "All threads");
const review = control("AXButton", "Review " + WORKER_TITLE);
const start = control("AXButton", "Start");

test("one queued suggestion needs an enabled next-turn model alongside the running model", () => {
  const running = control(
    "AXPopUpButton",
    "Select model · Next turn · Sonnet 4.6 · High · Running with Sonnet 4.6 · High"
  );
  const entry = control("AXPopUpButton", FOLLOW_UP + " Sonnet 4.6 · High");
  const queue = [
    ...accessMode,
    stop,
    control("AXStaticText", "Queued follow-ups"),
    control("AXStaticText", "After this turn"),
  ];
  const ready = [...queue, entry, running];
  assert.equal(suggestionQueued(ready), true);
  for (const invalid of [entry, review, control("AXButton", "Send now")]) {
    assert.equal(suggestionQueued([...ready, invalid]), false);
  }
  assert.equal(suggestionQueued([...queue, entry, mainModel]), false);
  assert.equal(suggestionQueued([...queue, entry, { ...running, enabled: false }]), false);
});

test("a proposal needs exactly one delivered follow-up and a pending, unstarted card", () => {
  const prompt = control("AXStaticText", FOLLOW_UP);
  const card = [
    control("AXStaticText", "Review proposed with claude-sonnet-4-6 high"),
    control("AXHeading", "Suggested 1"),
    prompt,
    mainModel,
    review,
    start,
  ];
  assert.equal(suggestedCard(card), true);
  for (const stale of [
    prompt,
    stop,
    control("AXStaticText", "Queued follow-ups"),
    control("AXStaticText", "Greeting reviewed with claude-opus-4-6 max"),
  ]) {
    assert.equal(suggestedCard([...card, stale]), false);
  }
});

test("a main card cannot stand in for the reviewed read-only assignment in the panel", () => {
  const panel = [
    back,
    control("AXHeading", WORKER_TITLE),
    control("AXStaticText", "Read only"),
    control("AXStaticText", "Thread model"),
    workerModel,
    start,
  ];
  assert.equal(reviewReady(panel), start);
  for (const required of panel) {
    assert.equal(reviewReady([start, ...panel.filter((item) => item !== required)]), null);
  }
  assert.equal(reviewReady([...panel.slice(0, -2), mainModel, start]), null);
});

test("the returned draft preserves prior text and stages the latest answer exactly once", () => {
  const answer = control(
    "AXStaticText",
    "The greeting is in src/hello.ts. Checked with claude-opus-4-6 max"
  );
  const value = [
    "Keep the existing greeting.",
    "",
    "From thread “" + WORKER_TITLE + "”",
    answer.label,
  ].join("\n");
  const draft = { ...control("AXTextArea", "Ask anything or describe a task…"), value };
  const tail = [
    control("AXStaticText", value),
    ...accessMode,
    mainModel,
    control("AXButton", "Send message"),
    back,
    answer,
  ];
  assert.equal(resultStaged([draft, ...tail]), true);
  assert.equal(resultStaged([answer, draft, ...tail]), false);
  assert.equal(resultStaged([draft, ...tail, stop]), false);
  assert.equal(resultStaged([{ ...draft, value: answer.label }, ...tail]), false);
  assert.equal(resultStaged([{ ...draft, value: value + answer.label }, ...tail]), false);
});

test("permission checks require a closed disclosure with the selected setting on a pressable button", () => {
  const label = "Conversation permissions · Auto";
  const trigger = control("AXButton", label);
  assert.equal(selectedPermission([trigger], "Auto"), trigger);
  assert.equal(selectedPermission([trigger], "Full Access"), null);
  assert.equal(selectedPermission([control("AXPopUpButton", label)], "Auto"), null);
  assert.equal(selectedPermission([control("AXButton", label, false)], "Auto"), null);
  assert.equal(
    selectedPermission([trigger, control("AXButton", "Confirm full access")], "Auto"),
    null
  );
  assert.equal(
    selectedPermission(
      [trigger, control("AXCheckBox", "Auto"), control("AXCheckBox", "Full Access")],
      "Auto"
    ),
    null
  );
});

test("the permission menu requires both active choices", () => {
  const auto = control("AXCheckBox", "Auto");
  const full = control("AXButton", "Full Access");
  assert.equal(permissionChoices([auto, full]), full);
  assert.equal(permissionChoices([full]), null);
  assert.equal(permissionChoices([auto, control("AXButton", "Full Access", false)]), null);
  assert.equal(permissionChoices([auto, control("AXButton", "Automatic")]), null);
});

test("only the matching task card in the active overview can open a worker", () => {
  const trigger = control("AXCheckBox", "Tasks Overview");
  const heading = control("AXHeading", "Tasks Overview");
  const card = control("AXButton", "Done " + WORKER_TITLE + " Direct claude");
  const wrong = control("AXButton", "Review a different task");
  const open = control("AXButton", "Open");
  assert.equal(workerOpenButton([trigger, card, open]), null);
  assert.equal(workerOpenButton([card, heading, wrong, open]), null);
  assert.equal(workerOpenButton([heading, card, wrong, open]), null);
  assert.equal(workerOpenButton([heading, card, control("AXButton", "Open", false)]), null);
  const target = control("AXButton", "Open");
  assert.equal(workerOpenButton([heading, wrong, open, card, target]), target);
});

test("the new-tab launcher selects only the direct fixture URL button", () => {
  const url = "http://127.0.0.1:36541/proof";
  const match = fixtureLink(url);
  const open = control("AXButton", "Open " + url);
  const rejected = [
    control("AXPopUpButton", "Open " + url),
    control("AXButton", "Open " + url + "/other"),
    control("AXButton", "Search the web for " + url),
    control("AXButton", "Open " + url.replaceAll(".", "x")),
  ];
  assert.equal(findElement(rejected, match), null);
  assert.equal(findElement([...rejected, open], match), open);
});

test("an embedded navigation needs a fresh loopback request and matching rendered title", () => {
  const fixture = {
    getHits: () => 1,
    getUserAgent: () =>
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  };
  const bareWebKit = {
    getHits: () => 1,
    getUserAgent: () =>
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  };
  const address = control("AXTextField", "Browser address bar");
  const reload = control("AXButton", "Reload page");
  const title = control("AXRadioButton", "Solir Local Browser Proof #1");
  const stale = control("AXRadioButton", "Solir Local Browser Proof #10");
  assert.equal(loadedPage([address, title, reload], fixture, 1), false);
  assert.equal(loadedPage([address, title, reload], bareWebKit, 0), false);
  assert.equal(loadedPage([address, stale, reload], fixture, 0), false);
  assert.equal(loadedPage([address, reload], fixture, 0), false);
  assert.equal(loadedPage([address, title], fixture, 0), false);
  assert.equal(loadedPage([title, reload], fixture, 0), false);
  assert.equal(loadedPage([address, title, reload], fixture, 0), true);
});

test("an empty edit needs the right detail panel and cannot offer a result or merge", () => {
  const label = control("AXStaticText", "No changes delivered");
  const title = control("AXHeading", "Fix the greeting");
  const reply = control("AXStaticText", "The greeting is fixed.");
  const detail = [back, title, label, reply];
  assert.equal(emptyEdit(detail), true);
  assert.equal(emptyEdit([label, back, title, reply]), false);
  for (const remove of detail) {
    assert.equal(emptyEdit(detail.filter((item) => item !== remove)), false);
  }
  for (const action of ["Confirm merge", "Bring to main chat"]) {
    assert.equal(emptyEdit([...detail, control("AXButton", action)]), false);
  }
});

test("JXA accessory policy accepts only the exact numeric or string enum", () => {
  const probe = { identifier: "ai.solir.desktop.cua", active: false, front: 12 };
  const read = (patch) => parseProcessProbe(JSON.stringify({ ...probe, ...patch }), 34);
  assert.equal(read({ policy: "1" }), 12);
  assert.equal(read({ policy: 1 }), 12);
  for (const policy of [null, true, "01", "1 ", "0", "2", [1]]) {
    assert.throws(() => read({ policy }), /background isolation/);
  }
  assert.throws(() => read({ policy: "1", active: true }), /background isolation/);
  assert.throws(() => read({ policy: "1", identifier: "other" }), /background isolation/);
});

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
