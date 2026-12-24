import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { withCanvasDisplay } from "./solir-canvas-display.mjs";
import {
  runTestProcess,
  scratch,
  startTestProcess,
  verificationScope,
} from "./verification-scope.mjs";

function fixture() {
  const calls = [];
  const state = { calls };
  const server = {
    process: () => ({ pid: 42 }),
    wsEndpoint: () => "ws://127.0.0.1/example",
    close: async () => calls.push("close"),
    kill: async () => calls.push("kill"),
  };
  const browser = {
    close: async () => calls.push("disconnect"),
    async newContext(settings) {
      assert.equal(settings.acceptDownloads, false);
      assert.deepEqual(settings.permissions, []);
      calls.push("open");
      return {
        addInitScript: async (install) => {
          assert.equal(typeof install, "function");
          install();
        },
        route: async () => {},
        routeWebSocket: async () => {},
        newPage: async () => ({ setDefaultTimeout() {} }),
        close: async () => calls.push("dispose"),
      };
    },
  };
  const chromium = {
    async launchServer(options) {
      assert.equal(options.headless, true);
      assert.equal(options.host, "127.0.0.1");
      assert.ok(options.args.includes("--screen-info={1600x1040}"));
      state.home = options.env.HOME;
      assert.ok(existsSync(state.home));
      calls.push("start");
      return server;
    },
    connect: async () => browser,
  };
  return { state, server, browser, chromium };
}

test("a single private browser isolates successive scenes and reclaims the profile on failure", async () => {
  const f = fixture();
  let expired;
  await assert.rejects(
    withCanvasDisplay(f, async ({ scene }) => {
      expired = scene;
      await scene({}, async () => assert.ok(existsSync(f.state.home)));
      await scene({}, async () => {
        throw new Error("scene failed");
      });
    }),
    /scene failed/
  );
  assert.deepEqual(f.state.calls, [
    "start",
    "open",
    "dispose",
    "open",
    "dispose",
    "disconnect",
    "close",
  ]);
  assert.ok(!existsSync(f.state.home));
  await assert.rejects(
    expired({}, () => assert.fail()),
    /abort/i
  );
});

test("a hung browser is terminated even if the scene and close both time out", async () => {
  const f = fixture();
  f.server.close = () => new Promise(() => {});
  await assert.rejects(
    withCanvasDisplay({ ...f, timeoutMs: 100, closeMs: 10 }, async ({ scene }) => {
      await scene({}, () => new Promise(() => {}));
    }),
    (error) => {
      assert.match(error.errors[0].message, /Verification timed out/);
      assert.match(error.errors[1].message, /Browser close timed out/);
      return true;
    }
  );
  assert.ok(!existsSync(f.state.home));
  assert.deepEqual(f.state.calls, ["start", "open", "dispose", "disconnect", "kill"]);
});

test("interrupts run all releases in reverse order once and unregister process listeners", async () => {
  const signals = new EventEmitter();
  const calls = [];
  let home;
  await assert.rejects(
    verificationScope(
      async (scope) => {
        home = await scratch(scope);
        scope.defer(() => calls.push("outer"));
        scope.defer(() => {
          calls.push("inner");
          throw new Error("cleanup");
        });
        signals.emit("SIGTERM");
        signals.emit("SIGINT");
        return new Promise(() => {});
      },
      2000,
      signals
    ),
    (error) => {
      assert.match(error.errors[0].message, /SIGTERM/);
      assert.equal(error.errors[1].message, "cleanup");
      return true;
    }
  );
  assert.ok(!existsSync(home));
  assert.deepEqual(calls, ["inner", "outer"]);
  assert.deepEqual(signals.eventNames(), []);
});

test("a failed probe releases its gateway", async () => {
  let pid;
  await assert.rejects(
    verificationScope(async (scope) => {
      const args = ["-e", "setInterval(() => {}, 1000)"];
      const { child } = startTestProcess(scope, process.execPath, args);
      pid = child.pid;
      await once(child, "spawn");
      throw new Error("provider mismatch");
    }, 3500),
    /provider mismatch/
  );
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test(
  "feature timeout also stops a grandchild ignoring termination",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "solir-test-tree-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const path = join(dir, "child");
    const child =
      'process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(process.argv.at(-1), String(process.pid)); setTimeout(() => process.exit(2), 5000)';
    const parent =
      'require("node:child_process").spawn(process.execPath, ["-e", process.argv[1], process.argv[2]])';
    await assert.rejects(
      runTestProcess(process.execPath, ["-e", parent, child, path], 900),
      /timed out/
    );
    const pid = Number(readFileSync(path, "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
);

test("a context acquired after interruption closes before its server", async () => {
  const f = fixture();
  const make = f.browser.newContext;
  f.browser.newContext = async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 125));
    return make(options);
  };
  await assert.rejects(
    withCanvasDisplay({ ...f, timeoutMs: 80 }, ({ scene }) =>
      scene({}, () => assert.fail("expired drive"))
    ),
    /timed out/
  );
  assert.deepEqual(f.state.calls, ["start", "open", "dispose", "disconnect", "close"]);
  assert.ok(!existsSync(f.state.home));
});

test("cleanup failures cannot hide the scene failure or bypass disconnection", async () => {
  const f = fixture();
  const make = f.browser.newContext;
  f.browser.newContext = async (options) => ({
    ...(await make(options)),
    close: async () => {
      throw new Error("close failed");
    },
  });
  await assert.rejects(
    withCanvasDisplay(f, ({ scene }) =>
      scene({}, () => {
        throw new Error("action failed");
      })
    ),
    (error) => {
      assert.deepEqual(
        error.errors.map((failure) => failure.message),
        ["action failed", "close failed"]
      );
      return true;
    }
  );
  assert.deepEqual(f.state.calls, ["start", "open", "disconnect", "close"]);
  assert.ok(!existsSync(f.state.home));
});

test("release is idempotent even if the scope ends during cleanup", async () => {
  const called = [];
  await verificationScope(async ({ defer }) => {
    defer(() => called.push("outer"));
    const release = defer(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      called.push("inner");
    });
    assert.equal(release(), release());
  }, 1000);
  assert.deepEqual(called, ["inner", "outer"]);
});

test("a failed launch leaves no profile or signal listeners", async () => {
  const f = fixture();
  const launch = f.chromium.launchServer;
  f.chromium.launchServer = async (opts) => {
    await launch(opts);
    throw new Error("browser unavailable");
  };
  const before = process.listenerCount("SIGTERM");
  await assert.rejects(
    withCanvasDisplay(f, () => assert.fail()),
    /browser unavailable/
  );
  assert.equal(process.listenerCount("SIGTERM"), before);
  assert.ok(!existsSync(f.state.home));
});

test(
  "the sidecar cleanup trap reaps only the supplied test child and preserves the exit code",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "solir-test-trap-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const path = join(dir, "child");
    const script = [
      "set -eu",
      "source scripts/stop-test-process.sh",
      'cleanup() { code=$?; trap - EXIT; stop_test_process "$job"; exit "$code"; }',
      "sleep 20 &",
      "job=$!",
      "trap_test_cleanup",
      'printf \'%s\' "$job" > "$1"',
      "kill -TERM $$",
    ].join("\n");
    await assert.rejects(
      runTestProcess("bash", ["-c", script, "owned-sidecar", path], 4500),
      /failed with 143/
    );
    const job = Number(readFileSync(path, "utf8"));
    assert.throws(() => process.kill(job, 0), { code: "ESRCH" });
  }
);
