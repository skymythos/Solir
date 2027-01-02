import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  findElement,
  pollSnapshot,
  READ_OPTS,
  takeShot,
  waitForView,
  waitPress,
} from "./cua-ax-helpers.mjs";
import { SPARSE_PROPOSE_PROMPT, SPARSE_WORKER_TITLE } from "./cua-fixture-coordinator.mjs";
import { runProjectOnboardingJourney } from "./cua-journeys-core.mjs";
import { typeDraft } from "./cua-journeys-runtime.mjs";
import { pinnedTool } from "./cua-journeys-workbench.mjs";

const SEND = { role: "AXButton", text: /^Send message$/ };
const REVIEW = { role: "AXButton", text: new RegExp("^Review " + SPARSE_WORKER_TITLE + "$") };
const OPEN_CHAT = { role: "AXButton", text: /^Open Chat$/ };
const OPEN_WORKBENCH = {
  role: ["AXButton", "AXCheckBox"],
  text: /^(?:Show tabs|Toggle Workbench)$/i,
};
const CONFIRM_MERGE = { role: "AXButton", text: /^Confirm merge$/ };
const EXPECTED_AGENTS = "# Lattice Hub Modules\n\n- pole-sidecar: Sidecar proxy service\n";

function hasText(els, text) {
  return Boolean(findElement(els, { role: "AXStaticText", text }));
}

function createSparseMultiRepo(home) {
  const latticeDir = join(home, "lattice-hub");
  const childRepo = join(latticeDir, "pole-sidecar");
  mkdirSync(childRepo, { recursive: true });
  writeFileSync(join(latticeDir, "README.md"), "# Lattice Hub\n");
  writeFileSync(join(childRepo, "README.md"), "Sidecar proxy service\n");
  const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", HOME: home };
  const git = (args) => execFileSync("git", args, { cwd: childRepo, env: gitEnv, timeout: 5000 });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Solir QA"]);
  git(["config", "user.email", "qa@solir.local"]);
  git(["add", "."]);
  git(["commit", "-qm", "chore: seed child repo"]);
  return latticeDir;
}

function threadControls(els) {
  const back = findElement(els, { role: "AXButton", text: /^All threads$/ });
  if (!back) return [];
  return els.slice(els.indexOf(back) + 1);
}

function sparseThreadDetail(els) {
  const panel = threadControls(els);
  if (findElement(panel, { role: "AXHeading" })?.label !== SPARSE_WORKER_TITLE) return null;
  if (!hasText(panel, /^Completed$/)) return null;
  if (!hasText(panel, "SOLIR_SPARSE_WORKER_WROTE_AGENTS ro_enforced=True copied_repo=False"))
    return null;
  return findElement(panel, OPEN_CHAT);
}

function sparseVerifiedReady(els) {
  return Boolean(
    hasText(els, "SOLIR_SPARSE_WAVE_REVIEWED") &&
    hasText(els, /^Review and tests passed$/) &&
    hasText(els, /^[0-9a-f]{8,10}\s*→\s*lattice-hub$/) &&
    findElement(els, CONFIRM_MERGE) &&
    findElement(els, REVIEW)
  );
}

function sparseDiffReady(els) {
  return Boolean(
    findElement(els, { role: "AXStaticText", text: /^\+# Lattice Hub Modules$/ }) &&
    findElement(els, CONFIRM_MERGE)
  );
}

function sparseMerged(els) {
  return Boolean(
    !findElement(els, CONFIRM_MERGE) && hasText(els, /[0-9a-f]{10}\s*->\s*lattice-hub/)
  );
}

async function openSparseDiff(ctx) {
  await waitPress(ctx, OPEN_CHAT, "Open child thread", (els) => findElement(els, OPEN_WORKBENCH));
  await waitPress(ctx, OPEN_WORKBENCH, "Open Workbench", (els) => pinnedTool(els, "Changes"));
  const changes = await waitForView(ctx, "Missing Changes button", (els) =>
    pinnedTool(els, "Changes")
  );
  ctx.win.press(changes.result.row);
  await waitForView(ctx, "Sparse diff review visible", sparseDiffReady);
  takeShot(ctx, "34-sparse-diff-review");
}

function verifySparseDiskState(latticeDir) {
  const written = readFileSync(join(latticeDir, "AGENTS.md"), "utf8");
  if (written !== EXPECTED_AGENTS) {
    throw new Error("Unexpected merged AGENTS.md contents: " + written);
  }
  if (existsSync(join(latticeDir, ".git"))) {
    throw new Error("Unexpected .git directory inside non-Git project root");
  }
  if (existsSync(join(latticeDir, "seatbelt-probe.txt"))) {
    throw new Error("Read-only reference directory was modified");
  }
}

export async function runSparseWorkspaceJourney(ctx) {
  const latticeDir = createSparseMultiRepo(ctx.home);
  await runProjectOnboardingJourney(ctx, latticeDir, "lattice-hub");
  await typeDraft(ctx, SPARSE_PROPOSE_PROMPT);
  await waitPress(ctx, SEND, "Send sparse dispatch prompt");
  await pollSnapshot(ctx.win, (_, els) => sparseVerifiedReady(els), {
    attempts: 60,
    signal: ctx.signal,
    read: READ_OPTS,
    label: "Sparse worker completion and VerifiedChangeBar",
  });
  takeShot(ctx, "31-sparse-auto-verified");
  await waitPress(ctx, REVIEW, "Review sparse worker thread", sparseThreadDetail);
  takeShot(ctx, "32-sparse-thread-detail");
  await openSparseDiff(ctx);
  await waitPress(ctx, CONFIRM_MERGE, "Confirm sparse CAS merge", sparseMerged);
  takeShot(ctx, "35-sparse-merged");
  verifySparseDiskState(latticeDir);
  return {
    status: "PASS",
    projectDir: latticeDir,
    mergedFile: "AGENTS.md",
    zeroGitInRoot: true,
    seatbeltReadOnlyRef: true,
  };
}
