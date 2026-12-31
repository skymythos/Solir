import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  findAllElements,
  findElement,
  takeShot,
  waitForView,
  waitPress,
} from "./cua-ax-helpers.mjs";
import { selectedAccess } from "./cua-access.mjs";

const button = (text) => ({ role: "AXButton", text });
const menu = button(/^New chat or workspace$/);
const add = button(/^New isolated workspace/);
const chat = button(/^New chat Start in the current folder$/);
const picker = button(/^Open existing workspace$/);
const branch = { role: "AXTextField", text: /^Branch name$/ };
const create = button(/^Create workspace$/);
const isolated = { role: "AXHeading", text: /^Isolated workspace ready$/ };
const original = { role: "AXHeading", text: /^Working in the original folder$/ };
const mainProject = button(/^sample-repo$/);

function choices(els) {
  return findElement(els, add) && findElement(els, chat) && findElement(els, picker);
}

function editor(els) {
  return (
    findElement(els, { ...create, enabled: false })?.enabled === false &&
    findElement(els, {
      role: "AXStaticText",
      text: /^HEAD · Last commit in the original folder$/,
    }) &&
    findElement(els, branch)
  );
}

function git(home, ...args) {
  return execFileSync("git", args, {
    cwd: join(home, "sample-repo"),
    env: { HOME: home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    timeout: 5000,
  });
}

function roots(home) {
  return git(home, "worktree", "list", "--porcelain").split("\n\n").filter(Boolean);
}

function checkWorkspace(home, start) {
  assert.deepEqual(roots(home), [start]);
  assert.equal(git(home, "branch", "--list", "docs/review"), "");
  const suffix = "/.git/solir-baseline.json";
  const copies = readdirSync(home, { recursive: true }).filter((name) => name.endsWith(suffix));
  assert.equal(copies.length, 1);
  const dir = join(home, copies[0].slice(0, -suffix.length));
  const meta = JSON.parse(readFileSync(join(home, copies[0]), "utf8"));
  assert.equal(meta.Mode, "head");
  assert.equal(meta.Branch, "docs/review");
  assert.equal(meta.Source.HeadSHA, git(home, "rev-parse", "HEAD").trim());
  assert.equal(meta.Commit, git(home, "-C", dir, "rev-parse", "HEAD").trim());
  assert.equal(git(home, "-C", dir, "branch", "--show-current").trim(), meta.Branch);
  assert.equal(
    readFileSync(join(dir, "src/hello.ts"), "utf8"),
    'export const greeting = "hello";\n'
  );
  assert.equal(
    readFileSync(join(home, "sample-repo/src/hello.ts"), "utf8"),
    'export const greeting = "hello solir";\n'
  );
}

export function workspaceProjectTitle(els) {
  if (!findElement(els, isolated)) return null;
  const divider = findElement(els, { role: "AXSlider", text: /^Resize sidebar$/ });
  if (!divider) return null;
  const sidebar = els.slice(0, els.indexOf(divider));
  const titles = findAllElements(sidebar, { ...mainProject, enabled: false });
  if (
    titles.length !== 1 ||
    titles[0].enabled === false ||
    findElement(sidebar, { ...button(/^main Original folder$/), enabled: false })
  )
    return null;
  const copies = findAllElements(sidebar, {
    ...button(/^docs\/review Isolated workspace$/),
    enabled: false,
  });
  if (
    copies.length !== 1 ||
    copies[0].enabled === false ||
    !findElement(sidebar, button(/^Collapse threads in sample-repo$/))
  )
    return null;
  return titles[0];
}

async function returnToProject(ctx) {
  const snap = await waitForView(
    ctx,
    "One project title and one isolated chat",
    workspaceProjectTitle
  );
  ctx.win.press(snap.result.row);
  await waitForView(
    ctx,
    "Return to project conversation in the original folder",
    (els) =>
      findElement(els, original) &&
      selectedAccess(els, "Auto") &&
      findElement(els, { role: "AXCheckBox", text: /^Threads$/ })
  );
}

export async function checkWorkspaces(ctx) {
  const [start] = roots(ctx.home);
  await waitPress(ctx, menu, "Workspace actions", choices);
  takeShot(ctx, "13-workspace-choices");
  await waitPress(
    ctx,
    chat,
    "New chat in the original folder",
    (els) => findElement(els, original) && selectedAccess(els, "Auto") && !findElement(els, picker)
  );
  takeShot(ctx, "13a-original-chat");
  assert.deepEqual(roots(ctx.home), [start]);
  await waitPress(ctx, menu, "Choose a new branch", choices);
  await waitPress(ctx, add, "Branch based on original HEAD", editor);
  await waitPress(
    ctx,
    button(/^Cancel$/),
    "Cancel workspace creation",
    (els) => !findElement(els, branch) && findElement(els, original)
  );
  assert.deepEqual(roots(ctx.home), [start]);
  await waitPress(ctx, menu, "Reopen workspace actions", choices);
  const edit = await waitPress(ctx, add, "Enter a branch name", editor);
  ctx.win.typeText(edit.result.row, "docs/review");
  takeShot(ctx, "13b-branch-name");
  await waitPress(
    ctx,
    create,
    "Open isolated chat",
    (els) => findElement(els, isolated) && selectedAccess(els, "Auto") && !findElement(els, branch)
  );
  takeShot(ctx, "13c-isolated");
  checkWorkspace(ctx.home, start);
  await returnToProject(ctx);
  await waitPress(ctx, menu, "Switch workspaces", choices);
  const named = { role: "AXCheckBox", text: /^docs\/review Isolated workspace$/ };
  await waitPress(ctx, picker, "Choose an existing workspace", (els) => findElement(els, named));
  takeShot(ctx, "13d-existing");
  await waitPress(ctx, named, "Reopen the same branch", (els) => findElement(els, isolated));
  checkWorkspace(ctx.home, start);
  await returnToProject(ctx);
  takeShot(ctx, "13e-restored");
}
