import { findElement, takeShot, waitPress } from "./cua-ax-helpers.mjs";

export const PROJECT_ACCESS = {
  role: "AXButton",
  text: /^Conversation permissions · /,
};

export function selectedAccess(els, mode) {
  const trigger = findElement(els, PROJECT_ACCESS);
  if (!trigger) return false;
  const parts = trigger.label.split(" · ");
  return parts.at(-1) === mode;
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

export async function checkDraftAccess(ctx) {
  await waitPress(ctx, PROJECT_ACCESS, "Draft access", draftAccessOptions);
  takeShot(ctx, "13a-draft-options");
  await waitPress(
    ctx,
    draftChat,
    "Choose chat only",
    (els) => selectedAccess(els, "Chat only") && !findElement(els, draftEdit)
  );
  await waitPress(ctx, PROJECT_ACCESS, "Reopen draft access", draftAccessOptions);
  await waitPress(
    ctx,
    draftPlan,
    "Restore draft plan",
    (els) => selectedAccess(els, "Plan") && !findElement(els, draftEdit)
  );
  takeShot(ctx, "13b-draft-restored");
}
