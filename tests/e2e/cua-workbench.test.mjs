import assert from "node:assert/strict";
import test from "node:test";
import { isSidebarReady } from "./cua-journeys-core.mjs";
import { pinnedTool, toolVisible } from "./cua-journeys-workbench.mjs";

function activeTab(label) {
  return { role: "AXRadioButton", label, enabled: true, value: "", selected: true };
}

function item(role, label) {
  return { role, label, enabled: true, value: "" };
}

test("sidebar readiness requires actionable routes in the same snapshot", () => {
  const sidebar = ["New Chat", "Automations", "Agents", "Plugins", "Settings"].map((label) =>
    item("AXButton", label)
  );
  assert.equal(isSidebarReady(sidebar), true);
  sidebar[2] = item("AXHeading", "Agents");
  assert.equal(isSidebarReady(sidebar), false);
  sidebar[2] = { ...item("AXButton", "Agents"), enabled: false };
  assert.equal(isSidebarReady(sidebar), false);
});

test("the read-only Terminal tab proves a worktree prerequisite without launching a shell", () => {
  const terminal = activeTab("Terminal");
  const requirement = item(
    "AXStaticText",
    "Start a new thread, select Can edit and send a message to create a worktree for the terminal."
  );
  assert.equal(toolVisible([terminal, requirement], "Terminal"), true);
  assert.equal(toolVisible([terminal], "Terminal"), false);
  assert.equal(toolVisible([requirement], "Terminal"), false);
  assert.equal(toolVisible([{ ...terminal, selected: false }, requirement], "Terminal"), false);
  assert.equal(
    toolVisible([terminal, item("AXStaticText", "Terminal unavailable")], "Terminal"),
    false
  );
});

test("the workbench excludes the launcher, old tabs and unrelated panel data", () => {
  const launcher = [activeTab("New tab"), item("AXTextField", "Search files or enter a URL")];
  const files = activeTab("Files");
  const readme = item("AXButton", "README.md");
  assert.equal(toolVisible([...launcher, files, readme], "Files"), false);
  assert.equal(toolVisible([files, readme], "Files"), true);
  const changes = activeTab("Changes");
  assert.equal(toolVisible([files, changes, readme], "Changes"), false);
  const added = item("AXStaticText", '+export const greeting = "hello solir";');
  assert.equal(toolVisible([files, changes, added], "Changes"), true);
});

test("a missing pinned tool cannot select the overflow popup or unrelated controls", () => {
  const address = item("AXTextField", "Search files or enter a URL");
  const terminal = item("AXButton", "Terminal");
  const launcher = [
    terminal,
    activeTab("New tab"),
    address,
    item("AXPopUpButton", "More tools and shortcut options"),
  ];
  assert.equal(pinnedTool(launcher, "Terminal"), null);
  assert.equal(pinnedTool([...launcher, { ...terminal, enabled: false }], "Terminal"), null);
  assert.equal(pinnedTool([...launcher, terminal], "Terminal"), terminal);
  assert.equal(pinnedTool([address, terminal], "Terminal"), null);
});
