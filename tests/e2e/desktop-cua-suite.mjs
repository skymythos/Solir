import { runDecisionSettings } from "./cua-journeys-decisions.mjs";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { journeyLease, withVirtualDisplay } from "../../scripts/solir-virtual-display.mjs";
import { withAppSession } from "./cua-session.mjs";
import { prepareTestApp } from "./cua-dock.mjs";
import { runPermissionJourney } from "./cua-permissions.mjs";
import { runProjectDeliveryJourney } from "./cua-coordination.mjs";
import { runProjectSuggestionsJourney } from "./cua-journeys-suggestions.mjs";
import { runSparseWorkspaceJourney } from "./cua-journeys-sparse.mjs";
import { runPlan, saveReport } from "./cua-plan.mjs";
import { startLocalBrowserFixture } from "./cua-fixtures.mjs";
import { createSampleRepo } from "./cua-runtime-checks.mjs";
import {
  runEmbeddedBrowserJourney,
  runSkillsAndChatJourney,
  runSuperAgentJourney,
} from "./cua-journeys-runtime.mjs";
import {
  prepareSkillDiscovery,
  revokeSkillDiscovery,
  runComputerUseJourney,
  runModelManagementJourney,
} from "./cua-journeys-settings.mjs";
import {
  runChatControlsJourney,
  runDestinationsJourney,
  runProjectOnboardingJourney,
  runWorkbenchJourney,
} from "./cua-journeys-core.mjs";

const dir = process.env.SOLIR_CUA_EVIDENCE_DIR;
const report = JSON.parse(readFileSync(join(dir, "cua-desktop-pending.json"), "utf8"));
const save = () => saveReport(dir, report);

async function verifyBrowser(ctx, scope) {
  const fixture = await startLocalBrowserFixture();
  const close = scope.defer(() => fixture.close());
  try {
    return await runEmbeddedBrowserJourney(ctx, fixture);
  } finally {
    await close();
  }
}

async function verifySkills(ctx) {
  await prepareSkillDiscovery(ctx);
  const result = await runSkillsAndChatJourney(ctx);
  await revokeSkillDiscovery(ctx);
  return { ...result, discoveryRevoked: true };
}

function project(ctx) {
  return runProjectOnboardingJourney(ctx, createSampleRepo(ctx.home));
}

const drivers = {
  destinations: runDestinationsJourney,
  projectOnboarding: project,
  workbench: runWorkbenchJourney,
  sparseWorkspace: runSparseWorkspaceJourney,
  chatControls: runChatControlsJourney,
  computerUse: (ctx) => runComputerUseJourney(ctx, ctx.appPid, ctx.home),
  modelManagement: runModelManagementJourney,
  decisionSettings: runDecisionSettings,
  skillsAndChat: verifySkills,
  superAgent: runSuperAgentJourney,
  permissionAuto: (ctx) => runPermissionJourney(ctx, "Auto"),
  permissionFull: (ctx) => runPermissionJourney(ctx, "Full Access"),
  projectSuggestions: runProjectSuggestionsJourney,
  projectDelivery: runProjectDeliveryJourney,
  embeddedBrowser: verifyBrowser,
};

async function runSession(scope, info, run) {
  await withAppSession(scope, info, dir, async (ctx) => {
    save();
    try {
      await prepareSession(ctx, info);
      await run(async (name) => {
        const start = ctx.shots.length;
        const result = await drivers[name](ctx, scope);
        return { ...result, screenshots: ctx.shots.slice(start) };
      });
    } finally {
      report.screenshots.push(...ctx.shots);
      report.gaps.push(...ctx.gaps);
    }
  });
}

async function prepareSession(ctx, info) {
  const needsProject =
    info.group === "threads" ||
    info.group === "proposals" ||
    info.group === "delivery" ||
    (info.group === "project" && !info.active.includes("projectOnboarding"));
  if (!needsProject) return;
  info.setup = await project(ctx);
  info.setupScreenshots = [...ctx.shots];
}

async function executeSuite(scope) {
  prepareTestApp(scope.home);
  report.bounds = scope.bounds;
  report.displayId = Number(process.env.SOLIR_QA_DISPLAY_ID);
  await runPlan(report, (info, run) => runSession(scope, info, run), save);
}

try {
  const selected = Object.keys(report.journeys).length;
  await withVirtualDisplay(executeSuite, undefined, journeyLease(selected));
  report.displayReleased = true;
} catch (error) {
  report.error = error.message;
  throw error;
} finally {
  save();
}
