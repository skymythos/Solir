import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import {
  findAllElements,
  findElement,
  MissingView,
  pollSnapshot,
  READ_OPTS,
  takeShot,
  waitForView,
  waitPress,
} from "./cua-ax-helpers.mjs";
import { ensureClaudeRuntime, runProjectOnboardingJourney } from "./cua-journeys-core.mjs";
import {
  confirmFullAccess,
  permissionChoices,
  selectedPermission,
  typeDraft,
} from "./cua-journeys-runtime.mjs";
import { PROJECT_ACCESS } from "./cua-access.mjs";
import { createSampleRepo } from "./cua-runtime-checks.mjs";

import { DOCS_GATE, GUIDE_GATE, PARALLEL_QUESTION } from "./cua-fixtures.mjs";
import { withTurnGate } from "./cua-turn-gate.mjs";

const command = "make docs-check";
const once = { role: "AXButton", text: /^Allow once$/ };
const proofFile = "docs-proof.txt";

export function docsApproval(els) {
  const targets = findAllElements(els, { role: "AXStaticText", text: /^make docs-check$/ });
  const actions = findAllElements(els, once);
  if (
    targets.length !== 1 ||
    actions.length !== 1 ||
    els.indexOf(targets[0]) >= els.indexOf(actions[0])
  )
    return null;
  const details = els.slice(els.indexOf(targets[0]) + 1, els.indexOf(actions[0]));
  if (
    !findElement(details, { role: "AXStaticText", text: /^Claude requests Bash execution$/ }) ||
    !findElement(details, { role: "AXButton", text: /^Reject$/ }) ||
    findElement(els, { role: "AXButton", text: /^Always allow/ })
  )
    return null;
  return actions[0];
}

function commandReceipts(home) {
  const raw = readFileSync(join(home, "meta", "audit_receipts.jsonl"), "utf8");
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((item) => item.targetResource === command);
}

function verifyDecision(home, mode) {
  const receipts = commandReceipts(home);
  assert.equal(receipts.length, 1);
  const [receipt] = receipts;
  assert.equal(receipt.actionKind, "command_execution");
  const expected = { Auto: "escalate_human", "Full Access": "low_risk_allow" };
  assert.equal(receipt.decision, expected[mode]);
  assert.match(receipt.serverStampHex, /^[a-f0-9]+$/i);
  return receipt;
}

function proofs(home) {
  return readdirSync(home, { recursive: true }).filter((name) => name.endsWith("/" + proofFile));
}

function verifyOriginal(home, repo) {
  const files = proofs(home);
  assert.equal(files.length, 1);
  assert.equal(files[0], relative(home, join(repo, proofFile)));
  assert.equal(readFileSync(join(home, files[0]), "utf8"), "checked\n");
  const status = execFileSync("git", ["status", "--porcelain"], {
    cwd: repo,
    env: { HOME: home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(status, "?? " + proofFile + "\n");
  return files.length;
}

const back = { role: "AXButton", text: /^All threads$/ };
const review = { role: "AXButton", text: /^Review Check documentation$/ };
const threads = { role: "AXCheckBox", text: /^Threads$/ };

export function overviewApproval(els) {
  const tab = findElement(els, threads);
  if (!tab || findElement(els, back)) return null;
  const panel = els.slice(els.indexOf(tab) + 1);
  const waiting = findElement(panel, { role: "AXButton", text: /^Waiting on you.*1/ });
  if (!waiting) return null;
  const item = findElement(panel.slice(panel.indexOf(waiting) + 1), review);
  if (!item) return null;
  const action = docsApproval(els);
  if (!action || docsApproval(panel.slice(panel.indexOf(item) + 1)) !== action) return null;
  return { item, action };
}

async function allowWorker(ctx) {
  const blocked = await waitForView(ctx, "One bound approval in Overview", overviewApproval);
  assert.ok(
    findElement(blocked.elements, {
      role: "AXButton",
      text: /^Overview · 1 running · Waiting on you$/,
    })
  );
  assert.ok(findElement(blocked.elements, { role: "AXButton", text: /^Working 1$/ }));
  takeShot(ctx, "command-waiting");
  ctx.win.press(blocked.result.item.row);
  await waitForView(ctx, "One approval in the selected thread", (els) => {
    const thread = findElement(els, back);
    if (!thread || !docsApproval(els)) return null;
    return docsApproval(els.slice(els.indexOf(thread) + 1));
  });
  takeShot(ctx, "command-inspected");
  await waitPress(ctx, back, "Return the same request to Overview", overviewApproval);
  const shot = takeShot(ctx, "command-approval");
  const binding = overviewApproval(shot.elements);
  if (!binding) throw new MissingView("Worker approval changed before confirmation", shot.elements);
  assert.deepEqual(proofs(ctx.home), []);
  verifyDecision(ctx.home, "Auto");
  ctx.win.press(binding.action.row);
}

async function waitForProof(ctx, mode) {
  await pollSnapshot(
    ctx.win,
    (_, els) => {
      if (mode === "Full Access" && findElement(els, once))
        throw new MissingView("Unexpected Full Access command approval", els);
      return (
        !findElement(els, once) &&
        selectedPermission(els, mode) &&
        proofs(ctx.home).length === 1 &&
        findElement(els, { role: "AXButton", text: /^Idle 1$/ }) &&
        findElement(els, { role: "AXButton", text: /^Overview · 1 running$/ })
      );
    },
    {
      attempts: 60,
      signal: ctx.signal,
      read: READ_OPTS,
      label: "Delegated documentation check did not finish",
    }
  );
}

export async function runPermissionJourney(ctx, mode) {
  const repo = createSampleRepo(ctx.home, { docsCheck: true });
  await runProjectOnboardingJourney(ctx, repo);
  await ensureClaudeRuntime(ctx);
  await waitForView(ctx, "Auto by default", (els) => selectedPermission(els, "Auto"));
  takeShot(ctx, "permission-auto");
  if (mode === "Full Access") {
    await waitPress(ctx, PROJECT_ACCESS, "Open conversation permissions", permissionChoices);
    await confirmFullAccess(ctx);
  }
  await withTurnGate(ctx, GUIDE_GATE, (releaseGuide) =>
    withTurnGate(ctx, DOCS_GATE, (releaseDocs) =>
      runBothWorkers(ctx, mode, releaseGuide, releaseDocs)
    )
  );
  const receipt = verifyDecision(ctx.home, mode);
  const executions = verifyOriginal(ctx.home, repo);
  takeShot(ctx, "command-complete");
  return {
    status: "PASS",
    mode,
    command,
    decision: receipt.decision,
    approvals: commandReceipts(ctx.home).filter((item) => item.decision === "escalate_human")
      .length,
    executions,
    destination: "original",
  };
}

const collapse = { role: "AXButton", text: /^Collapse threads in sample-repo$/ };
const expand = { role: "AXButton", text: /^Expand threads in sample-repo$/ };
const sidebarGuide = { role: "AXCheckBox", text: /^Running Review the README$/ };
const sidebarCheck = { role: "AXCheckBox", text: /^Running Check documentation$/ };

export function parallelWorkers(els) {
  return Boolean(
    findElement(els, { role: "AXButton", text: /^Overview · 2 running$/ }) &&
    findElement(els, { role: "AXButton", text: /^Working 2$/ }) &&
    findElement(els, { role: "AXStaticText", text: /I started two threads/ }) &&
    findElement(els, { role: "AXButton", text: /^Review Review the README$/ }) &&
    findElement(els, review) &&
    !findElement(els, once)
  );
}

async function runBothWorkers(ctx, mode, releaseGuide, releaseDocs) {
  await typeDraft(ctx, PARALLEL_QUESTION);
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Send message$/i },
    "Two active threads in the project and Overview",
    parallelWorkers
  );
  takeShot(ctx, "command-delegated");
  await waitPress(
    ctx,
    collapse,
    "Hide the sidebar threads",
    (els) =>
      parallelWorkers(els) && !findElement(els, sidebarCheck) && !findElement(els, sidebarGuide)
  );
  takeShot(ctx, "command-collapsed");
  await waitPress(
    ctx,
    expand,
    "Restore both sidebar threads",
    (els) =>
      parallelWorkers(els) && findElement(els, sidebarGuide) && findElement(els, sidebarCheck)
  );
  takeShot(ctx, "command-expanded");
  releaseDocs();
  if (mode === "Auto") await allowWorker(ctx);
  await waitForProof(ctx, mode);
  takeShot(ctx, "command-checked");
  releaseGuide();
  await waitForView(
    ctx,
    "Both workers returned to idle",
    (els) =>
      findElement(els, { role: "AXButton", text: /^Overview · 0 running$/ }) &&
      findElement(els, { role: "AXButton", text: /^Idle 2$/ }) &&
      findElement(els, {
        role: "AXStaticText",
        text: /^The documentation check passed in the original folder\.$/,
      }) &&
      !findElement(els, once)
  );
}
