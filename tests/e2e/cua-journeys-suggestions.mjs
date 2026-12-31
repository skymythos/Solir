import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import {
  findAllElements,
  findElement,
  takeShot,
  waitForView,
  waitPress,
} from "./cua-ax-helpers.mjs";
import {
  FIRST_QUESTION,
  FOLLOW_UP,
  SIDE_QUESTION,
  TURN_GATE,
  WORKER_TITLE,
} from "./cua-fixtures.mjs";
import { selectedAccess } from "./cua-access.mjs";
import { reviewProjectLimits } from "./cua-coordination.mjs";
import { typeDraft } from "./cua-journeys-runtime.mjs";

const SEND = { role: "AXButton", text: /^Send message$/ };
const STOP = { role: "AXButton", text: /^Stop generating$/ };
const REVIEW = { role: "AXButton", text: new RegExp("^Review " + WORKER_TITLE + "$") };
const START = { role: "AXButton", text: /^Start$/ };
const PICKER = { role: "AXPopUpButton", text: /^Select model · / };
const READY = "Select model · Sonnet 4.6 · High";
const WORKER = "Select model · Opus 4.6 · Max";
const PAIR = "claude-sonnet-4-6 high";
const CHILD_PAIR = "claude-opus-4-6 max";
const CHILD_RESPONSE = "The greeting is in src/hello.ts. Checked with " + CHILD_PAIR;
const MAIN_DRAFT = "Keep the existing greeting.";
const RETURN = { role: "AXButton", text: /^Bring to main chat$/ };
const MAIN_FIELD = { role: "AXTextArea", text: /^Ask anything or describe a task/ };

function hasText(els, text) {
  return Boolean(findElement(els, { role: "AXStaticText", text }));
}

function runningMain(els) {
  const picker = findElement(els, PICKER);
  return Boolean(
    selectedAccess(els, "Manual") &&
    findElement(els, STOP) &&
    picker?.label ===
      "Select model · Next turn · Sonnet 4.6 · High · Running with Sonnet 4.6 · High"
  );
}

export function suggestionQueued(els) {
  const entries = findAllElements(els, { role: "AXPopUpButton", text: FOLLOW_UP });
  return (
    runningMain(els) &&
    hasText(els, /^Queued follow-ups$/) &&
    hasText(els, /^After this turn$/) &&
    entries.length === 1 &&
    entries[0].label === FOLLOW_UP + " Sonnet 4.6 · High" &&
    !findElement(els, { role: "AXButton", text: /^Send now$/ }) &&
    !findElement(els, REVIEW)
  );
}

async function queueSuggestion(ctx) {
  const path = join(ctx.home, "sample-repo", TURN_GATE);
  execFileSync("/usr/bin/mkfifo", ["-m", "600", path]);
  const gate = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
  try {
    await typeDraft(ctx, FIRST_QUESTION);
    await waitPress(ctx, SEND, "First project turn", runningMain);
    takeShot(ctx, "24-running-main");
    await typeDraft(ctx, FOLLOW_UP);
    await waitPress(ctx, SEND, "Queued suggestion after the current turn", suggestionQueued);
    takeShot(ctx, "25-queued-suggestion");
    if (writeSync(gate, "1") !== 1) throw new Error("Missing turn release");
    await waitForView(ctx, "First turn completed", (els) =>
      hasText(els, "Layout reviewed with " + PAIR)
    );
  } finally {
    closeSync(gate);
    unlinkSync(path);
  }
}

export function suggestedCard(els) {
  return Boolean(
    hasText(els, "Review proposed with " + PAIR) &&
    findElement(els, { role: "AXHeading", text: /^Suggested 1$/ }) &&
    findAllElements(els, { role: "AXStaticText", text: FOLLOW_UP }).length === 1 &&
    !hasText(els, /^Queued follow-ups$/) &&
    findElement(els, PICKER)?.label === READY &&
    findElement(els, REVIEW) &&
    findElement(els, START) &&
    !findElement(els, STOP) &&
    !hasText(els, "Greeting reviewed with")
  );
}

function threadControls(els) {
  const back = findElement(els, { role: "AXButton", text: /^All threads$/ });
  if (!back) return [];
  return els.slice(els.indexOf(back) + 1);
}

export function reviewReady(els) {
  const panel = threadControls(els);
  if (findElement(panel, { role: "AXHeading" })?.label !== WORKER_TITLE) return null;
  if (!hasText(panel, /^Read only$/) || !hasText(panel, /^Thread model$/)) return null;
  if (findElement(panel, PICKER)?.label !== WORKER) return null;
  return findElement(panel, START);
}

function completedThread(els) {
  const panel = threadControls(els);
  if (findElement(els, PICKER)?.label !== READY || findElement(panel, PICKER)?.label !== WORKER)
    return null;
  if (!hasText(panel, "Greeting reviewed with " + CHILD_PAIR) || !hasText(panel, /^Completed$/))
    return null;
  return findElement(panel, { role: "AXTextArea", text: /Side Chat input|Ask a quick follow-up/ });
}

async function inspectSuggestion(ctx) {
  await waitForView(ctx, "Actionable proposal without a worker", suggestedCard);
  takeShot(ctx, "26-suggested-task");
  await waitPress(ctx, REVIEW, "Review suggestion in right panel", reviewReady);
  takeShot(ctx, "27-review-assignment");
  const start = await waitForView(ctx, "Start only the reviewed assignment", reviewReady);
  ctx.win.press(start.result.row);
  await waitForView(ctx, "Worker finished in the right panel", completedThread);
  takeShot(ctx, "28-approved-worker");
}

async function followUp(ctx) {
  await typeDraft(ctx, MAIN_DRAFT);
  const side = await waitForView(
    ctx,
    "Child follow-up field without losing the main draft",
    (els) => findElement(els, MAIN_FIELD)?.value === MAIN_DRAFT && completedThread(els)
  );
  ctx.win.typeText(side.result.row, SIDE_QUESTION);
  const send = await waitForView(ctx, "Send only in the child", (els) =>
    findElement(threadControls(els), SEND)
  );
  ctx.win.press(send.result.row);
  await waitForView(
    ctx,
    "Child keeps the reviewed model",
    (els) =>
      hasText(threadControls(els), CHILD_RESPONSE) &&
      completedThread(els) &&
      findElement(threadControls(els), RETURN) &&
      findElement(els, MAIN_FIELD)?.value === MAIN_DRAFT
  );
  takeShot(ctx, "29-child-follow-up");
  await waitPress(ctx, RETURN, "Latest reply staged without sending", resultStaged);
  takeShot(ctx, "30-staged-result");
}

export function resultStaged(els) {
  const draft = findElement(els, MAIN_FIELD);
  const expected = [MAIN_DRAFT, "", "From thread “" + WORKER_TITLE + "”", CHILD_RESPONSE].join(
    "\n"
  );
  if (draft?.value !== expected || findElement(els, STOP)) return false;
  const panel = threadControls(els);
  if (!panel.length || !hasText(panel, CHILD_RESPONSE)) return false;
  const main = els.slice(0, els.indexOf(panel[0]));
  if (!main.includes(draft)) return false;
  return unsentDraft(main, draft);
}

function unsentDraft(main, draft) {
  const conversation = main.slice(0, main.indexOf(draft));
  return Boolean(
    findElement(main, SEND) &&
    !hasText(conversation, CHILD_RESPONSE) &&
    selectedAccess(main, "Manual") &&
    findElement(main, PICKER)?.label === READY
  );
}

export async function runProjectSuggestionsJourney(ctx) {
  await reviewProjectLimits(ctx);
  await queueSuggestion(ctx);
  await inspectSuggestion(ctx);
  await followUp(ctx);
  ctx.gaps.push(
    "Native model menus are read-only in this test. Headless Canvas covers direct menu selection."
  );
  return { status: "PASS", main: PAIR, child: CHILD_PAIR, title: WORKER_TITLE, staged: true };
}
