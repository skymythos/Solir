import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { scratch, verificationScope } from "./verification-scope.mjs";
import { pathToFileURL } from "node:url";

function driver(socket) {
  return function invoke(tool, args, screenshot) {
    const argv = ["call", "--socket", socket, tool, JSON.stringify(args)];
    if (screenshot) argv.push("--screenshot-out-file", screenshot);
    return JSON.parse(
      execFileSync("cua-driver", argv, {
        encoding: "utf8",
        timeout: 5000,
        killSignal: "SIGKILL",
        maxBuffer: 8388608,
      })
    );
  };
}
function requireSafe(ok, reason) {
  if (!ok) throw new Error("Virtual desktop verification stopped. " + reason);
}

function positiveID(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function contains(display, bounds) {
  return (
    [bounds?.x, bounds?.y, bounds?.width, bounds?.height].every(Number.isFinite) &&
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
  requireSafe(
    current && ["x", "y", "width", "height"].every((k) => current[k] === display[k]),
    "Display changed or disappeared."
  );
}

const SAFE_READ_KEYS = [
  "query",
  "max_elements",
  "max_depth",
  "tree_format",
  "include_screenshot",
  "full_output",
];

function readArgs(target, options) {
  if (!options) return target;
  const filtered = {};
  for (const key of SAFE_READ_KEYS) {
    if (options[key] !== undefined) filtered[key] = options[key];
  }
  return { ...filtered, ...target };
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
  }
  function snapshotWindow(screenshot, options) {
    snapshot = undefined;
    verify();
    const view = call("get_window_state", readArgs(target, options), screenshot);
    requireSafe(
      view.pid === pid &&
        view.window_id === windowID &&
        contains(display, view.window_bounds) &&
        view.snapshot_id,
      "Unexpected snapshot target."
    );
    verify();
    snapshot = view.snapshot_id;
    return view;
  }
  function act(tool, row, args, allowAsyncReadback = false) {
    requireSafe(
      snapshot && Number.isSafeInteger(row) && row >= 0,
      "Take a fresh snapshot and select one AX row."
    );
    const token = snapshot + ":" + row;
    snapshot = undefined;
    verify();
    const reply = call(tool, { element_token: token, ...args });
    requireSafe(
      !reply.delivery || reply.delivery.mode === "background",
      "Unexpected delivery mode."
    );
    const noopRejected = !allowAsyncReadback && reply.effect === "suspected_noop";
    const escalationRejected = !allowAsyncReadback && Boolean(reply.escalation);
    requireSafe(
      !reply.error && !escalationRejected && reply.effect !== "refused" && !noopRejected,
      "Background action unavailable. No foreground retry."
    );
    verify();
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
    "Provide a private runner lease. No system display will be created."
  );
  const metadata = lstatSync(socket);
  requireSafe(metadata.isSocket() && metadata.uid === process.getuid(), "Unsafe driver socket.");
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
    const home = await scratch({ signal, defer });
    const result = await run(
      Object.freeze({
        bounds: [x + 60, y + 60, 1380, 880].join(","),
        home,
        signal,
        defer,
        attach: (pid, windowID) => windowDriver(call, display, pid, windowID),
      })
    );
    return result;
  }, lease.timeoutMs ?? 240000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { session, display_id, socket } = environmentLease();
    const send = driver(socket);
    readDisplay((tool, args) => send(tool, { ...args, session }), display_id);
    console.log("Verified a private virtual display. No display or app created.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
