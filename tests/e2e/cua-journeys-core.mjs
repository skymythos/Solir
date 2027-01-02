import { checkWorkspaces } from "./cua-workspaces.mjs";
import { selectedAccess } from "./cua-access.mjs";
import { realpathSync } from "node:fs";
import { findElement, MissingView, takeShot, waitForView, waitPress } from "./cua-ax-helpers.mjs";

export { runWorkbenchJourney } from "./cua-journeys-workbench.mjs";

function assistantEngine(els) {
  return findElement(els, { role: "AXComboBox", text: "Choose assistant engine" });
}

function claudeSelected(els) {
  const trigger = assistantEngine(els);
  if (!trigger) return false;
  const caption = els[els.indexOf(trigger) + 1];
  return (
    isExactName(trigger, "Claude Code") ||
    (caption?.role === "AXStaticText" && isExactName(caption, "Claude Code"))
  );
}

export async function ensureClaudeRuntime(ctx) {
  const trigger = await waitForView(ctx, "Choose assistant engine selector", assistantEngine);
  if (claudeSelected(trigger.elements)) return;
  ctx.win.press(trigger.result.row);
  await waitPress(ctx, { text: /Claude Code/i }, "Select Claude Code", claudeSelected);
}

const SIDEBAR = ["New Chat", "Automations", "Agents", "Plugins", "Settings"];

export function isSidebarReady(els) {
  return SIDEBAR.every((name) =>
    findElement(els, { role: "AXButton", text: new RegExp("^" + name + "$", "i") })
  );
}

export async function runDestinationsJourney(ctx) {
  await waitForView(ctx, "Sidebar did not hydrate", isSidebarReady);
  takeShot(ctx, "01-chat-initial");
  const routes = [
    ["Automations", "AXButton", "New Automation"],
    ["Agents", "AXButton", "New Agent"],
    ["Plugins", ["AXRadioButton", "AXTab"], "Skills & Tools"],
    ["Settings", "AXButton", "Appearance"],
  ];
  for (const [label, role, result] of routes) {
    await waitPress(ctx, { role: "AXButton", text: label }, label, (els) =>
      findElement(els, { role, text: result })
    );
    takeShot(ctx, "step-" + label.toLowerCase());
  }
  await waitPress(ctx, { role: "AXButton", text: /^Back$/i }, "Back", isSidebarReady);
  return { status: "PASS", destinations: [...routes.map(([name]) => name), "Back"] };
}

function folderField(els) {
  return findElement(els, { role: "AXTextField", text: "Folder Path" });
}

export function projectOpenedFor(name) {
  return (els) =>
    Boolean(
      selectedAccess(els, "Auto") &&
      findElement(els, { role: "AXHeading", text: new RegExp("^" + name + "$") }) &&
      findElement(els, { role: "AXButton", text: new RegExp("^" + name + "$") }) &&
      findElement(els, { role: "AXHeading", text: /^Working in the original folder$/ }) &&
      findElement(els, { role: "AXStaticText", text: /^Original folder$/ }) &&
      !folderField(els)
    );
}

export function projectOpened(els) {
  return projectOpenedFor("sample-repo")(els);
}

export async function runProjectOnboardingJourney(ctx, repoDir, projectName = "sample-repo") {
  await waitPress(ctx, { text: "Add local project" }, "Add local project", folderField);
  takeShot(ctx, "03-new-project-dialog");
  await verifyCoordinatorExcludes(
    ctx,
    CATALOG_CLI_NAMES.filter((name) => name !== "Claude Code"),
    "03b-new-project-claude-only"
  );
  const folder = await waitForView(ctx, "Folder Path", folderField);
  ctx.win.typeText(folder.result.row, repoDir);
  const resolved = realpathSync(repoDir);
  await waitPress(ctx, { role: "AXButton", text: "Review access" }, "Review access", (els) =>
    els.some(
      (el) => el.role === "AXStaticText" && (isExactName(el, resolved) || isExactName(el, repoDir))
    )
  );
  takeShot(ctx, "03c-project-access-review");
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Open project$/ },
    "Open project",
    projectOpenedFor(projectName)
  );
  takeShot(ctx, "04-project-opened");
  return { status: "PASS", repoDir };
}

const CATALOG_CLI_NAMES = [
  "Claude Code",
  "OpenAI Codex",
  "Antigravity",
  "Gemini CLI",
  "Pi Coding Agent",
  "Pi Runtime",
  "DeepSeek Harness",
  "Qwen Code",
  "OpenCode",
  "Grok Build",
];

function isExactName(el, target) {
  return el.label.trim() === target || el.value.trim() === target;
}

function findRowEndIndex(els, startIdx, currentName) {
  const limit = Math.min(els.length, startIdx + 30);
  for (let i = startIdx + 1; i < limit; i += 1) {
    if (CATALOG_CLI_NAMES.some((other) => other !== currentName && isExactName(els[i], other))) {
      return i;
    }
  }
  return limit;
}

function cliRow(els, name) {
  const idx = els.findIndex((el) => isExactName(el, name));
  if (idx < 0) return [];
  return els.slice(idx, findRowEndIndex(els, idx, name));
}

export function claudeDetected(els) {
  return Boolean(
    findElement(els, { role: "AXButton", text: "Re-scan Local CLIs" }) &&
    cliRow(els, "Claude Code").some((el) => isExactName(el, "Installed"))
  );
}

export function collectMissingCliNames(els) {
  const missing = [];
  for (const name of CATALOG_CLI_NAMES) {
    const rowEls = cliRow(els, name);
    if (rowEls.length === 0 || rowEls.some((el) => isExactName(el, "Installed"))) continue;
    missing.push(name);
    if (name === "Pi Coding Agent") missing.push("Pi Runtime");
  }
  return missing;
}

function isCoordinatorOpen(els) {
  if (!findElement(els, { role: "AXList" }) || folderField(els)) return null;
  return findElement(els, { text: /^Claude Code$/i });
}

async function verifyCoordinatorExcludes(ctx, missingNames, shotName) {
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Advanced settings$/ },
    "Show project options",
    (els) => findElement(els, { role: "AXComboBox", text: "Default Assistant" })
  );
  const triggerSnap = await waitForView(ctx, "New project Coordinator selector", (els) =>
    findElement(els, { role: "AXComboBox", text: "Default Assistant" })
  );
  ctx.win.press(triggerSnap.result.row);
  await waitForView(ctx, "Coordinator dropdown", isCoordinatorOpen);
  const openSnap = takeShot(ctx, shotName);
  const claude = isCoordinatorOpen(openSnap.elements);
  if (!claude)
    throw new MissingView("Coordinator options changed before selection", openSnap.elements);
  for (const missing of missingNames) {
    if (findElement(openSnap.elements, { text: missing })) {
      throw new MissingView(
        "Uninstalled CLI appeared in Coordinator dropdown: " + missing,
        openSnap.elements
      );
    }
  }
  ctx.win.press(claude.row);
  await waitForView(
    ctx,
    "Coordinator dropdown closed",
    (els) => folderField(els) && findElement(els, { role: "AXButton", text: /^Cancel$/i })
  );
}

export async function verifyNewProjectLocalClisOnly(ctx, missingNames) {
  await waitPress(ctx, { text: "Add local project" }, "Add local project post-discovery");
  await verifyCoordinatorExcludes(ctx, missingNames, "17b-new-project-local-clis-only");
  await waitPress(
    ctx,
    { role: "AXButton", text: "Cancel" },
    "Close New Project dialog",
    (els) => !folderField(els) && isSidebarReady(els)
  );
}

function tab(text) {
  return { role: "AXCheckBox", text };
}

export async function runChatControlsJourney(ctx) {
  const summary = { text: /^Background processes$/i };
  const toggle = { role: "AXCheckBox", text: /^Overview$/ };
  await waitPress(ctx, tab(/^Context$/), "Project files", (els) =>
    findElement(els, { role: "AXButton", text: /^Browse project files$/ })
  );
  await waitForView(
    ctx,
    "Both project input pickers are available",
    (els) =>
      findElement(els, { role: "AXButton", text: /^Add files$/ }) &&
      findElement(els, { role: "AXButton", text: /^Add folder$/ })
  );
  takeShot(ctx, "11-project-files");
  await waitPress(
    ctx,
    { role: "AXButton", text: /^README\.md$/ },
    "Preview project context in place",
    (els) => findElement(els, { role: "AXStaticText", text: /Sample Repo/ })
  );
  takeShot(ctx, "11-project-preview");
  await waitPress(ctx, tab(/^Project$/), "Project summary", (els) => findElement(els, summary));
  takeShot(ctx, "11a-project-summary");
  await waitPress(ctx, tab(/^Threads$/), "Project threads", projectOpened);
  await waitPress(
    ctx,
    toggle,
    "Overview close",
    (els) =>
      !findElement(els, tab(/^Threads$/)) &&
      !findElement(els, { role: "AXSlider", text: /^Resize summary$/ }) &&
      isSidebarReady(els) &&
      selectedAccess(els, "Auto")
  );
  takeShot(ctx, "11b-summary-closed");
  await waitPress(ctx, toggle, "Overview reopen", projectOpened);
  takeShot(ctx, "11c-summary-reopened");
  await waitPress(
    ctx,
    { role: "AXButton", text: /^New Chat$/ },
    "New Chat",
    (els) =>
      findElement(els, { role: "AXPopUpButton", text: /^No Project$/ }) &&
      findElement(els, { role: "AXTextArea", text: /Ask anything|Ask Solir/i })
  );
  takeShot(ctx, "12-new-chat");
  await checkWorkspaces(ctx);
  ctx.gaps.push(
    "Sidebar Search is covered headlessly because the macOS input indicator can leave the leased display."
  );
  return {
    status: "PASS",
    controls: [
      "Context",
      "Project",
      "Threads",
      "Overview",
      "New Chat",
      "Original folder",
      "Isolated workspace",
    ],
  };
}
