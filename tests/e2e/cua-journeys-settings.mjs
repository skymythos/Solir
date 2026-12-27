import { findElement, MissingView, takeShot, waitForView, waitPress } from "./cua-ax-helpers.mjs";
import {
  claudeDetected,
  collectMissingCliNames,
  isSidebarReady,
  verifyNewProjectLocalClisOnly,
} from "./cua-journeys-core.mjs";
import {
  checkSocketMode,
  findChildPid,
  isProcessAlive,
  listRunSockets,
} from "./cua-runtime-checks.mjs";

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

export function desktopControl(elements, status) {
  const title = findElement(elements, { text: /^Desktop Control$/i });
  if (!title) return null;
  const section = elements.slice(elements.indexOf(title) + 1);
  const end = section.findIndex((el) => el.label === "Standard" || el.value === "Standard");
  if (end < 0) return null;
  const card = section.slice(0, end);
  const control = card.find((el) => SWITCH_ROLES.includes(el.role));
  if (!control?.enabled) return null;
  const after = card.slice(card.indexOf(control) + 1);
  if (!after.some((el) => el.label === status || el.value === status)) return null;
  return control;
}

export function activeDriverSocket(sockets, sidecar) {
  if (sockets.length !== 2 || !sockets.some((item) => item.sockPath === sidecar)) return null;
  return sockets.find((item) => item.sockPath !== sidecar) ?? null;
}

function driverPid(appPid) {
  try {
    const pid = findChildPid(appPid, "cua-driver");
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid embedded driver PID");
    return pid;
  } catch (error) {
    if (error.status === 1) return null;
    throw error;
  }
}

export async function runComputerUseJourney(ctx, appPid, home) {
  await enterSafety(ctx);
  const sidecar = checkSocketMode(home).sockPath;
  const initial = await waitForView(ctx, "Desktop Control initially off", (els) =>
    desktopControl(els, "Off")
  );
  if (driverPid(appPid))
    throw new Error("Unexpected embedded driver before enabling Desktop Control");
  ctx.win.press(initial.result.row);
  const ready = await waitForView(
    ctx,
    "Desktop Control Ready with owned driver and socket",
    (els) => {
      if (!desktopControl(els, "Ready")) return null;
      const pid = driverPid(appPid);
      const socket = activeDriverSocket(listRunSockets(home), sidecar);
      if (!pid || !socket) return null;
      return { pid, socket };
    }
  );
  const { pid: cuaPid, socket } = ready.result;
  const shot = takeShot(ctx, "14-computer-use-ready");
  const disable = desktopControl(shot.elements, "Ready");
  if (!disable) throw new MissingView("Desktop Control no longer Ready", shot.elements);
  ctx.win.press(disable.row);
  await waitForView(ctx, "Desktop Control Off with only the original sidecar socket", (els) => {
    if (!desktopControl(els, "Off") || isProcessAlive(cuaPid) || driverPid(appPid)) return false;
    const remaining = listRunSockets(home);
    return remaining.length === 1 && remaining[0].sockPath === sidecar;
  });
  takeShot(ctx, "15-computer-use-off");
  await exitSettings(ctx);
  return {
    status: "PASS",
    cuaPid,
    driverSocket: socket.name,
    socketMode: socket.mode,
    exitedOnDisable: true,
    socketsActive: 2,
    socketsStopped: 1,
  };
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
