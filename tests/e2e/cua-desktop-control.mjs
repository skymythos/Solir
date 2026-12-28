import {
  findAllElements,
  findElement,
  MissingView,
  takeShot,
  waitForView,
} from "./cua-ax-helpers.mjs";
import {
  checkSocketMode,
  findChildPid,
  isProcessAlive,
  listRunSockets,
} from "./cua-runtime-checks.mjs";

const SWITCH_ROLES = ["AXCheckBox", "AXSwitch"];

const TITLE = /^Desktop Control$/;
const BADGE = /^(?:Ready|Off|Permissions required|Unavailable|Checking…)$/;

function staticText(el) {
  if (el?.role !== "AXStaticText") return "";
  return el.label || el.value;
}

function grant(label, value, expected) {
  if (staticText(label) !== expected) return null;
  if (staticText(value) === "Not allowed") return false;
  if (staticText(value) === "Allowed") return true;
  return null;
}

function expectedStatus(enabled, ax, screen) {
  if (!enabled) return "Off";
  if (!ax || !screen) return "Permissions required";
  return "Ready";
}

function readControl(elements) {
  const title = findElement(elements, { role: "AXStaticText", text: TITLE });
  if (!title) return null;
  const section = elements.slice(elements.indexOf(title) + 1);
  const end = section.findIndex((el) => el.role === "AXHeading");
  if (end >= 0) section.length = end;
  const controls = findAllElements(section, { role: SWITCH_ROLES, text: TITLE, enabled: false });
  const badges = section.filter((el) => BADGE.test(staticText(el)));
  if (controls.length !== 1 || !controls[0].enabled || badges.length !== 1) return null;
  const control = controls[0];
  const [status, mode, ax, axValue, screen, screenValue] = section.slice(
    section.indexOf(control) + 1
  );
  if (status !== badges[0] || staticText(mode) !== "Standard") return null;
  const accessibilityGranted = grant(ax, axValue, "Accessibility:");
  const screenRecordingGranted = grant(screen, screenValue, "Screen Recording:");
  if (accessibilityGranted === null || screenRecordingGranted === null) return null;
  return { control, readiness: staticText(status), accessibilityGranted, screenRecordingGranted };
}

export function desktopControl(elements, enabled) {
  const state = readControl(elements);
  if (!state) return null;
  const { control, readiness, accessibilityGranted, screenRecordingGranted } = state;
  if (readiness !== expectedStatus(enabled, accessibilityGranted, screenRecordingGranted))
    return null;
  if (["0", "1"].includes(control.value) && Number(control.value) !== Number(enabled)) return null;
  return state;
}

function receipt(ctx, name, enabled) {
  const shot = takeShot(ctx, name);
  const state = desktopControl(shot.elements, enabled);
  if (!state) throw new MissingView("Desktop Control changed before capture", shot.elements);
  return state;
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

export async function verifyDesktopControl(ctx, appPid, home) {
  const sidecar = checkSocketMode(home).sockPath;
  await waitForView(ctx, "Desktop Control initially off", (els) => desktopControl(els, false));
  if (driverPid(appPid))
    throw new Error("Unexpected embedded driver before enabling Desktop Control");
  const initial = receipt(ctx, "14a-computer-use-initial", false);
  ctx.win.press(initial.control.row);
  const ready = await waitForView(
    ctx,
    "Desktop Control matches the permission badges and owns a driver and socket",
    (els) => {
      if (!desktopControl(els, true)) return null;
      const pid = driverPid(appPid);
      const socket = activeDriverSocket(listRunSockets(home), sidecar);
      if (!pid || !socket) return null;
      return { pid, socket };
    }
  );
  const { pid: cuaPid, socket } = ready.result;
  const { control, readiness, accessibilityGranted, screenRecordingGranted } = receipt(
    ctx,
    "14b-computer-use-enabled",
    true
  );
  ctx.win.press(control.row);
  await waitForView(ctx, "Desktop Control Off with only the original sidecar socket", (els) => {
    if (!desktopControl(els, false) || isProcessAlive(cuaPid) || driverPid(appPid)) return false;
    const remaining = listRunSockets(home);
    return remaining.length === 1 && remaining[0].sockPath === sidecar;
  });
  receipt(ctx, "15-computer-use-off", false);
  return {
    status: "PASS",
    cuaPid,
    readiness,
    accessibilityGranted,
    screenRecordingGranted,
    driverSocket: socket.name,
    socketMode: socket.mode,
    exitedOnDisable: true,
    socketsActive: 2,
    socketsStopped: 1,
  };
}
