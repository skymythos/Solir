import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function bounded(operation, ms, label) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647) throw new Error("Invalid timeout");
  let timer;
  try {
    const expiry = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out")), ms);
    });
    return await Promise.race([operation(), expiry]);
  } finally {
    clearTimeout(timer);
  }
}

async function releaseResources(resources, errors) {
  for (const dispose of [...resources].toReversed()) {
    try {
      await bounded(dispose, 30000, "Verification cleanup");
    } catch (error) {
      errors.push(error);
    }
  }
}

export async function verificationScope(run, timeoutMs, signals = process) {
  const abort = new AbortController();
  const resources = new Set();
  const listeners = new Map();
  const errors = [];
  let open = true;
  function defer(dispose) {
    if (!open) throw new Error("Verification already ended");
    let pending;
    function release() {
      pending ??= Promise.resolve()
        .then(dispose)
        .finally(() => resources.delete(release));
      return pending;
    }
    resources.add(release);
    return release;
  }
  const cancel = new Promise((_, reject) => {
    for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) {
      const stop = () => reject(new Error("Verification interrupted by " + name));
      listeners.set(name, stop);
      signals.on(name, stop);
    }
  });
  let result;
  try {
    result = await bounded(
      () => Promise.race([cancel, run({ signal: abort.signal, defer })]),
      timeoutMs,
      "Verification"
    );
  } catch (error) {
    errors.push(error);
  } finally {
    open = false;
    abort.abort();
    await releaseResources(resources, errors);
    for (const [name, stop] of listeners) signals.off(name, stop);
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Verification and resource cleanup failed");
  return result;
}

export async function scratch(scope) {
  const home = await mkdtemp(join(tmpdir(), "solir-qa-"));
  const dispose = () => rm(home, { recursive: true, force: true, maxRetries: 3 });
  if (scope.signal.aborted) {
    await dispose();
    scope.signal.throwIfAborted();
  }
  scope.defer(dispose);
  return home;
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function groupGone(pid) {
  try {
    return !signalGroup(pid, 0);
  } catch (error) {
    if (process.platform === "darwin" && error.code === "EPERM") return false;
    throw error;
  }
}

async function groupExited(pid) {
  for (let i = 0; i < 20; i++) {
    if (groupGone(pid)) return true;
    await delay(50);
  }
  return !signalGroup(pid, 0);
}

async function stopGroup(child, closed) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await bounded(() => closed, 2000, "Child exit");
    return;
  }
  if (!signalGroup(child.pid, "SIGTERM")) return;
  if (!(await groupExited(child.pid))) signalGroup(child.pid, "SIGKILL");
  await bounded(() => closed, 2000, "Child exit");
  if (!(await groupExited(child.pid))) throw new Error("Test process group did not exit");
}

export function startTestProcess(scope, tool, args, options = {}) {
  scope.signal.throwIfAborted();
  const child = spawn(tool, args, {
    stdio: "inherit",
    ...options,
    detached: process.platform !== "win32",
  });
  const closed = once(child, "close");
  const stop = scope.defer(() => stopGroup(child, closed));
  async function wait() {
    const [code, signal] = await closed;
    if (code !== 0) throw new Error(tool + " failed with " + (signal ?? code));
  }
  return { child, wait, stop };
}

export function runTestProcess(tool, args, timeoutMs, options = {}) {
  return verificationScope(
    (scope) => startTestProcess(scope, tool, args, options).wait(),
    timeoutMs
  );
}
