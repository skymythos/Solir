import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  findAllElements,
  findControlAfterText,
  findElement,
  normalizeElements,
  pollSnapshot,
  requireElement,
} from "./cua-ax-helpers.mjs";

export const READ_OPTS = { max_elements: 900, tree_format: "elements" };

export function takeShot(ctx, name) {
  const outPath = join(ctx.evidenceDir, name + ".png");
  const view = ctx.win.snapshot(outPath, READ_OPTS);
  if (existsSync(outPath)) ctx.shots.push(outPath);
  return { view, elements: normalizeElements(view) };
}

export async function waitPress(ctx, matcher, label) {
  const snap = await pollSnapshot(ctx.win, (_, els) => findElement(els, matcher), {
    attempts: 25,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Missing control: " + label,
  });
  ctx.win.press(snap.result.row);
  await delay(300, undefined, { signal: ctx.signal });
  return takeShot(ctx, "step-" + label.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"));
}

export async function ensureClaudeRuntime(ctx) {
  const triggerSnap = await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { text: "Choose assistant engine" }),
    {
      attempts: 20,
      intervalMs: 250,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Choose assistant engine selector",
    }
  );
  const current = (triggerSnap.result.label + " " + triggerSnap.result.value).toLowerCase();
  const idx = triggerSnap.elements.findIndex((el) => el.row === triggerSnap.result.row);
  let nextText = "";
  if (idx >= 0 && idx + 1 < triggerSnap.elements.length) {
    const nextEl = triggerSnap.elements[idx + 1];
    nextText = (nextEl.label + " " + nextEl.value).toLowerCase();
  }
  if (current.includes("claude") || nextText.includes("claude")) return;
  ctx.win.press(triggerSnap.result.row);
  await delay(250, undefined, { signal: ctx.signal });
  await waitPress(ctx, { text: /Claude Code/i }, "Select Claude Code");
}

function isSidebarReady(_, els) {
  return (
    findElement(els, { text: "New Chat" }) &&
    findElement(els, { text: "Automation" }) &&
    findElement(els, { text: "Agents" }) &&
    findElement(els, { text: "Plugins" }) &&
    findElement(els, { text: "Settings" })
  );
}

export async function runDestinationsJourney(ctx) {
  await pollSnapshot(ctx.win, isSidebarReady, {
    attempts: 40,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Sidebar did not hydrate",
  });
  takeShot(ctx, "01-chat-initial");
  for (const label of ["Automation", "Agents", "Plugins"]) {
    await waitPress(ctx, { text: label }, label);
  }
  const settings = await waitPress(ctx, { text: "Settings" }, "Settings");
  requireElement(settings.elements, { text: "Appearance" }, "Settings Appearance section");
  takeShot(ctx, "02-settings");
  await waitPress(ctx, { text: "Back" }, "Back");
  return { status: "PASS", destinations: ["Automation", "Agents", "Plugins", "Settings", "Back"] };
}

export async function runProjectOnboardingJourney(ctx, repoDir) {
  await waitPress(ctx, { text: "Add local project" }, "Add local project");
  await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { role: "AXTextField", text: "Folder Path" }),
    { attempts: 15, intervalMs: 200, signal: ctx.signal, read: READ_OPTS, label: "Folder Path" }
  );
  takeShot(ctx, "03-new-project-dialog");
  await verifyCoordinatorExcludes(
    ctx,
    CATALOG_CLI_NAMES.filter((name) => name !== "Claude Code"),
    "03b-new-project-claude-only"
  );
  const folderField = await pollSnapshot(
    ctx.win,
    (_, els) => findElement(els, { role: "AXTextField", text: "Folder Path" }),
    { attempts: 15, intervalMs: 200, signal: ctx.signal, read: READ_OPTS, label: "Folder Path" }
  );
  ctx.win.typeText(folderField.result.row, repoDir);
  await waitPress(ctx, { role: "AXButton", text: "Review access" }, "Review access");
  await waitPress(ctx, { role: "AXButton", text: "Open project" }, "Open project");
  await pollSnapshot(ctx.win, (_, els) => findElement(els, { text: "sample-repo" }), {
    attempts: 25,
    intervalMs: 250,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "sample-repo in sidebar",
  });
  takeShot(ctx, "04-project-opened");
  return { status: "PASS", repoDir };
}

async function openWorkbenchTool(ctx, label, shotName) {
  await waitPress(ctx, { role: "AXButton", text: new RegExp("^" + label + "$", "i") }, label);
  await delay(250, undefined, { signal: ctx.signal });
  return takeShot(ctx, shotName);
}

export async function runWorkbenchJourney(ctx) {
  const toggleRole = ["AXButton", "AXCheckBox"];
  await waitPress(ctx, { role: toggleRole, text: /Show tabs|Toggle Workbench/i }, "Open Workbench");
  takeShot(ctx, "05-workbench-launcher");
  await openWorkbenchTool(ctx, "Files", "06-workbench-files");
  const tools = ["Files"];
  const sequence = [
    ["Changes", "07-workbench-changes", false],
    ["Terminal", "08-workbench-terminal", false],
    ["Browser", "09-workbench-browser", true],
  ];
  for (const [label, shot, inMenu] of sequence) {
    await waitPress(ctx, { role: "AXButton", text: "New workbench tab" }, "New workbench tab");
    if (inMenu) {
      await waitPress(ctx, { text: /More tools and shortcut options/i }, "More tools");
    }
    await openWorkbenchTool(ctx, label, shot);
    tools.push(label);
  }
  await waitPress(ctx, { role: toggleRole, text: /Enter full view|New tab in full view/i }, "Full");
  takeShot(ctx, "10-workbench-full");
  await waitPress(ctx, { role: toggleRole, text: /Restore split view/i }, "Restore split");
  await waitPress(ctx, { role: toggleRole, text: /Hide tabs|Close Workbench/i }, "Close Workbench");
  return { status: "PASS", tools };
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

export function collectMissingCliNames(els) {
  const missing = [];
  for (const name of CATALOG_CLI_NAMES) {
    const idx = els.findIndex((el) => isExactName(el, name));
    if (idx < 0) continue;
    const rowEls = els.slice(idx, findRowEndIndex(els, idx, name));
    if (rowEls.some((el) => isExactName(el, "Installed"))) continue;
    missing.push(name);
    if (name === "Pi Coding Agent") missing.push("Pi Runtime");
  }
  return missing;
}

function isCoordinatorOpen(els) {
  const matches = findAllElements(els, { text: /^Claude Code$/i });
  if (matches.length >= 2) return matches;
  if (!findElement(els, { role: "AXTextField", text: "Folder Path" }) && matches.length === 1) {
    return matches;
  }
  return null;
}

async function verifyCoordinatorExcludes(ctx, missingNames, shotName) {
  const triggerSnap = await pollSnapshot(
    ctx.win,
    (_, els) =>
      findElement(els, { text: "Default Assistant" }) ??
      findControlAfterText(els, "Coordinator", ["AXPopUpButton", "AXComboBox", "AXButton"]),
    {
      attempts: 15,
      intervalMs: 200,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "New project Coordinator selector",
    }
  );
  ctx.win.press(triggerSnap.result.row);
  await delay(250, undefined, { signal: ctx.signal });
  takeShot(ctx, shotName);
  const openSnap = await pollSnapshot(ctx.win, (_, els) => isCoordinatorOpen(els), {
    attempts: 15,
    intervalMs: 200,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Coordinator dropdown options",
  });
  for (const missing of missingNames) {
    if (findElement(openSnap.elements, { text: missing })) {
      throw new Error("Uninstalled CLI appeared in Coordinator dropdown: " + missing);
    }
  }
  ctx.win.press(openSnap.result[openSnap.result.length - 1].row);
  await pollSnapshot(
    ctx.win,
    (_, els) => Boolean(findElement(els, { role: "AXTextField", text: "Folder Path" })),
    {
      attempts: 15,
      intervalMs: 200,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Coordinator dropdown closed",
    }
  );
}

export async function verifyNewProjectLocalClisOnly(ctx, missingNames) {
  await waitPress(ctx, { text: "Add local project" }, "Add local project post-discovery");
  await verifyCoordinatorExcludes(ctx, missingNames, "17b-new-project-local-clis-only");
  await waitPress(ctx, { role: "AXButton", text: "Cancel" }, "Close New Project dialog");
}

export async function runChatControlsJourney(ctx) {
  await waitPress(ctx, { text: "Summary" }, "Summary open");
  takeShot(ctx, "11-summary-open");
  await waitPress(ctx, { text: "Summary" }, "Summary close");
  await waitPress(ctx, { text: "New Chat" }, "New Chat");
  takeShot(ctx, "12-new-chat");
  await waitPress(ctx, { role: "AXButton", text: /New thread/i }, "New project thread");
  takeShot(ctx, "13-project-thread");
  ctx.gaps.push(
    "Sidebar Search auto-focus spawns macOS 80x22 IME indicator at primary display x=0; covered headlessly by Vitest."
  );
  return {
    status: "PASS",
    controls: ["Summary", "New Chat", "New project thread"],
  };
}
