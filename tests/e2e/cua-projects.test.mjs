import assert from "node:assert/strict";
import test from "node:test";
import { draftAccessOptions } from "./cua-access.mjs";
import { inheritedProjectLimits, simpleProjectControls } from "./cua-coordination.mjs";

function element(label, role = "AXStaticText", enabled = true) {
  return { role, label, enabled, value: "" };
}

function toggle(label) {
  return element(label, "AXCheckBox");
}

function button(label) {
  return element(label, "AXButton");
}

test("Projects opens with instructions and keeps execution options behind one disclosure", () => {
  const title = element("Project settings", "AXHeading");
  const controls = [
    title,
    element("Project instructions", "AXHeading"),
    button("Advanced settings"),
  ];
  assert.equal(simpleProjectControls(controls), true);
  for (const index of controls.keys())
    assert.equal(simpleProjectControls(controls.toSpliced(index, 1)), false);
  const save = element("Save limits", "AXButton", false);
  const field = element("Concurrent threads", "AXTextField");
  for (const extra of [
    toggle("Global defaults"),
    toggle("Automatic"),
    toggle("Manual"),
    save,
    field,
  ])
    assert.equal(simpleProjectControls([...controls, extra]), false);
});

test("Projects exposes all five inherited limits, available capacity and no dirty save", () => {
  const controls = [
    element("Save limits", "AXButton", false),
    element("Available slots (6) · Tasks you can start now (2)"),
    element("Suggestions per request", "AXTextField"),
    element("Global defaults · 4"),
    element("Tasks per confirmation", "AXTextField"),
    element("Global defaults · 2"),
    element("Concurrent threads", "AXTextField"),
    element("Global defaults · 6"),
    element("Consecutive coordination rounds", "AXTextField"),
    element("Global defaults · 5"),
    element("Automatic edits per verification", "AXTextField"),
    element("Global defaults · 2"),
  ];
  assert.equal(inheritedProjectLimits(controls), true);
  for (const index of controls.keys())
    assert.equal(inheritedProjectLimits(controls.toSpliced(index, 1)), false);
  assert.equal(inheritedProjectLimits(controls.with(0, button("Save limits"))), false);
  assert.equal(inheritedProjectLimits(controls.with(4, controls[10])), false);
  assert.equal(inheritedProjectLimits(controls.with(7, element("Global defaults · 8"))), false);
});

test("an unbound thread cannot use a prompt shortcut or a runtime grant as a draft mode", () => {
  const other = [
    button("Plan a change"),
    toggle("Chat only No access to project files"),
    toggle("Can edit Edit in a separate worktree"),
  ];
  assert.equal(draftAccessOptions(other), false);
  const choices = [...other, toggle("Plan Read files without changing them")];
  assert.equal(draftAccessOptions(choices), true);
  for (const grant of ["Ask", "Auto", "Full Access"]) {
    assert.equal(draftAccessOptions([...choices, toggle(grant)]), false);
  }
});
