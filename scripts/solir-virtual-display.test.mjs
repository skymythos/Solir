import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  axSnapshot,
  fixture,
  lease,
  refusedPreflight,
  windowChanges,
} from "./solir-virtual-display-fixture.mjs";
import { journeyLease, withVirtualDisplay } from "./solir-virtual-display.mjs";

test("desktop plans share one bounded lease without overriding an explicit deadline", () => {
  assert.equal(journeyLease(2, lease).timeoutMs, 240_000);
  assert.equal(journeyLease(13, lease).timeoutMs, 390_000);
  assert.equal(journeyLease(13, { ...lease, timeoutMs: 10 }).timeoutMs, 10);
  assert.throws(() => journeyLease(0, lease), /nonempty/);
  assert.throws(() => journeyLease(NaN, lease), /nonempty/);
});

function clicks(state) {
  return state.calls.filter((c) => c.tool === "click").length;
}

test("one background AX action per observed row, cleanup after stale input", async () => {
  const { state, drive } = fixture();
  await assert.rejects(
    drive((win, bounds) => {
      assert.equal(bounds, "1572,60,1380,880");
      win.snapshot();
      win.press(5);
      win.snapshot();
      win.setValue(2, "Auto");
      win.press(5);
    }),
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

for (const [reason, change] of windowChanges) {
  test("refuse input on " + reason, async () => {
    const f = fixture();
    await assert.rejects(
      f.drive((w) => {
        w.snapshot();
        change(f);
        w.press(3);
      }),
      /verification stopped/
    );
    assert.equal(clicks(f.state), 0);
    assert.equal(f.state.calls.at(-2).action, "remove");
  });
}

test("never retry a refused background action in front", async () => {
  const { state, drive } = fixture();
  state.effect = "refused";
  await assert.rejects(
    drive((w) => {
      w.snapshot();
      w.press(7);
    }),
    /No foreground retry/
  );
  assert.equal(clicks(state), 1);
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
  const { state, drive } = fixture();
  await drive((win) => {
    win.snapshot(undefined, {
      query: "Settings",
      max_elements: 600,
      pid: 999,
      full_output: false,
    });
    win.typeText(4, "/tmp/sample-repo");
  });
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
  const { state, drive } = fixture();
  state.effect = "suspected_noop";
  state.escalation = { hint: "verify from snapshot" };
  await assert.rejects(
    drive((win) => {
      win.snapshot();
      win.typeText(4, "/tmp/sample-repo");
      win.snapshot();
      win.press(4);
    }),
    /No foreground retry/
  );
  assert.equal(state.calls.filter((c) => c.tool === "type_text").length, 1);
  assert.equal(clicks(state), 1);
});

test("an unprovisioned native check refuses without consulting the default daemon", () => {
  refusedPreflight({}, /private runner lease/);
});

test("an expired lease and a regular file both stop before driver startup", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "solir-lease-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const socket = join(dir, "cua.sock");
  const env = {
    SOLIR_QA_SESSION: lease.session,
    SOLIR_QA_DISPLAY_ID: String(lease.display_id),
    SOLIR_QA_SOCKET: socket,
  };
  refusedPreflight(env, /private driver socket/);
  writeFileSync(socket, "", { mode: 0o600 });
  refusedPreflight(env, /private driver socket/);
});

for (const [snapshot, reason] of [
  [{ pid: 101 }, /process mismatch/],
  [{ window_id: 17 }, /window mismatch/],
  [{ snapshot_id: null }, /Missing accessibility snapshot token/],
  [{ window_bounds: null }, /outside the private display/],
  [{ error: "denied" }, /Driver rejected window snapshot/],
]) {
  test("reject a mismatched or incomplete snapshot with " + Object.keys(snapshot)[0], async () => {
    const { state, drive } = fixture();
    state.snapshot = snapshot;
    await assert.rejects(
      drive((win) => {
        win.snapshot();
        win.press(7);
      }),
      reason
    );
    assert.equal(clicks(state), 0);
    assert.equal(state.calls.at(-2).action, "remove");
  });
}

const frame = { x: 1572, y: 60, w: 1380, h: 880 };

test("a tree-only snapshot can bind its matching AXWindow frame", async () => {
  const { state, execute } = axSnapshot({ role: "AXWindow", frame });
  await execute();
  assert.equal(clicks(state), 1);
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
    assert.equal(clicks(state), 0);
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
  const { state, drive } = fixture();
  state.snapshot = { elements: [{ role: "AXPopUpButton", element_index: 4 }] };
  await drive((win) => {
    win.snapshot();
    assert.throws(() => win.press(4), /popup menu/);
    assert.throws(() => win.press(5), /fresh snapshot/);
  });
  assert.equal(clicks(state), 0);
});

test("a token cannot travel across a move even within the private display", async () => {
  const { state, drive, win } = fixture();
  await drive((driver) => {
    driver.snapshot();
    win.bounds = { ...win.bounds, x: 1578 };
    assert.throws(() => driver.press(4), /moved before input/);
  });
  assert.equal(clicks(state), 0);
});
