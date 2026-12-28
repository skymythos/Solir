import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withVirtualDisplay } from "./solir-virtual-display.mjs";

export const lease = { session: "solir-qa-test", display_id: 8 };

export function fixture() {
  const display = { display_id: 8, x: 1512, y: 0, width: 1600, height: 1040 };
  const bounds = { x: 1572, y: 60, width: 1380, height: 880 };
  const win = { pid: 100, window_id: 42, app_name: "Solir", is_on_screen: true, bounds };
  const state = { calls: [], displays: [display], windows: [win], effect: "unverifiable" };
  function invoke(tool, args) {
    state.calls.push({ tool, ...args });
    if (tool === "agent_display") {
      if (args.action === "list") return { displays: state.displays };
      if (args.action === "remove") {
        state.displays = state.displays.filter((d) => d.display_id !== args.display_id);
        return { display_id: args.display_id };
      }
    }
    if (tool === "list_windows") return { windows: state.windows };
    if (tool === "get_window_state")
      return {
        pid: 100,
        window_id: 42,
        window_bounds: bounds,
        snapshot_id: "snap",
        ...state.snapshot,
      };
    if (tool === "click" || tool === "set_value" || tool === "type_text") {
      const reply = { effect: state.effect, delivery: { mode: "background" } };
      if (state.escalation) reply.escalation = state.escalation;
      return reply;
    }
    assert.fail("Unexpected action " + tool);
  }
  function drive(run) {
    return withVirtualDisplay(
      ({ attach, bounds: frame }) => run(attach(100, 42), frame),
      invoke,
      lease
    );
  }
  return { state, invoke, win, display, drive };
}

export const windowChanges = [
  [
    "lost display",
    (f) => {
      f.state.displays = [];
    },
  ],
  [
    "display relocated",
    (f) => {
      f.display.x = 0;
    },
  ],
  [
    "window on physical display",
    (f) => {
      f.win.bounds.x = 80;
    },
  ],
  [
    "window straddles screens",
    (f) => {
      f.win.bounds.x = 1511;
    },
  ],
  [
    "replacement PID",
    (f) => {
      f.win.pid++;
    },
  ],
  [
    "stale window",
    (f) => {
      f.win.window_id++;
    },
  ],
  [
    "escaped popup",
    (f) => {
      f.state.windows.push({ ...f.win, window_id: 43, bounds: { ...f.win.bounds, x: 0 } });
    },
  ],
];

export function axSnapshot(root) {
  const { state, invoke } = fixture();
  function read(tool, args) {
    const result = invoke(tool, args);
    if (tool !== "get_window_state") return result;
    delete result.window_bounds;
    return { ...result, elements: [root] };
  }
  const execute = () =>
    withVirtualDisplay(
      ({ attach }) => {
        const win = attach(100, 42);
        win.snapshot(undefined, { include_screenshot: false });
        win.press(5);
      },
      read,
      lease
    );
  return { state, execute };
}

export function refusedPreflight(env, reason) {
  const runner = fileURLToPath(new URL("./solir-virtual-display.mjs", import.meta.url));
  const check = spawnSync(process.execPath, [runner], { env, encoding: "utf8" });
  assert.equal(check.status, 1);
  assert.match(check.stderr, reason);
  assert.match(check.stderr, /make test-cua/);
  assert.equal(check.stdout, "");
}
