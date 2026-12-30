import assert from "node:assert/strict";
import test from "node:test";
import { parseProcessProbe } from "./cua-runtime-checks.mjs";
import { FOLLOW_UP, WORKER_TITLE } from "./cua-fixtures.mjs";
import { fixtureLink, loadedPage } from "./cua-journeys-browser.mjs";
import { findElement } from "./cua-ax-helpers.mjs";
import { projectOpened, selectedAccess } from "./cua-journeys-core.mjs";
import {
  resultStaged,
  reviewReady,
  suggestedCard,
  suggestionQueued,
} from "./cua-journeys-suggestions.mjs";
import { autoDispatchSelected, dispatchOption, workerOpenButton } from "./cua-journeys-runtime.mjs";

function control(role, label, enabled = true) {
  return { role, label, enabled, value: "" };
}

test("an opened project needs a fresh coordinator in Suggest with no active threads", () => {
  const access = control("AXComboBox", "Project access");
  const suggest = control("AXStaticText", "Suggest");
  const read = control("AXStaticText", "Read only");
  const main = [
    control("AXHeading", "Working in sample-repo"),
    control("AXButton", "sample-repo"),
    control("AXStaticText", "Coordinator"),
    control("AXHeading", "No threads yet"),
  ];
  const ready = [...main, access, suggest];
  assert.equal(projectOpened(ready), true);
  for (const element of ready) {
    assert.equal(projectOpened(ready.filter((item) => item !== element)), false);
  }
  assert.equal(projectOpened([...ready, control("AXTextField", "Folder Path")]), false);
  assert.equal(projectOpened([...main, access, read, suggest]), false);
  assert.equal(
    projectOpened([...main, access, control("AXStaticText", "Auto-dispatch"), suggest]),
    false
  );
  assert.equal(selectedAccess([access, read], "Read only"), true);
  assert.equal(selectedAccess([access, suggest, read], "Read only"), false);
  assert.equal(selectedAccess([access, control("AXButton", "Suggest")], "Suggest"), false);
});

const accessMode = [control("AXComboBox", "Project access"), control("AXStaticText", "Suggest")];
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
    control("AXHeading", "Ready to start 1"),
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

test("the coordinator menu exposes its hint as part of the Auto-dispatch option", () => {
  const list = control("AXList", "");
  const hint = control(
    "AXStaticText",
    "Auto-dispatch Each agent uses its own permissions. Resolve requests here."
  );
  const access = control("AXComboBox", "Project access");
  const sidebar = control("AXButton", "Auto-dispatch");
  assert.equal(dispatchOption([sidebar, list, hint]), hint);
  assert.equal(dispatchOption([hint]), null);
  assert.equal(dispatchOption([access, list, hint]), null);
  assert.equal(dispatchOption([list, sidebar, hint]), null);
  assert.equal(dispatchOption([list, control("AXStaticText", "Auto-dispatch disabled")]), null);
  assert.equal(autoDispatchSelected([access, hint]), false);
});

test("Auto-dispatch must be selected on Project access, not merely present in a menu", () => {
  const access = control("AXComboBox", "Project access");
  const dispatch = control("AXStaticText", "Auto-dispatch");
  const read = control("AXStaticText", "Read only");
  assert.equal(autoDispatchSelected([]), false);
  assert.equal(autoDispatchSelected([dispatch]), false);
  assert.equal(autoDispatchSelected([access, read, dispatch]), false);
  assert.equal(autoDispatchSelected([access, dispatch]), true);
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
