import { findAllElements, findElement } from "./cua-ax-helpers.mjs";

export const PROJECT_ACCESS = {
  role: "AXButton",
  text: /^Conversation permissions · /,
};

export function selectedAccess(els, mode) {
  const triggers = findAllElements(els, { ...PROJECT_ACCESS, enabled: false });
  if (triggers.length !== 1 || triggers[0].enabled === false) return false;
  return triggers[0].label === "Conversation permissions · " + mode;
}

export function manualProject(els) {
  return (
    selectedAccess(els, "Auto") &&
    Boolean(findElement(els, { role: "AXStaticText", text: /^Suggest threads first$/ }))
  );
}

const draftChat = { role: "AXCheckBox", text: /^Chat only No access to project files$/ };
const draftPlan = { role: "AXCheckBox", text: /^Plan Read files without changing them$/ };
const draftEdit = { role: "AXCheckBox", text: /^Can edit Edit in a separate worktree$/ };

export function draftAccessOptions(els) {
  return Boolean(
    findElement(els, draftChat) &&
    findElement(els, draftPlan) &&
    findElement(els, draftEdit) &&
    !findElement(els, {
      role: ["AXCheckBox", "AXButton"],
      text: /^(?:Full Access|Auto|Ask)(?:\s|$)/,
    })
  );
}
