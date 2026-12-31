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

async function allowWorker(ctx) {
  await waitForView(ctx, "One approval for the worker command", docsApproval);
  const shot = takeShot(ctx, "command-approval");
  const action = docsApproval(shot.elements);
  if (!action) throw new MissingView("Worker approval changed before confirmation", shot.elements);
  assert.deepEqual(proofs(ctx.home), []);
  verifyDecision(ctx.home, "Auto");
  ctx.win.press(action.row);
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
        findElement(els, { role: "AXStaticText", text: /^SOLIR_DOCS_REVIEWED$/ })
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
  await typeDraft(ctx, "VERIFY_DELEGATION: check the documentation in the original folder");
  await waitPress(
    ctx,
    { role: "AXButton", text: /^Send message$/i },
    "Delegate the documentation check",
    (els) => findElement(els, { role: "AXStaticText", text: /SOLIR_DOCS_DISPATCHED/ })
  );
  takeShot(ctx, "command-delegated");
  if (mode === "Auto") await allowWorker(ctx);
  await waitForProof(ctx, mode);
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
