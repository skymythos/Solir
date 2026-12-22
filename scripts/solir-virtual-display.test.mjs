import assert from "node:assert/strict";
import test from "node:test";
import { withVirtualDisplay } from "./solir-virtual-display.mjs";

function fixture() {
  const display = { display_id: 8, x: 1512, y: 0, width: 1600, height: 1040 };
  const bounds = { x: 1572, y: 60, width: 1380, height: 880 };
  const win = { pid: 100, window_id: 42, app_name: "Solir", is_on_screen: true, bounds };
  const state = { calls: [], displays: [display], windows: [win], effect: "unverifiable" };
  function invoke(tool, args) {
    state.calls.push({ tool, ...args });
    if (tool === "agent_display") {
      if (args.action === "create") return { ...display };
      if (args.action === "list") return { displays: state.displays };
      if (args.action === "remove") return { display_id: args.display_id };
    }
    if (tool === "list_windows") return { windows: state.windows };
    if (tool === "get_window_state")
      return { pid: 100, window_id: 42, window_bounds: bounds, snapshot_id: "snap" };
    if (tool === "click" || tool === "set_value")
      return { effect: state.effect, delivery: { mode: "background" } };
    assert.fail("Unexpected action " + tool);
  }
  return { state, invoke, win, display };
}

test("one background AX action per observed row, cleanup after stale input", async () => {
  const { state, invoke } = fixture();
  await assert.rejects(
    withVirtualDisplay(({ bounds, attach }) => {
      assert.equal(bounds, "1572,60,1380,880");
      const win = attach(100, 42);
      win.snapshot();
      win.press(5);
      win.snapshot();
      win.setValue(2, "Auto");
      win.press(5);
    }, invoke),
    /fresh snapshot/
  );
  const actions = state.calls.filter((a) => a.tool === "click" || a.tool === "set_value");
  const session = state.calls[0].session;
  assert.deepEqual(actions, [
    { tool: "click", session, element_token: "snap:5", delivery_mode: "background" },
    { tool: "set_value", session, element_token: "snap:2", value: "Auto" },
  ]);
  assert.deepEqual(state.calls.at(-1), {
    tool: "agent_display",
    session,
    action: "remove",
    display_id: 8,
  });
});

for (const [reason, change] of [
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
]) {
  test("refuse input on " + reason, async () => {
    const f = fixture();
    await assert.rejects(
      withVirtualDisplay(({ attach }) => {
        const w = attach(100, 42);
        w.snapshot();
        change(f);
        w.press(3);
      }, f.invoke),
      /verification stopped/
    );
    assert.equal(
      f.state.calls.some((c) => c.tool === "click"),
      false
    );
    assert.equal(f.state.calls.at(-1).action, "remove");
  });
}

test("never retry a refused background action in front", async () => {
  const { state, invoke } = fixture();
  state.effect = "refused";
  await assert.rejects(
    withVirtualDisplay(({ attach }) => {
      const w = attach(100, 42);
      w.snapshot();
      w.press(7);
    }, invoke),
    /No foreground retry/
  );
  assert.equal(state.calls.filter((c) => c.tool === "click").length, 1);
  assert.equal(state.calls.at(-1).action, "remove");
});

test("refuse a main display before launching any window", async () => {
  const { display, invoke, state } = fixture();
  display.x = 0;
  await assert.rejects(
    withVirtualDisplay(() => assert.fail("unexpected launch"), invoke),
    /primary display/
  );
  assert.equal(state.calls.at(-1).action, "remove");
});
