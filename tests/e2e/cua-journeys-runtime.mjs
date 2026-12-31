import {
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
const OVERVIEW = { role: ["AXButton", "AXCheckBox"], text: /^Tasks Overview$/i };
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
  const project = await waitForView(ctx, "Project coordinator row", (els) => {
    if (coordinatorActive(els)) return true;
    const overview = findElement(els, OVERVIEW);
    if (!overview) return null;
    const previous = els[els.indexOf(overview) - 1];
    if (!previous) return null;
    return findElement([previous], { role: "AXButton", text: /^sample-repo$/i });
  });
  if (project.result !== true) {
    ctx.win.press(project.result.row);
    await waitForView(ctx, "Project coordinator selected", coordinatorActive);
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
  const overview = findElement(els, { role: "AXHeading", text: /^Tasks Overview$/i });
  if (!overview) return null;
  const panel = els.slice(els.indexOf(overview) + 1);
  const card = findElement(panel, {
    role: ["AXHeading", "AXButton", "AXStaticText"],
    text: WORKER_TITLE,
  });
  if (!card) return null;
  const following = panel.slice(panel.indexOf(card) + 1);
  const action = findElement(following, { role: "AXButton", enabled: false });
  if (!action) return null;
  return findElement([action], { role: "AXButton", text: /^Open$/i });
}

async function inspectWorker(ctx) {
  await waitPress(ctx, OVERVIEW, "Tasks Overview", workerOpenButton);
  takeShot(ctx, "22-super-agent-tasks-overview");
  const worker = await waitForView(ctx, "Open delegated task", workerOpenButton);
  ctx.win.press(worker.result.row);
  await waitForView(
    ctx,
    "Delegated worker reply",
    (els) =>
      findElement(els, { role: "AXHeading", text: WORKER_TITLE }) &&
      findElement(els, { role: "AXStaticText", text: "SOLIR_WORKER_DONE" })
  );
  takeShot(ctx, "22b-super-agent-worker");
}

export async function runSuperAgentJourney(ctx) {
  await selectCoordinator(ctx);
  await checkPermissionMenu(ctx);
  await ensureClaudeRuntime(ctx);
  await sendAndRead(
    ctx,
    "SUPER_AGENT_DISPATCH: audit sample-repo modules",
    "SOLIR_COORDINATOR_DISPATCHED"
  );
  takeShot(ctx, "21-super-agent-coordinator");
  await inspectWorker(ctx);
  return { status: "PASS", dispatchedTitle: WORKER_TITLE, workerReply: "SOLIR_WORKER_DONE" };
}
