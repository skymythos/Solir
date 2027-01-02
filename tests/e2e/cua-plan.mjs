import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { media } from "../../scripts/product-evidence.mjs";
import { regularFile } from "../../scripts/workflow-scope.mjs";
import { MissingView } from "./cua-ax-helpers.mjs";

const groups = {
  navigation: ["destinations"],
  project: ["projectOnboarding", "workbench", "sparseWorkspace"],
  threads: ["chatControls", "superAgent"],
  auto: ["permissionAuto"],
  full: ["permissionFull"],
  proposals: ["projectSuggestions"],
  desktop: ["computerUse"],
  providers: ["modelManagement"],
  decisions: ["decisionSettings"],
  skills: ["skillsAndChat"],
  browser: ["embeddedBrowser"],
  delivery: ["projectDelivery"],
};
const names = Object.values(groups).flat();
const pendingFile = "cua-desktop-pending.json";

export function createReport(filter) {
  let selected = names;
  if (filter !== undefined) {
    const requested = filter.split(",").map((name) => name.trim());
    if (
      requested.some((name) => !names.includes(name)) ||
      new Set(requested).size !== requested.length
    )
      throw new Error("Choose unique desktop journeys from " + names.join(", "));
    selected = names.filter((name) => requested.includes(name));
  }
  const journeys = {};
  for (const name of selected) journeys[name] = { status: "PENDING" };
  return {
    status: "RUNNING",
    startedAt: new Date().toISOString(),
    focused: filter !== undefined,
    journeys,
    sessions: {},
    screenshots: [],
    gaps: [],
  };
}

export function saveReport(dir, report, file = pendingFile) {
  const target = join(dir, file);
  writeFileSync(target + ".tmp", JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  renameSync(target + ".tmp", target);
}

function failedStep(error) {
  if (error instanceof MissingView) return { status: "FAIL", message: error.message };
  return { status: "BLOCKED", message: error.message };
}

async function driveJourney(report, name, drive, save) {
  const step = report.journeys[name];
  const start = performance.now();
  step.status = "RUNNING";
  save();
  console.log("Running", name);
  try {
    const result = await drive(name);
    if (result?.status !== "PASS") throw new Error("Missing journey receipt for " + name);
    Object.assign(step, result);
  } catch (error) {
    Object.assign(step, failedStep(error));
    throw error;
  } finally {
    step.elapsedMs = Math.round(performance.now() - start);
    console.log(step.status, name, step.elapsedMs, "ms", step.message ?? "");
    save();
  }
}

function blockPending(journeys, active) {
  for (const name of active) {
    if (journeys[name].status !== "PENDING") continue;
    journeys[name] = { status: "BLOCKED", message: "Group stopped before " + name };
  }
}

async function runGroup(report, session, openSession, save) {
  const { group, active } = session;
  report.sessions[group] = session;
  try {
    await openSession(session, async (drive) => {
      for (const name of active) await driveJourney(report, name, drive, save);
    });
  } catch (error) {
    session.error = error.message;
    blockPending(report.journeys, active);
    if (!(error instanceof MissingView) || !session.closed) throw error;
  } finally {
    save();
  }
  if (!session.closed) throw new Error("Session cleanup unconfirmed for " + group);
}

export async function runPlan(report, openSession, save) {
  for (const [group, entries] of Object.entries(groups)) {
    const active = entries.filter((name) => Object.hasOwn(report.journeys, name));
    if (active.length) await runGroup(report, { group, active }, openSession, save);
  }
}

function captured(dir, path) {
  if (typeof path !== "string" || dirname(path) !== dir || !path.endsWith(".png")) return false;
  const png = relative(process.cwd(), path);
  media(png);
  const elements = JSON.parse(regularFile(png.slice(0, -4) + ".ax.json"));
  return Array.isArray(elements) && elements.length > 0;
}

function isolatedSession(session) {
  return (
    session.accessoryAtLaunch === true &&
    session.accessoryAtFinish === true &&
    session.closed === true &&
    session.runtimeGroupReleased === true
  );
}

function verifiedStep(dir, report, name) {
  const group = Object.keys(groups).find((key) => groups[key].includes(name));
  const session = report.sessions[group];
  if (!session?.active.includes(name) || session.error) return false;
  if (!isolatedSession(session)) return false;
  const step = report.journeys[name];
  if (step.status !== "PASS" || !step.screenshots?.length) return false;
  return step.screenshots.every((path) => captured(join(dir, group), path));
}

function completed(dir, report) {
  const planned = Object.keys(report.journeys);
  if (!planned.length || (!report.focused && planned.length !== names.length)) return false;
  try {
    if (!planned.every((name) => verifiedStep(dir, report, name))) return false;
    const files = planned.flatMap((name) => report.journeys[name].screenshots);
    return new Set(files).size === files.length;
  } catch (error) {
    report.evidenceError = error.message;
    return false;
  }
}

export function finishReport(dir, commandOk, cleanupOk) {
  const path = join(dir, pendingFile);
  const report = JSON.parse(readFileSync(path, "utf8"));
  report.timestampUtc = new Date().toISOString();
  report.elapsedMs = Date.parse(report.timestampUtc) - Date.parse(report.startedAt);
  report.runnerCleanup = cleanupOk;
  report.commandOk = commandOk;
  report.evidenceComplete = completed(dir, report);
  const success =
    commandOk && cleanupOk && report.displayReleased === true && report.evidenceComplete;
  let file = "cua-desktop-failure.json";
  report.status = "BLOCKED";
  for (const step of Object.values(report.journeys)) {
    if (step.status === "PENDING" || step.status === "RUNNING") step.status = "BLOCKED";
    if (step.status === "FAIL") report.status = "FAIL";
  }
  if (success) {
    report.status = "PASS";
    file = "cua-desktop-summary.json";
    if (report.focused) file = "cua-desktop-focused.json";
  }
  saveReport(dir, report, file);
  unlinkSync(path);
  console.log("Desktop", report.status, join(dir, file));
  return success;
}

function main([command, dir, code, cleanup]) {
  if (command === "start") {
    if (existsSync(join(dir, pendingFile))) throw new Error("Existing desktop test run");
    saveReport(dir, createReport(process.env.SOLIR_CUA_ONLY));
    return;
  }
  if (command !== "finish") throw new Error("Expected start or finish");
  if (!finishReport(dir, code === "0", cleanup === "0")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
