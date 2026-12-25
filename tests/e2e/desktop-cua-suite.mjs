import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withVirtualDisplay } from "../../scripts/solir-virtual-display.mjs";
import { startTestProcess } from "../../scripts/verification-scope.mjs";
import {
  createFakeClaudeBinary,
  seedIsolatedSandboxPolicy,
  startLocalBrowserFixture,
} from "./cua-fixtures.mjs";
import {
  runEmbeddedBrowserJourney,
  runSkillsAndChatJourney,
  runSuperAgentJourney,
} from "./cua-journeys-runtime.mjs";
import { runComputerUseJourney, runModelManagementJourney } from "./cua-journeys-settings.mjs";
import {
  runChatControlsJourney,
  runDestinationsJourney,
  runProjectOnboardingJourney,
  runWorkbenchJourney,
} from "./cua-journeys-core.mjs";
import {
  checkSocketMode,
  checkTcpListeners,
  createSampleRepo,
  findChildPid,
  isProcessAlive,
  readFrontmostPid,
} from "./cua-runtime-checks.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const APP_BIN = join(ROOT, "dist/Solir.app/Contents/MacOS/Solir");
const SOLIRD_BIN = join(ROOT, "dist/Solir.app/Contents/MacOS/solird");
const SPEECH_BIN = join(ROOT, "dist/Solir.app/Contents/MacOS/solir-speech");
const EVIDENCE_DIR = process.env.SOLIR_CUA_EVIDENCE_DIR ?? join(ROOT, ".solir-verify-evidence");
const QA_SOCKET = process.env.SOLIR_QA_SOCKET;
const QA_SESSION = process.env.SOLIR_QA_SESSION;

function callDriver(tool, args) {
  const raw = execFileSync(
    "cua-driver",
    ["call", "--socket", QA_SOCKET, tool, JSON.stringify({ ...args, session: QA_SESSION })],
    { encoding: "utf8", timeout: 5000, maxBuffer: 8388608 }
  );
  return JSON.parse(raw);
}

async function waitForMainWindow(pid, signal) {
  for (let i = 0; i < 40; i += 1) {
    if (signal.aborted) throw new Error("Window discovery aborted");
    const reply = callDriver("list_windows", { pid });
    const match = reply.windows.find(
      (w) => w.pid === pid && w.app_name === "Solir" && w.is_on_screen
    );
    if (match) return match.window_id;
    await delay(250, undefined, { signal });
  }
  throw new Error("Solir main window did not appear on the virtual display");
}

function tryFindSidecar(parentPid) {
  try {
    const pid = findChildPid(parentPid, "solird");
    if (Number.isSafeInteger(pid) && pid > 0) return pid;
    return null;
  } catch {
    return null;
  }
}

async function waitForSidecar(parentPid, signal) {
  for (let i = 0; i < 30; i += 1) {
    if (signal.aborted) throw new Error("Sidecar discovery aborted");
    const pid = tryFindSidecar(parentPid);
    if (pid) return pid;
    await delay(200, undefined, { signal });
  }
  throw new Error("solird child process did not start");
}

function recordFailureDiagnostics(appPid, error) {
  const payload = {
    message: error.message,
    appAlive: isProcessAlive(appPid),
    windows: callDriver("list_windows", { pid: appPid }),
    displays: callDriver("agent_display", { action: "list" }),
  };
  writeFileSync(
    join(EVIDENCE_DIR, "failure-diagnostics.json"),
    JSON.stringify(payload, null, 2) + "\n"
  );
}

async function waitForExit(pid, signal) {
  for (let i = 0; i < 30; i += 1) {
    if (!isProcessAlive(pid)) return true;
    await delay(100, undefined, { signal });
  }
  return false;
}

async function runAllJourneys(ctx, config) {
  return {
    destinations: await runDestinationsJourney(ctx),
    projectOnboarding: await runProjectOnboardingJourney(ctx, config.repoDir),
    workbench: await runWorkbenchJourney(ctx),
    chatControls: await runChatControlsJourney(ctx),
    computerUse: await runComputerUseJourney(ctx, config.appPid, config.home),
    modelManagement: await runModelManagementJourney(ctx),
    skillsAndChat: await runSkillsAndChatJourney(ctx),
    superAgent: await runSuperAgentJourney(ctx),
    embeddedBrowser: await runEmbeddedBrowserJourney(ctx, config.browserFixture),
  };
}

async function executeSuite(scope) {
  const { bounds, home, signal, defer, attach } = scope;
  const repoDir = createSampleRepo(home);
  const { sandboxRoot } = seedIsolatedSandboxPolicy(home);
  const fakeClaudeBin = createFakeClaudeBinary(home);
  const browserFixture = await startLocalBrowserFixture();
  defer(() => browserFixture.close());
  const frontBefore = readFrontmostPid();
  const env = {
    ...process.env,
    SOLIR_HOME: home,
    SOLIR_WINDOW_BOUNDS: bounds,
    SOLIR_BACKGROUND_LAUNCH: "1",
    SOLIR_KEYCHAIN_MODE: "memory",
    SOLIRD_BIN,
    SOLIR_SPEECH_BIN: SPEECH_BIN,
    SOLIR_CLAUDE_BIN: fakeClaudeBin,
  };
  const proc = startTestProcess({ signal, defer }, APP_BIN, ["-AppleLanguages", "(en-US)"], {
    env,
    stdio: "ignore",
  });
  const appPid = proc.child.pid;
  const windowId = await waitForMainWindow(appPid, signal);
  const solirdPid = await waitForSidecar(appPid, signal);
  const socket = checkSocketMode(home);
  const tcpListeners = checkTcpListeners(appPid, solirdPid);
  if (readFrontmostPid() === appPid) throw new Error("Background launch stole foreground focus");
  const ctx = {
    win: attach(appPid, windowId),
    signal,
    shots: [],
    gaps: [],
    evidenceDir: EVIDENCE_DIR,
  };
  let journeys;
  try {
    journeys = await runAllJourneys(ctx, { repoDir, appPid, home, browserFixture });
  } catch (error) {
    recordFailureDiagnostics(appPid, error);
    throw error;
  }
  const frontAfter = readFrontmostPid();
  if (frontAfter === appPid) throw new Error("Background actions stole foreground focus");
  await proc.stop();
  const solirdExitedWithParent = await waitForExit(solirdPid, signal);
  if (!solirdExitedWithParent) throw new Error("Child solird did not exit with parent");
  return {
    status: "PASS",
    timestampUtc: new Date().toISOString(),
    appPid,
    solirdPid,
    windowId,
    bounds,
    sandboxRoot,
    frontmostBefore: frontBefore,
    frontmostAfter: frontAfter,
    socket,
    tcpListeners,
    solirdExitedWithParent,
    journeys,
    screenshots: ctx.shots,
    gaps: ctx.gaps,
  };
}

mkdirSync(EVIDENCE_DIR, { recursive: true });
const summary = await withVirtualDisplay(executeSuite);
const summaryPath = join(EVIDENCE_DIR, "cua-desktop-summary.json");
writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n");
console.log("CUA-SUITE PASS:", summaryPath);
