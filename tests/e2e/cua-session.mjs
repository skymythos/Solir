import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startTestProcess } from "../../scripts/verification-scope.mjs";
import { MissingView, takeShot, waitForView } from "./cua-ax-helpers.mjs";
import {
  createFakeClaudeBinary,
  createTestHost,
  seedIsolatedSandboxPolicy,
} from "./cua-fixtures.mjs";
import { isSidebarReady } from "./cua-journeys-core.mjs";
import {
  checkSocketMode,
  checkTcpListeners,
  findChildPid,
  isProcessAlive,
  listRunSockets,
  readFrontmostPid,
  sessionHome,
} from "./cua-runtime-checks.mjs";

const binaries = resolve(import.meta.dirname, "../../dist/Solir.app/Contents/MacOS");

function launchEnvironment(home, bounds) {
  const host = createTestHost(home);
  seedIsolatedSandboxPolicy(home);
  return {
    HOME: host,
    CFFIXED_USER_HOME: host,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    TMPDIR: home,
    SOLIR_HOME: home,
    SOLIR_WINDOW_BOUNDS: bounds,
    SOLIR_BACKGROUND_LAUNCH: "1",
    SOLIR_KEYCHAIN_MODE: "memory",
    SOLIRD_BIN: join(binaries, "solird"),
    SOLIR_SPEECH_BIN: join(binaries, "solir-speech"),
    SOLIR_CLAUDE_BIN: createFakeClaudeBinary(home),
  };
}

async function awaitProcess(signal, label, observe) {
  const limit = 40;
  for (let i = 0; i < limit; i += 1) {
    signal.throwIfAborted();
    const result = observe();
    if (result) return result;
    await delay(150, undefined, { signal });
  }
  throw new Error(label);
}

function observeSidecar(appPid, home) {
  if (!existsSync(join(home, "run")) || !listRunSockets(home).length) return null;
  try {
    return findChildPid(appPid, "solird");
  } catch (error) {
    if (error.status === 1) return null;
    throw error;
  }
}

function checkFocus(appPid) {
  const pid = readFrontmostPid();
  if (pid === appPid) throw new Error("The background application took foreground focus");
  return pid;
}

async function attachWindow(scope, info, home) {
  const { appPid } = info;
  info.windowId = await awaitProcess(
    scope.signal,
    "Missing Solir window at the requested bounds",
    () => {
      if (!isProcessAlive(appPid))
        throw new Error("The background application exited during launch");
      return scope.findWindow(appPid);
    }
  );
  info.solirdPid = await awaitProcess(scope.signal, "Missing solird child or private socket", () =>
    observeSidecar(appPid, home)
  );
  info.socket = checkSocketMode(home);
  info.tcpListeners = checkTcpListeners(appPid, info.solirdPid);
  checkFocus(appPid);
  return scope.attach(appPid, info.windowId);
}

async function closeParent(signal, info, child) {
  if (info.solirdPid && !isProcessAlive(info.solirdPid))
    throw new Error("Sidecar exited before its parent");
  if (child.exitCode !== null || child.signalCode !== null || !child.kill("SIGTERM"))
    throw new Error("Test application exited before teardown");
  await awaitProcess(signal, "Test application did not exit", () => !isProcessAlive(info.appPid));
  if (!info.solirdPid) return;
  info.solirdExitedWithParent = await awaitProcess(
    signal,
    "Sidecar survived application exit",
    () => !isProcessAlive(info.solirdPid)
  );
}

async function closeSession(scope, info, proc, home) {
  try {
    await closeParent(scope.signal, info, proc.child);
  } finally {
    await proc.stop();
  }
  rmSync(home, { recursive: true, force: true });
  info.closed = !existsSync(home);
}

export async function withAppSession(scope, info, dir, run) {
  const home = sessionHome(scope.home, info.group);
  const evidenceDir = join(dir, info.group);
  mkdirSync(evidenceDir, { mode: 0o700 });
  mkdirSync(home, { mode: 0o700 });
  info.frontmostBefore = readFrontmostPid();
  const proc = startTestProcess(scope, join(binaries, "Solir"), ["-AppleLanguages", "(en-US)"], {
    env: launchEnvironment(home, scope.bounds),
    stdio: "ignore",
  });
  info.appPid = proc.child.pid;
  const ctx = { home, appPid: info.appPid, evidenceDir, signal: scope.signal, shots: [], gaps: [] };
  try {
    ctx.win = await attachWindow(scope, info, home);
    await waitForView(ctx, "Initial sidebar", isSidebarReady);
    await run(ctx);
    info.frontmostAfter = checkFocus(info.appPid);
  } catch (error) {
    writeFileSync(
      join(evidenceDir, "failure-diagnostics.json"),
      JSON.stringify(
        {
          message: error.message,
          controls: error.controls,
          appAlive: isProcessAlive(info.appPid),
          windowId: info.windowId,
        },
        null,
        2
      ) + "\n"
    );
    if (error instanceof MissingView && ctx.win) {
      checkFocus(info.appPid);
      takeShot(ctx, "failed-view");
    }
    throw error;
  } finally {
    await closeSession(scope, info, proc, home);
  }
}
