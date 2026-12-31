import {
  findAllElements,
  findElement,
  pollSnapshot,
  READ_OPTS,
  takeShot,
  waitForView,
  waitPress,
} from "./cua-ax-helpers.mjs";
import { ensureClaudeRuntime } from "./cua-journeys-core.mjs";
import { PROJECT_ACCESS } from "./cua-access.mjs";
import { SKILL_NAME, WORKER_TITLE } from "./cua-fixtures.mjs";

export { runEmbeddedBrowserJourney } from "./cua-journeys-browser.mjs";

const COMPOSER = { role: ["AXTextArea", "AXTextField"], text: /Ask anything|Ask Solir/i };
const THREADS = { role: "AXCheckBox", text: /^Threads$/ };
const REVIEW_WORKER = { role: "AXButton", text: new RegExp("^Review " + WORKER_TITLE + "$") };
const BACK = { role: "AXButton", text: /^All threads$/ };
const permissionChoice = (text) => ({ role: ["AXCheckBox", "AXButton"], text });
const fullAccess = permissionChoice(/^Full Access(?:\s|$)/);
const confirmAccess = permissionChoice(/^Confirm full access$/);
const autoAccess = permissionChoice(/^Auto(?:\s|$)/);
export function selectedPermission(els, mode) {
  if (permissionChoices(els) || findElement(els, confirmAccess)) return null;
  return findElement(els, {
    ...PROJECT_ACCESS,
    text: new RegExp("^Conversation permissions · " + mode + "$"),
  });
}

const policySelected = (mode) => (els) => selectedPermission(els, mode);

export async function typeDraft(ctx, text) {
  const input = await waitForView(ctx, "Composer input", (els) => findElement(els, COMPOSER));
  ctx.win.typeText(input.result.row, text);
}

async function sendAndRead(ctx, prompt, reply) {
  await typeDraft(ctx, prompt);
  await waitPress(ctx, { role: "AXButton", text: /^Send message$/i }, "Send prompt");
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { role: "AXStaticText", text: reply }), {
    attempts: 50,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Missing assistant reply: " + reply,
  });
}

export async function runSkillsAndChatJourney(ctx) {
  await waitPress(ctx, { role: "AXButton", text: /^Plugins$/i }, "Plugins skills");
  await waitPress(
    ctx,
    { role: ["AXRadioButton", "AXTab", "AXButton"], text: /^Skills & Tools$/i },
    "Skills & Tools",
    (els) => findElement(els, { text: SKILL_NAME })
  );
  takeShot(ctx, "18-plugins-skills-tools");

  await waitPress(ctx, { role: "AXButton", text: /^New Chat$/i }, "New Chat for skill", (els) =>
    findElement(els, COMPOSER)
  );
  await ensureClaudeRuntime(ctx);
  await typeDraft(ctx, "/" + SKILL_NAME);
  await waitPress(ctx, { role: "AXButton", text: SKILL_NAME }, "Mount slash skill", (els) =>
    findElement(els, { role: "AXButton", text: "Remove " + SKILL_NAME })
  );
  takeShot(ctx, "19-skill-mounted");

  const expectedReply = "SOLIR_CHAT_OK skill=" + SKILL_NAME + " mounted_body=verified";
  await sendAndRead(ctx, "CHAT_SKILL_CHECK: verify skill prompt", expectedReply);
  takeShot(ctx, "20-chat-streamed-reply");
  return { status: "PASS", skillName: SKILL_NAME, expectedReply };
}

function coordinatorActive(els) {
  return (
    findElement(els, { role: "AXHeading", text: /^sample-repo$/i }) &&
    findElement(els, { role: "AXStaticText", text: /^Original folder$/i }) &&
    findElement(els, PROJECT_ACCESS)
  );
}

async function selectCoordinator(ctx) {
  const project = await waitForView(
    ctx,
    "Project coordinator row",
    (els) =>
      (coordinatorActive(els) && findElement(els, THREADS)) ||
      findElement(els, { role: "AXButton", text: /^sample-repo$/i })
  );
  if (project.result.role === "AXButton") {
    ctx.win.press(project.result.row);
    await waitForView(
      ctx,
      "Project coordinator selected",
      (els) => coordinatorActive(els) && findElement(els, THREADS)
    );
  }
}

export function permissionChoices(els) {
  return findElement(els, autoAccess) && findElement(els, fullAccess);
}

export async function confirmFullAccess(ctx) {
  await waitPress(ctx, fullAccess, "Review Full Access", (els) => findElement(els, confirmAccess));
  takeShot(ctx, "permission-confirm");
  await waitPress(ctx, confirmAccess, "Confirm scoped Full Access", policySelected("Full Access"));
  takeShot(ctx, "permission-full");
}

async function checkPermissionMenu(ctx) {
  await waitForView(ctx, "Unified Auto permission", policySelected("Auto"));
  takeShot(ctx, "permission-auto");
  await waitPress(ctx, PROJECT_ACCESS, "Conversation permissions", permissionChoices);
  takeShot(ctx, "20b-mode-menu-open");
  await waitPress(ctx, fullAccess, "Review Full Access", (els) => findElement(els, confirmAccess));
  takeShot(ctx, "permission-confirm-cancel");
  await waitPress(
    ctx,
    permissionChoice(/^Cancel$/),
    "Cancel Full Access",
    (els) =>
      permissionChoices(els) &&
      findElement(els, { ...PROJECT_ACCESS, text: /^Conversation permissions · Auto$/ })
  );
  takeShot(ctx, "permission-cancelled");
  await confirmFullAccess(ctx);
  await waitPress(ctx, PROJECT_ACCESS, "Open active permission", permissionChoices);
  await waitPress(ctx, autoAccess, "Return to Auto", policySelected("Auto"));
  takeShot(ctx, "permission-restored");
}

export function workerOpenButton(els) {
  const tab = findElement(els, THREADS);
  if (!tab || findElement(els, BACK)) return null;
  return findElement(els.slice(els.indexOf(tab) + 1), REVIEW_WORKER);
}

function visibleWorker(els) {
  const back = findElement(els, BACK);
  if (!back || !coordinatorActive(els)) return false;
  const detail = els.slice(els.indexOf(back) + 1);
  return (
    findElement(detail, { role: "AXHeading", text: WORKER_TITLE }) &&
    findElement(detail, { role: "AXStaticText", text: /^Original folder$/ }) &&
    !findElement(detail, { role: "AXStaticText", text: /^Workspace unavailable$/ }) &&
    findElement(detail, {
      role: "AXStaticText",
      text: "Sample Repo exports its greeting from src/hello.ts.",
    })
  );
}

async function inspectWorker(ctx) {
  const worker = await waitForView(ctx, "Overview contains the delegated worker", workerOpenButton);
  ctx.win.press(worker.result.row);
  await waitForView(ctx, "Delegated worker reply beside coordinator", visibleWorker);
  takeShot(ctx, "22b-super-agent-worker");
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Mark as resolved$/ },
    "Resolve current run",
    (els) => findElement(els, { role: "AXButton", text: /^Reopen thread$/ })
  );
  await waitPress(
    ctx,
    BACK,
    "Resolved thread is folded",
    (els) => findElement(els, { role: "AXButton", text: /Resolved/ }) && !workerOpenButton(els)
  );
  takeShot(ctx, "22-super-agent-tasks-overview");
  await waitPress(ctx, REVIEW_WORKER, "Main message opens the same resolved thread", visibleWorker);
  await waitPress(ctx, { role: "AXButton", text: /^Reopen thread$/ }, "Reopen worker", (els) =>
    findElement(els, { role: "AXButton", text: /^Mark as resolved$/ })
  );
  await waitPress(ctx, BACK, "Worker returns to Overview", workerOpenButton);
  takeShot(ctx, "22c-worker-reopened");
}

async function saveProjectMemory(ctx) {
  const field = { role: "AXTextArea", text: /^Project memory$/ };
  const note = "Always check hello.ts";
  const editor = await waitPress(
    ctx,
    { role: "AXButton", text: /^Project settings$/ },
    "Open project settings",
    (els) => findElement(els, field)
  );
  ctx.win.typeText(editor.result.row, note);
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Save memory$/ },
    "Persist project memory",
    (els) =>
      findElement(els, field)?.value === note &&
      findElement(els, { role: "AXButton", text: /^Reload$/ }) &&
      findElement(els, { role: "AXButton", text: /^Save instructions$/, enabled: false })
        ?.enabled === false
  );
  takeShot(ctx, "20c-memory-saved");
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Back$/ },
    "Return to project",
    coordinatorActive
  );
}

async function verifyContinuity(ctx) {
  await sendAndRead(
    ctx,
    "Check the current greeting in that same thread.",
    "I continued the audit in the same thread."
  );
  const anchors = await waitForView(
    ctx,
    "Two main conversation links and one Overview row",
    (els) => {
      const tab = findElement(els, THREADS);
      if (!tab) return null;
      const cards = findAllElements(els.slice(0, els.indexOf(tab)), REVIEW_WORKER);
      const listed = findAllElements(els.slice(els.indexOf(tab) + 1), REVIEW_WORKER);
      if (cards.length === 2 && listed.length === 1) return cards[0];
    }
  );
  ctx.win.press(anchors.result.row);
  await waitForView(
    ctx,
    "The first link opens both rounds",
    (els) =>
      visibleWorker(els) &&
      findElement(els, { role: "AXStaticText", text: "The current greeting is hello solir." })
  );
  takeShot(ctx, "23-worker-history");
}

export async function runSuperAgentJourney(ctx) {
  await selectCoordinator(ctx);
  await checkPermissionMenu(ctx);
  await saveProjectMemory(ctx);
  await ensureClaudeRuntime(ctx);
  await sendAndRead(
    ctx,
    "Audit the sample project and locate the greeting.",
    "I started a thread to review the README and find the greeting."
  );
  takeShot(ctx, "21-super-agent-coordinator");
  await inspectWorker(ctx);
  await verifyContinuity(ctx);
  return {
    status: "PASS",
    dispatchedTitle: WORKER_TITLE,
    workerReply: "Sample Repo exports its greeting from src/hello.ts.",
  };
}
