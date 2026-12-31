import { findElement, takeShot, waitForView, waitPress } from "./cua-ax-helpers.mjs";

const TOGGLE = ["AXButton", "AXCheckBox"];
const OPEN_WORKBENCH = { role: TOGGLE, text: /^(?:Show tabs|Toggle Workbench)$/i };
const NEW_TAB = { role: "AXButton", text: /^New workbench tab$/i };
const TAB_ROLES = ["AXRadioButton", "AXTab"];
const EXPECTED_PANEL = {
  Files: { role: "AXButton", text: /^README[.]md$/ },
  Changes: { role: "AXStaticText", text: /^\+export const greeting = "hello solir";$/ },
  Terminal: {
    role: "AXStaticText",
    text: /^Start a new thread, select Can edit and send a message to create a worktree for the terminal\.$/,
  },
};

function selectedTab(els, label) {
  return (
    findElement(els, { role: TAB_ROLES, text: new RegExp("^" + label + "$", "i") })?.selected ===
    true
  );
}

function launcher(els) {
  return (
    selectedTab(els, "New tab") &&
    findElement(els, { role: "AXTextField", text: "Search files or enter a URL" })
  );
}

export function toolVisible(els, label) {
  if (!selectedTab(els, label) || launcher(els)) return false;
  return Boolean(findElement(els, EXPECTED_PANEL[label]));
}

export function pinnedTool(els, label) {
  const address = launcher(els);
  if (!address || !Object.hasOwn(EXPECTED_PANEL, label)) return null;
  return findElement(els.slice(els.indexOf(address) + 1), {
    role: "AXButton",
    text: new RegExp("^" + label + "$", "i"),
  });
}

async function openPinnedTool(ctx, label, shotName) {
  const button = await waitForView(ctx, "Missing pinned tool: " + label, (els) =>
    pinnedTool(els, label)
  );
  ctx.win.press(button.result.row);
  await waitForView(ctx, "Missing panel: " + label, (els) => toolVisible(els, label));
  takeShot(ctx, shotName);
}

export async function runWorkbenchJourney(ctx) {
  await waitPress(ctx, OPEN_WORKBENCH, "Open Workbench", launcher);
  takeShot(ctx, "05-workbench-launcher");
  const tools = [];
  const sequence = [
    ["Files", "06-workbench-files"],
    ["Changes", "07-workbench-changes"],
    ["Terminal", "08-workbench-terminal"],
  ];
  for (const [label, shot] of sequence) {
    if (tools.length) await waitPress(ctx, NEW_TAB, "New workbench tab", launcher);
    await openPinnedTool(ctx, label, shot);
    tools.push(label);
  }
  const full = { role: TOGGLE, text: /^Enter full view$/i };
  const restore = { role: TOGGLE, text: /^Restore split view$/i };
  await waitPress(
    ctx,
    full,
    "Full",
    (els) => findElement(els, restore) && toolVisible(els, "Terminal")
  );
  takeShot(ctx, "10-workbench-full");
  await waitPress(
    ctx,
    restore,
    "Restore split",
    (els) => findElement(els, full) && toolVisible(els, "Terminal")
  );
  takeShot(ctx, "10b-workbench-split");
  await waitPress(
    ctx,
    { role: TOGGLE, text: /^(?:Hide tabs|Close Workbench)$/i },
    "Close Workbench",
    (els) =>
      !findElement(els, NEW_TAB) &&
      findElement(els, OPEN_WORKBENCH) &&
      findElement(els, {
        role: "AXButton",
        text: /^Conversation permissions · /,
      })
  );
  takeShot(ctx, "10c-workbench-closed");
  return {
    status: "PASS",
    tools,
    terminal: "read-only-worktree-required",
    browserJourney: "embeddedBrowser",
  };
}
