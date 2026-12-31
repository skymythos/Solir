import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { scratch, verificationScope } from "./verification-scope.mjs";
import { pathToFileURL } from "node:url";

function driver(socket) {
  return function invoke(tool, args, screenshot) {
    const argv = ["call", "--socket", socket, tool];
    if (screenshot) argv.push("--screenshot-out-file", screenshot);
    const result = spawnSync("cua-driver", argv, {
      input: JSON.stringify(args),
      encoding: "utf8",
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 8388608,
    });
    requireSafe(!result.error, tool + " driver process failed.");
    let reply;
    try {
      reply = JSON.parse(result.stdout);
    } catch {
      throw new Error(tool + " returned an invalid driver response");
    }
    const reason = [reply?.code, reply?.reason]
      .filter((field) => typeof field === "string" && /^[a-z_]{1,80}$/i.test(field))
      .join(" ");
    requireSafe(result.status === 0 && reply && !reply.error, tool + " rejected. " + reason);
    return reply;
  };
}
function requireSafe(ok, reason) {
  if (!ok) throw new Error("Virtual desktop verification stopped. " + reason);
}

function positiveID(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function contains(display, bounds) {
  if (!bounds) return false;
  return (
    [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) &&
    bounds.width > 0 &&
    bounds.height > 0 &&
    bounds.x >= display.x &&
    bounds.y >= display.y &&
    bounds.x + bounds.width <= display.x + display.width &&
    bounds.y + bounds.height <= display.y + display.height
  );
}

function checkDisplay(call, display) {
  const current = call("agent_display", { action: "list" }).displays.find(
    (d) => d.display_id === display.display_id
  );
  requireSafe(current && sameBounds(current, display), "Display changed or disappeared.");
}

const SAFE_READ_KEYS = ["query", "max_elements", "max_depth", "tree_format", "include_screenshot"];

function readArgs(target, options) {
  const filtered = {};
  for (const key of SAFE_READ_KEYS) {
    if (options?.[key] !== undefined) filtered[key] = options[key];
  }
  return { ...filtered, ...target, full_output: true };
}

function sameBounds(a, b) {
  return ["x", "y", "width", "height"].every((key) => a[key] === b[key]);
}

function snapshotBounds(view) {
  if (Object.hasOwn(view, "window_bounds")) return view.window_bounds;
  const root = view.elements?.[0];
  if (root?.role !== "AXWindow" || !root.frame) return null;
  const { x, y, w, h } = root.frame;
  return { x, y, width: w, height: h };
}

function verifySnapshot(view, target, display, expected) {
  requireSafe(
    !view.error,
    "Driver rejected window snapshot (" + (view.error_code ?? view.code ?? "unknown") + ")."
  );
  requireSafe(view.pid === target.pid, "Snapshot process mismatch.");
  requireSafe(view.window_id === target.window_id, "Snapshot window mismatch.");
  const frame = snapshotBounds(view);
  requireSafe(contains(display, frame), "Snapshot outside the private display.");
  requireSafe(
    sameBounds(frame, expected),
    "Snapshot geometry mismatch. " + JSON.stringify({ expected, frame })
  );
  requireSafe(view.snapshot_id, "Missing accessibility snapshot token.");
}

function checkDelivery(tool, reply, allowAsyncReadback) {
  requireSafe(!reply.delivery || reply.delivery.mode === "background", "Unexpected delivery mode.");
  const noopRejected = !allowAsyncReadback && reply.effect === "suspected_noop";
  const escalationRejected = !allowAsyncReadback && Boolean(reply.escalation);
  requireSafe(
    !reply.error && !escalationRejected && reply.effect !== "refused" && !noopRejected,
    "Background action unavailable. No foreground retry. " +
      tool +
      " " +
      (reply.effect ?? "unknown")
  );
}

function windowDriver(call, display, pid, windowID) {
  requireSafe(positiveID(pid) && positiveID(windowID), "Expected an isolated PID and window ID.");
  const target = { pid, window_id: windowID };
  let snapshot;
  function verify() {
    checkDisplay(call, display);
    const windows = call("list_windows", { pid }).windows;
    const owned = windows.filter((w) => w.pid === pid && w.is_on_screen);
    const win = owned.find((w) => w.window_id === windowID);
    requireSafe(
      win?.app_name === "Solir" && owned.every((w) => contains(display, w.bounds)),
      "Window missing or outside the agent display."
    );
    return win.bounds;
  }
  function snapshotWindow(screenshot, options) {
    snapshot = undefined;
    const expected = verify();
    const view = call("get_window_state", readArgs(target, options), screenshot);
    verifySnapshot(view, target, display, expected);
    requireSafe(sameBounds(expected, verify()), "Window moved during snapshot.");
    const popups = (view.elements ?? []).filter((el) => el.role === "AXPopUpButton");
    snapshot = { id: view.snapshot_id, bounds: expected, popups };
    return view;
  }
  function act(tool, row, args, allowAsyncReadback = false) {
    requireSafe(
      snapshot && Number.isSafeInteger(row) && row >= 0,
      "Take a fresh snapshot and select one AX row."
    );
    const token = snapshot.id + ":" + row;
    const expected = snapshot.bounds;
    const opensPopup = tool === "click" && snapshot.popups.some((el) => el.element_index === row);
    snapshot = undefined;
    requireSafe(!opensPopup, "A popup menu can raise a window. No foreground retry.");
    requireSafe(sameBounds(expected, verify()), "Window moved before input.");
    const reply = call(tool, { element_token: token, ...args });
    checkDelivery(tool, reply, allowAsyncReadback);
    requireSafe(sameBounds(expected, verify()), "Window moved during input.");
    return reply;
  }
  return Object.freeze({
    snapshot: snapshotWindow,
    press: (row) => act("click", row, { delivery_mode: "background" }),
    setValue: (row, value) => act("set_value", row, { value }),
    typeText: (row, text) =>
      act("type_text", row, { text, literal: true, delivery_mode: "background" }, true),
  });
}

function environmentLease() {
  const session = process.env.SOLIR_QA_SESSION;
  const display_id = Number(process.env.SOLIR_QA_DISPLAY_ID);
  const socket = process.env.SOLIR_QA_SOCKET;
  requireSafe(
    session?.startsWith("solir-qa-") && positiveID(display_id) && socket?.startsWith("/"),
    "Missing private runner lease. Run make test-cua to provision and release it. This preflight creates no display."
  );
  const metadata = lstatSync(socket, { throwIfNoEntry: false });
  requireSafe(
    metadata?.isSocket() && metadata.uid === process.getuid(),
    "Missing or unsafe private driver socket. Run make test-cua for a fresh lease."
  );
  const parent = lstatSync(dirname(socket));
  requireSafe(
    parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o077) === 0,
    "Use a private driver directory."
  );
  return { session, display_id, socket };
}

function readDisplay(call, id) {
  const matches = call("agent_display", { action: "list" }).displays.filter(
    (d) => d.display_id === id
  );
  requireSafe(matches.length === 1 && positiveID(id), "Private display missing or ambiguous.");
  const display = { ...matches[0] };
  const { x, y, width, height } = display;
  requireSafe(
    [x, y, width, height].every(Number.isFinite) &&
      width >= 1500 &&
      height >= 980 &&
      (x !== 0 || y !== 0),
    "Invalid or primary display."
  );
  return display;
}

function release(invoke, session, display_id) {
  const result = invoke("agent_display", { session, action: "remove", display_id });
  requireSafe(result.display_id === display_id, "Could not confirm display removal.");
  const list = invoke("agent_display", { session, action: "list" });
  requireSafe(
    !list.displays.some((d) => d.display_id === display_id),
    "Private display is still registered with the runner."
  );
}

const displayTimeoutMs = 240_000;
const journeyAllowanceMs = 30_000;

export function journeyLease(count, lease = environmentLease()) {
  requireSafe(Number.isSafeInteger(count) && count > 0, "Expected a nonempty desktop plan.");
  const timeoutMs = lease.timeoutMs ?? Math.max(displayTimeoutMs, count * journeyAllowanceMs);
  return { ...lease, timeoutMs };
}

export async function withVirtualDisplay(run, invoke, lease = environmentLease()) {
  const { session, display_id, socket } = lease;
  const send = invoke ?? driver(socket);
  return verificationScope(async ({ signal, defer }) => {
    function call(tool, args, screenshot) {
      requireSafe(!signal.aborted, "Session already closed.");
      return send(tool, { ...args, session }, screenshot);
    }
    const display = readDisplay(call, display_id);
    defer(() => release(send, session, display_id));
    const { x, y } = display;
    const frame = { x: x + 60, y: y + 60, width: 1380, height: 880 };
    const home = await scratch({ signal, defer });
    const result = await run(
      Object.freeze({
        bounds: Object.values(frame).join(","),
        findWindow(pid) {
          requireSafe(positiveID(pid), "Expected a test process.");
          const owned = call("list_windows", { pid }).windows.filter(
            (w) => w.pid === pid && w.is_on_screen
          );
          requireSafe(
            owned.every((w) => contains(display, w.bounds)),
            "Window outside the private display."
          );
          return owned.find((w) => w.app_name === "Solir" && sameBounds(w.bounds, frame))
            ?.window_id;
        },
        home,
        signal,
        defer,
        attach: (pid, windowID) => windowDriver(call, display, pid, windowID),
      })
    );
    return result;
  }, lease.timeoutMs ?? displayTimeoutMs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { session, display_id, socket } = environmentLease();
    const send = driver(socket);
    readDisplay((tool, args) => send(tool, { ...args, session }), display_id);
    console.log("Verified runner lease for private virtual display", display_id);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
