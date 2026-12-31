import {
  ClefOp,
  GitBranchesRequestSchema,
  GitBranchesResponseSchema,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  ListFilesRequestSchema,
  ListFilesResponseSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  GitLogAndSyncRequestSchema,
  GitLogAndSyncResponseSchema,
} from "@solir/protocol";
import type { ReadContext } from "./types";
import { currentSources } from "../state/terminal";
import { canonicalFilePath } from "../types/workspace";
import { sourceDocument } from "../types/fileDocument";
import { listedContextSource } from "../types/projectKnowledge";
import { mapDiffFile } from "../clef/catalogMappers";

const directoryPageSize = 100;
const listAction = "list";

export function repositoryReader(graph: ReadContext, rootKey = "") {
  const state = graph.getState();
  const { sessionViewKey, activeWorkspaceTabId } = state;
  const projectId = state.activeProjectId || "";
  const sessionId = state.activeSessionId;
  const scope = { projectId, sessionId, rootKey };
  function current() {
    const now = graph.getState();
    if (
      !projectId ||
      sessionViewKey !== now.sessionViewKey ||
      activeWorkspaceTabId !== now.activeWorkspaceTabId
    )
      return false;
    if (!rootKey) return true;
    const sources = currentSources(now);
    return sources?.status !== "ready" || sources.roots.slice(1).some((s) => s.key === rootKey);
  }
  function check(key: string) {
    if (key !== rootKey || !current()) throw new Error("Workspace changed");
  }
  async function list(relPath: string) {
    check(rootKey);
    const result = await graph.clef.call({
      op: ClefOp.PROJECT_LIST_FILES,
      reqSchema: ListFilesRequestSchema,
      resSchema: ListFilesResponseSchema,
      reqInit: { ...scope, relPath, directChildren: true },
    });
    check(result.rootKey);
    if (!result.scoped) throw new Error("Directory unavailable");
    const files = result.files.filter(
      (f) =>
        f.path === canonicalFilePath([relPath, f.name].filter(Boolean).join("/")) &&
        !f.name.includes("/")
    );
    files.sort(
      (a, b) =>
        Number(b.isDir) - Number(a.isDir) ||
        a.name.localeCompare(b.name, undefined, { numeric: true })
    );
    return { files, truncated: result.truncated };
  }
  async function readFile(relPath: string, line?: number) {
    check(rootKey);
    if (!relPath || canonicalFilePath(relPath) !== relPath) throw new Error("Invalid source file");
    const file = await graph.clef.call({
      op: ClefOp.PROJECT_READ_FILE,
      reqSchema: ReadFileRequestSchema,
      resSchema: ReadFileResponseSchema,
      reqInit: { ...scope, relPath },
    });
    check(file.rootKey);
    if (file.relPath !== relPath) throw new Error("File changed");
    return sourceDocument(projectId, relPath, file, line);
  }
  function read(relPath: string, line?: number) {
    if (!rootKey) throw new Error("Invalid source file");
    return readFile(relPath, line);
  }
  async function previewSource(path: string) {
    if (rootKey || !listedContextSource(graph.getState(), path))
      throw new Error("Invalid project source");
    const file = await readFile(path);
    if (!listedContextSource(graph.getState(), path)) throw new Error("Project changed");
    return file;
  }
  return { list, read, previewSource, ...repositoryGit(graph.clef, scope, check) };
}
function repositoryGit(
  clef: ReadContext["clef"],
  scope: { projectId: string; sessionId: string; rootKey: string },
  check: (key: string) => void
) {
  const { projectId, rootKey } = scope;
  async function git(action: "log" | "source", sourcePath = "") {
    check(rootKey);
    const result = await clef.call({
      op: ClefOp.GIT_LOG_AND_SYNC,
      reqSchema: GitLogAndSyncRequestSchema,
      resSchema: GitLogAndSyncResponseSchema,
      reqInit: { ...scope, action, sourcePath, limit: directoryPageSize },
    });
    check(result.rootKey);
    return result;
  }
  async function github(path: string, line?: number) {
    const { sourceUrl } = await git("source", path);
    if (
      !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/(?:[a-f0-9]{40}|[a-f0-9]{64})\//.test(
        sourceUrl
      )
    )
      throw new Error("No GitHub source");
    if (line && line > 0 && Number.isSafeInteger(line)) return sourceUrl + "#L" + line;
    return sourceUrl;
  }
  async function branches() {
    check(rootKey);
    const result = await clef.call({
      op: ClefOp.GIT_BRANCHES,
      reqSchema: GitBranchesRequestSchema,
      resSchema: GitBranchesResponseSchema,
      reqInit: { ...scope, action: listAction },
    });
    check(result.rootKey);
    return result.branches.filter((branch) => !branch.current);
  }
  async function commits() {
    return (await git("log")).commits;
  }
  async function changes() {
    check(rootKey);
    const response = await clef.call({
      op: ClefOp.PROJECT_DIFF,
      reqSchema: ProjectDiffRequestSchema,
      resSchema: ProjectDiffResponseSchema,
      reqInit: { ...scope, source: "working" },
    });
    check(response.rootKey);
    if (response.source !== "working" || response.projectId !== projectId)
      throw new Error("Repository changed");
    return response.files.map(mapDiffFile);
  }
  return { commits, github, branches, changes };
}
