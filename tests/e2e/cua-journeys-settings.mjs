import { findElement, MissingView, takeShot, waitForView, waitPress } from "./cua-ax-helpers.mjs";
import {
  claudeDetected,
  collectMissingCliNames,
  isSidebarReady,
  verifyNewProjectLocalClisOnly,
} from "./cua-journeys-core.mjs";
import { verifyDesktopControl } from "./cua-desktop-control.mjs";

const SWITCH_ROLES = ["AXCheckBox", "AXSwitch"];
const DISCOVERY = { role: SWITCH_ROLES, text: /^Local Agent CLI Discovery$/i };
const SAFETY = { role: "AXButton", text: /^Safety & Isolation$/i };
const REMOVE = { role: "AXButton", text: /^Remove$/i };
const REJECT = { role: "AXButton", text: /^Reject$/i };
const PROVIDER_URL = "https://maas-qa.invalid/v1";
const PROVIDER_HOST = /\bmaas-qa\.invalid(?=$|\/|\s)/i;
const ENDPOINT = { role: "AXTextField", text: /^Endpoint URL$/i };

function safetyContent(els) {
  if (!findElement(els, { role: "AXHeading", text: /^Isolated Workspace Protection$/i }))
    return null;
  return findElement(els, DISCOVERY);
}

export function visibleSettingsSection(els) {
  const safety = findElement(els, SAFETY);
  if (!safety) return null;
  if (safetyContent(els)) return "safety";
  if (!findElement(els, { role: "AXHeading", text: /^Models & Engines$/i })) return null;
  return "models";
}

async function showSafety(ctx) {
  const current = await waitForView(ctx, "Current Settings section", visibleSettingsSection);
  if (current.result === "safety") return;
  ctx.win.press(findElement(current.elements, SAFETY).row);
  await waitForView(ctx, "Safety & Isolation", safetyContent);
}

async function enterSafety(ctx) {
  await waitPress(ctx, { role: "AXButton", text: /^Settings$/i }, "Settings");
  await showSafety(ctx);
}

function exitSettings(ctx) {
  return waitPress(
    ctx,
    { role: "AXButton", text: /^Back$/i },
    "Back from Settings",
    (els) => !findElement(els, SAFETY) && isSidebarReady(els)
  );
}

export async function runComputerUseJourney(ctx, appPid, home) {
  await enterSafety(ctx);
  const result = await verifyDesktopControl(ctx, appPid, home);
  await exitSettings(ctx);
  return result;
}

export function discoveryOff(els) {
  if (findElement(els, { text: /^Re-scan Local CLIs$/i, enabled: false })) return null;
  if (!findElement(els, { text: /Choose an executable manually or enable discovery/i }))
    return null;
  return findElement(els, DISCOVERY);
}

function discoveryOn(els) {
  if (!findElement(els, { role: "AXStaticText", text: /^Opted In$/i }) || !claudeDetected(els))
    return null;
  return safetyContent(els);
}

async function enableDiscovery(ctx) {
  await enterSafety(ctx);
  const initial = await waitForView(ctx, "CLI discovery initially disabled", discoveryOff);
  ctx.win.press(initial.result.row);
  await waitForView(ctx, "Claude Code installed after CLI discovery", discoveryOn);
}

export async function prepareSkillDiscovery(ctx) {
  await enableDiscovery(ctx);
  await exitSettings(ctx);
}

export async function revokeSkillDiscovery(ctx) {
  await enterSafety(ctx);
  const enabled = await waitForView(ctx, "CLI discovery enabled before revocation", discoveryOn);
  ctx.win.press(enabled.result.row);
  await waitForView(ctx, "CLI discovery revoked", discoveryOff);
  await exitSettings(ctx);
}

export function anonymousSubmission(els) {
  if (findElement(els, ENDPOINT)?.value !== PROVIDER_URL) return null;
  return findElement(els, { role: "AXButton", text: /^Save & Connect$/i });
}

export async function enterAnonymousProvider(ctx) {
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Models & Engines$/i },
    "Models & Engines",
    (els) => findElement(els, { text: "Claude Code" })
  );
  const form = await waitPress(
    ctx,
    { role: ["AXButton", "AXCheckBox"], text: /^Custom Provider/i },
    "Custom Provider",
    (els) => findElement(els, ENDPOINT)
  );
  ctx.win.typeText(form.result.row, PROVIDER_URL);
  const save = await waitForView(ctx, "Anonymous fixture ready to save", anonymousSubmission);
  ctx.win.press(save.result.row);
}

export function providerRejection(els) {
  const prompt = findElement(els, { text: /^Network access\s*·\s*maas-qa\.invalid$/i });
  if (!prompt) return null;
  const target = els.slice(els.indexOf(prompt) + 1).find((el) => el.role === "AXButton");
  if (!target) return null;
  return findElement([target], REJECT);
}

async function rejectProviderAccess(ctx) {
  const target = await waitForView(
    ctx,
    "Fixture domain approval request",
    (els) => providerRejection(els) ?? findElement(els, { role: "AXButton", text: PROVIDER_HOST })
  );
  if (!providerRejection(target.elements)) {
    ctx.win.press(target.result.row);
    await waitForView(ctx, "Network approval for the fixture host", providerRejection);
  }
  const shot = takeShot(ctx, "17a-maas-egress-approval");
  const reject = providerRejection(shot.elements);
  if (!reject) throw new MissingView("Fixture approval changed before rejection", shot.elements);
  ctx.win.press(reject.row);
}

export function savedProvider(els) {
  if (findElement(els, REJECT)) return null;
  const entry = findElement(els, { role: "AXButton", text: PROVIDER_HOST });
  if (!entry || !/Custom MaaS/i.test(entry.label) || !/\b0 models\b/i.test(entry.label))
    return null;
  return findElement(els.slice(els.indexOf(entry) + 1), REMOVE);
}

export async function runModelManagementJourney(ctx) {
  await enableDiscovery(ctx);
  takeShot(ctx, "16-host-cli-discovery");
  await enterAnonymousProvider(ctx);
  await rejectProviderAccess(ctx);
  await waitForView(ctx, "Saved fixture provider with no models after rejection", savedProvider);
  const shot = takeShot(ctx, "17-maas-provider-saved");
  const remove = savedProvider(shot.elements);
  if (!remove) throw new MissingView("Fixture provider changed before removal", shot.elements);
  ctx.win.press(remove.row);
  await waitForView(
    ctx,
    "Custom provider removed",
    (els) =>
      findElement(els, { text: /No custom providers added yet/i }) && !findElement(els, REMOVE)
  );
  await showSafety(ctx);
  await waitForView(ctx, "Post-removal CLI discovery", discoveryOn);
  const settled = takeShot(ctx, "17b0-host-cli-discovery-settled");
  const missingCliNames = collectMissingCliNames(settled.elements);
  await exitSettings(ctx);
  await verifyNewProjectLocalClisOnly(ctx, missingCliNames);
  await revokeSkillDiscovery(ctx);
  return {
    status: "PASS",
    providerUrl: PROVIDER_URL,
    egressRejected: true,
    missingCliNames,
    keyMode: "anonymous",
    discoveryRevoked: true,
  };
}
