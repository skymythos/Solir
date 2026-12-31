import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DELIVERY_REQUEST, DELIVERY_REVIEW } from "./cua-fixtures.mjs";
import { typeDraft } from "./cua-journeys-runtime.mjs";
import { findElement, takeShot, waitForView, waitPress } from "./cua-ax-helpers.mjs";
import { manualProject } from "./cua-access.mjs";

const button = (text) => ({ role: "AXButton", text });
const PROJECTS = button(/^Projects$/);
const DEFAULTS = new Map([
  ["Suggestions per request", 4],
  ["Tasks per confirmation", 2],
  ["Concurrent threads", 6],
  ["Consecutive coordination rounds", 5],
  ["Automatic edits per verification", 2],
]);

export function inheritedProjectLimits(els) {
  const save = findElement(els, { ...button(/^Save limits$/), enabled: false });
  if (!save || save.enabled) return false;
  const fields = els.filter((e) => e.role === "AXTextField" && DEFAULTS.has(e.label));
  const hints = els.filter(
    (e) => e.role === "AXStaticText" && /^Global defaults · [0-9]+$/.test(e.label)
  );
  if (fields.length !== DEFAULTS.size || hints.length !== fields.length) return false;
  if (new Set(fields.map((field) => field.label)).size !== DEFAULTS.size) return false;
  for (const [index, field] of fields.entries()) {
    if (hints[index].label !== "Global defaults · " + DEFAULTS.get(field.label)) return false;
  }
  return !!findElement(els, { text: "Available slots (6) · Tasks you can start now (2)" });
}

const ADVANCED = button(/^Advanced settings$/);
const choice = (text) => ({ role: ["AXCheckBox", "AXButton"], text });
const MANUAL = choice(/^Manual$/);

export function simpleProjectControls(els) {
  return Boolean(
    findElement(els, { role: "AXHeading", text: /^Project settings$/ }) &&
    findElement(els, { role: "AXTextArea", text: /^Project instructions$/ }) &&
    findElement(els, { role: "AXTextArea", text: /^Project memory$/ }) &&
    !findElement(els, choice(/^Automatic$/)) &&
    !findElement(els, MANUAL) &&
    findElement(els, ADVANCED) &&
    !els.some((e) => e.role === "AXTextField" && DEFAULTS.has(e.label)) &&
    !findElement(els, { ...button(/^Save limits$/), enabled: false }) &&
    !findElement(els, choice(/^Global defaults$/))
  );
}

async function openProjectControls(ctx) {
  await waitPress(ctx, button(/^Settings$/), "Open settings", (els) => findElement(els, PROJECTS));
  await waitPress(ctx, PROJECTS, "Simple project controls", simpleProjectControls);
  takeShot(ctx, "mode-default");
}

async function chooseManual(ctx) {
  await waitPress(ctx, ADVANCED, "Open execution preferences", (els) => findElement(els, MANUAL));
  await waitPress(
    ctx,
    MANUAL,
    "Save Manual",
    (els) => findElement(els, MANUAL) && findElement(els, { text: /^Execution mode saved\.$/ })
  );
  takeShot(ctx, "mode-manual");
  await waitPress(
    ctx,
    button(/^Back$/),
    "Return to the manual composer",
    (els) => manualProject(els) && findElement(els, { role: "AXHeading", text: /^No threads yet$/ })
  );
  takeShot(ctx, "mode-main");
}

export async function reviewProjectLimits(ctx) {
  await openProjectControls(ctx);
  await waitPress(ctx, ADVANCED, "Inspect the inherited limits", inheritedProjectLimits);
  takeShot(ctx, "limits-inherited");
  await waitPress(ctx, ADVANCED, "Hide numeric controls", simpleProjectControls);
  await chooseManual(ctx);
}

const locate = { role: "AXCheckBox", text: /^Select Locate the greeting$/ };
const fix = { role: "AXCheckBox", text: /^Select Fix the greeting$/ };
const start = button(/^Start selected \(2\)$/);
const submit = button(/^Send message$/);
const back = button(/^All threads$/);

function batchReady(els, count) {
  const text = count + " selected · Start up to 2 now · Available slots (6)";
  return Boolean(
    findElement(els, locate) &&
    findElement(els, fix) &&
    findElement(els, { role: "AXStaticText", text }) &&
    !findElement(els, button(/^Stop generating$/)) &&
    Boolean(findElement(els, start)) === (count === 2)
  );
}

function resultPanel(els, name, status, reply) {
  const at = findElement(els, back);
  if (!at || findElement(els, button(/^Confirm merge$/))) return false;
  const panel = els.slice(els.indexOf(at) + 1);
  return Boolean(
    findElement(panel, { role: "AXHeading", text: name }) &&
    findElement(panel, { role: "AXStaticText", text: status }) &&
    findElement(panel, { role: "AXStaticText", text: reply }) &&
    Boolean(findElement(panel, button(/^Bring to main chat$/))) === (status === "Completed")
  );
}

export function emptyEdit(els) {
  return resultPanel(els, "Fix the greeting", "No changes delivered", "The greeting is fixed.");
}

function checkout(home) {
  const git = (...args) =>
    execFileSync("/usr/bin/git", args, {
      cwd: join(home, "sample-repo"),
      env: { HOME: home, GIT_CONFIG_NOSYSTEM: "1", PATH: process.env.PATH },
      encoding: "utf8",
      timeout: 5000,
    });
  return [git("rev-parse", "HEAD"), git("status", "--porcelain"), git("diff", "HEAD")];
}

export async function runProjectDeliveryJourney(ctx) {
  const original = checkout(ctx.home);
  await openProjectControls(ctx);
  await chooseManual(ctx);
  await typeDraft(ctx, DELIVERY_REQUEST);
  await waitPress(ctx, submit, "Two proposed assignments", (els) => batchReady(els, 0));
  takeShot(ctx, "31-mixed-proposals");
  await waitPress(ctx, locate, "Select research", (els) => batchReady(els, 1));
  await waitPress(ctx, fix, "Select editing", (els) => batchReady(els, 2));
  takeShot(ctx, "32-mixed-selected");
  await waitPress(
    ctx,
    start,
    "Start both reviewed assignments",
    (els) => !findElement(els, start) && !findElement(els, locate) && !findElement(els, fix)
  );
  await waitPress(ctx, button(/^Review Locate the greeting$/), "Research returned", (els) =>
    resultPanel(els, "Locate the greeting", "Completed", "Located the greeting in src/hello.ts.")
  );
  takeShot(ctx, "33-research-reply");
  await waitPress(ctx, back, "All thread results", (els) => !findElement(els, back));
  await waitPress(ctx, button(/^Review Fix the greeting$/), "Empty edit withheld", emptyEdit);
  await waitForView(
    ctx,
    "Final report keeps the edit blocked",
    (els) =>
      emptyEdit(els) &&
      !findElement(els, button(/^Stop generating$/)) &&
      findElement(els, { role: "AXStaticText", text: DELIVERY_REVIEW })
  );
  takeShot(ctx, "34-empty-edit");
  assert.deepEqual(checkout(ctx.home), original);
  return {
    status: "PASS",
    approved: 2,
    completed: 1,
    noChanges: 1,
    reported: true,
    checkoutPreserved: true,
  };
}
