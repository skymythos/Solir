import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

function driver(tool, args, screenshot) {
  const argv = ["call", tool, JSON.stringify(args)];
  if (screenshot) argv.push("--screenshot-out-file", screenshot);
  return JSON.parse(
    execFileSync("cua-driver", argv, { encoding: "utf8", timeout: 12000, maxBuffer: 8388608 })
  );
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
  function snapshotWindow(screenshot) {
    snapshot = undefined;
    verify();
    const view = call("get_window_state", target, screenshot);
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
  function act(tool, row, args) {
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
    requireSafe(
      !reply.error &&
        !reply.escalation &&
        reply.effect !== "refused" &&
        reply.effect !== "suspected_noop",
      "Background action unavailable. No foreground retry."
    );
    verify();
    return reply;
  }
  return Object.freeze({
    snapshot: snapshotWindow,
    press: (row) => act("click", row, { delivery_mode: "background" }),
    setValue: (row, value) => act("set_value", row, { value }),
  });
}

export async function withVirtualDisplay(run, invoke = driver) {
  const session = "Solir QA " + randomUUID().slice(0, 8);
  let active = true;
  function call(tool, args, screenshot) {
    requireSafe(active, "Session already closed.");
    return invoke(tool, { ...args, session }, screenshot);
  }
  const display = call("agent_display", {
    action: "create",
    width: 1600,
    height: 1040,
    name: session,
  });
  const display_id = display.display_id;
  requireSafe(positiveID(display_id), "No virtual display ID.");
  try {
    const { x, y, width, height } = display;
    requireSafe(
      [x, y, width, height].every(Number.isFinite) &&
        width >= 1500 &&
        height >= 980 &&
        (x !== 0 || y !== 0),
      "Invalid or primary display."
    );
    checkDisplay(call, display);
    return await run(
      Object.freeze({
        bounds: [x + 60, y + 60, 1380, 880].join(","),
        attach: (pid, windowID) => windowDriver(call, display, pid, windowID),
      })
    );
  } finally {
    active = false;
    const result = invoke("agent_display", { session, action: "remove", display_id });
    requireSafe(result.display_id === display_id, "Could not confirm display removal.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withVirtualDisplay(({ bounds }) => console.log("Virtual Solir window bounds", bounds));
  console.log("Virtual display removed. No app launched or input sent.");
}
