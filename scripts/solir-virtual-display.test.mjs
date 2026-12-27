import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withVirtualDisplay } from "./solir-virtual-display.mjs";

const lease = { session: "solir-qa-test", display_id: 8 };

function fixture() {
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
  return { state, invoke, win, display };
}

test("one background AX action per observed row, cleanup after stale input", async () => {
  const { state, invoke } = fixture();
  await assert.rejects(
    withVirtualDisplay(
      ({ bounds, attach }) => {
        assert.equal(bounds, "1572,60,1380,880");
        const win = attach(100, 42);
        win.snapshot();
        win.press(5);
        win.snapshot();
        win.setValue(2, "Auto");
        win.press(5);
      },
      invoke,
      lease
    ),
    /fresh snapshot/
  );
  const actions = state.calls.filter((a) => a.tool === "click" || a.tool === "set_value");
  const session = state.calls[0].session;
  assert.deepEqual(actions, [
    { tool: "click", session, element_token: "snap:5", delivery_mode: "background" },
    { tool: "set_value", session, element_token: "snap:2", value: "Auto" },
  ]);
  assert.deepEqual(state.calls.at(-2), {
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
      withVirtualDisplay(
        ({ attach }) => {
          const w = attach(100, 42);
          w.snapshot();
          change(f);
          w.press(3);
        },
        f.invoke,
        lease
      ),
      /verification stopped/
    );
    assert.equal(
      f.state.calls.some((c) => c.tool === "click"),
      false
    );
    assert.equal(f.state.calls.at(-2).action, "remove");
  });
}

test("never retry a refused background action in front", async () => {
  const { state, invoke } = fixture();
  state.effect = "refused";
  await assert.rejects(
    withVirtualDisplay(
      ({ attach }) => {
        const w = attach(100, 42);
        w.snapshot();
        w.press(7);
      },
      invoke,
      lease
    ),
    /No foreground retry/
  );
  assert.equal(state.calls.filter((c) => c.tool === "click").length, 1);
  assert.equal(state.calls.at(-2).action, "remove");
});

test("refuse a main display before launching any window", async () => {
  const { display, invoke, state } = fixture();
  display.x = 0;
  await assert.rejects(
    withVirtualDisplay(() => assert.fail("unexpected launch"), invoke, lease),
    /primary display/
  );
  assert.deepEqual(
    state.calls.map((c) => c.action),
    ["list"]
  );
});

test("native verification never allocates a host display and stops before releasing its lease", async () => {
  const { state, invoke } = fixture();
  const calls = state.calls;
  let path;
  await assert.rejects(
    withVirtualDisplay(
      async ({ defer, home }) => {
        path = home;
        defer(() => calls.push({ action: "stopped" }));
        throw new Error("test closed");
      },
      invoke,
      lease
    ),
    /test closed/
  );
  assert.deepEqual(
    calls.map((c) => c.action),
    ["list", "stopped", "remove", "list"]
  );
  assert.equal(existsSync(path), false);
});

test("unconfirmed removal never passes or hides the test error", async () => {
  const { invoke } = fixture();
  const stuck = (tool, args) => {
    if (args.action === "remove") return { display_id: 8 };
    return invoke(tool, args);
  };
  await assert.rejects(
    withVirtualDisplay(
      () => {
        throw new Error("broken");
      },
      stuck,
      lease
    ),
    (error) => {
      assert.equal(error.errors[0].message, "broken");
      assert.match(error.errors[1].message, /still registered/);
      return true;
    }
  );
});

test("snapshot keeps owned target and typeText stays in background", async () => {
  const { state, invoke } = fixture();
  await withVirtualDisplay(
    ({ attach }) => {
      const win = attach(100, 42);
      win.snapshot(undefined, {
        query: "Settings",
        max_elements: 600,
        pid: 999,
        full_output: false,
      });
      win.typeText(4, "/tmp/sample-repo");
    },
    invoke,
    lease
  );
  const read = state.calls.find((c) => c.tool === "get_window_state");
  assert.equal(read.pid, 100);
  assert.equal(read.full_output, true);
  assert.equal(read.window_id, 42);
  assert.equal(read.query, "Settings");
  assert.equal(read.max_elements, 600);
  const typed = state.calls.find((c) => c.tool === "type_text");
  assert.deepEqual(typed, {
    tool: "type_text",
    session: lease.session,
    element_token: "snap:4",
    text: "/tmp/sample-repo",
    literal: true,
    delivery_mode: "background",
  });
});

test("typeText allows async WebKit readback while press rejects suspected_noop", async () => {
  const { state, invoke } = fixture();
  state.effect = "suspected_noop";
  state.escalation = { hint: "verify from snapshot" };
  await assert.rejects(
    withVirtualDisplay(
      ({ attach }) => {
        const win = attach(100, 42);
        win.snapshot();
        win.typeText(4, "/tmp/sample-repo");
        win.snapshot();
        win.press(4);
      },
      invoke,
      lease
    ),
    /No foreground retry/
  );
  assert.equal(state.calls.filter((c) => c.tool === "type_text").length, 1);
  assert.equal(state.calls.filter((c) => c.tool === "click").length, 1);
});

test("an unprovisioned native check refuses without consulting the default daemon", async () => {
  const runner = fileURLToPath(new URL("./solir-virtual-display.mjs", import.meta.url));
  const check = spawnSync(process.execPath, [runner], { env: {}, encoding: "utf8" });
  assert.equal(check.status, 1);
  assert.match(check.stderr, /private runner lease/);
});

for (const [snapshot, reason] of [
  [{ pid: 101 }, /process mismatch/],
  [{ window_id: 17 }, /window mismatch/],
  [{ snapshot_id: null }, /Missing accessibility snapshot token/],
  [{ window_bounds: null }, /outside the private display/],
  [{ error: "denied" }, /Driver rejected window snapshot/],
]) {
  test("reject a mismatched or incomplete snapshot with " + Object.keys(snapshot)[0], async () => {
    const { state, invoke } = fixture();
    state.snapshot = snapshot;
    await assert.rejects(
      withVirtualDisplay(
        ({ attach }) => {
          const win = attach(100, 42);
          win.snapshot();
          win.press(7);
        },
        invoke,
        lease
      ),
      reason
    );
    assert.equal(
      state.calls.some(({ tool }) => tool === "click"),
      false
    );
    assert.equal(state.calls.at(-2).action, "remove");
  });
}

function axSnapshot(root) {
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

const frame = { x: 1572, y: 60, w: 1380, h: 880 };

test("a tree-only snapshot can bind its matching AXWindow frame", async () => {
  const { state, execute } = axSnapshot({ role: "AXWindow", frame });
  await execute();
  assert.equal(state.calls.filter((c) => c.tool === "click").length, 1);
});

for (const [label, root] of [
  ["child frame", { role: "AXButton", frame }],
  ["missing root frame", { role: "AXWindow" }],
  ["primary screen", { role: "AXWindow", frame: { ...frame, x: 0 } }],
  ["moved window", { role: "AXWindow", frame: { ...frame, y: 80 } }],
]) {
  test("tree-only reads reject " + label + " before input", async () => {
    const { state, execute } = axSnapshot(root);
    await assert.rejects(execute(), /verification stopped/);
    assert.equal(
      state.calls.some((c) => c.tool === "click"),
      false
    );
  });
}

test("wait for opening animation to resolve at the exact leased frame", async () => {
  const { win, invoke } = fixture();
  await withVirtualDisplay(
    ({ findWindow }) => {
      const settled = { ...win.bounds };
      win.bounds = { x: 1571, y: 59, width: 1382, height: 882 };
      assert.equal(findWindow(100), undefined);
      win.bounds = settled;
      assert.equal(findWindow(100), 42);
      win.bounds = { ...settled, x: 0 };
      assert.throws(() => findWindow(100), /outside/);
    },
    invoke,
    lease
  );
});

test("a menu that could raise the window is rejected before a driver action", async () => {
  const { state, invoke } = fixture();
  state.snapshot = { elements: [{ role: "AXPopUpButton", element_index: 4 }] };
  await withVirtualDisplay(
    ({ attach }) => {
      const win = attach(100, 42);
      win.snapshot();
      assert.throws(() => win.press(4), /popup menu/);
      assert.throws(() => win.press(5), /fresh snapshot/);
    },
    invoke,
    lease
  );
  assert.equal(
    state.calls.some((c) => c.tool === "click"),
    false
  );
});

test("a token cannot travel across a move even within the private display", async () => {
  const { state, invoke, win } = fixture();
  await withVirtualDisplay(
    ({ attach }) => {
      const driver = attach(100, 42);
      driver.snapshot();
      win.bounds = { ...win.bounds, x: 1578 };
      assert.throws(() => driver.press(4), /moved before input/);
    },
    invoke,
    lease
  );
  assert.equal(
    state.calls.some((c) => c.tool === "click"),
    false
  );
});
