import { selectedFile } from "./state/fileDocuments";
import { describe, expect, it } from "vitest";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  GitBranchesRequestSchema,
  GitBranchesResponseSchema,
  GitCommitRequestSchema,
  GitCommitResponseSchema,
  GitDiscardRequestSchema,
  GitHubPullRequestCreateRequestSchema,
  GitHubPullRequestStatusRequestSchema,
  GitHubPullRequestStatusResponseSchema,
  GitLogAndSyncRequestSchema,
  GitLogAndSyncResponseSchema,
  GitStageUnstageRequestSchema,
  GitStashRequestSchema,
  GitStashResponseSchema,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  ListFilesResponseSchema,
  PortsKillRequestSchema,
  PortsKillResponseSchema,
  PortsListRequestSchema,
  PortsListResponseSchema,
  ProjectConfigGetRequestSchema,
  ProjectConfigResponseSchema,
  ProjectConfigRunScriptRequestSchema,
  ProjectConfigRunScriptResponseSchema,
  ProjectCreateDirRequestSchema,
  ProjectDeletePathRequestSchema,
  ProjectDiffResponseSchema,
  ProjectPathMutationResponseSchema,
  ProjectRenamePathRequestSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  StatusCode,
  WriteFileRequestSchema,
  WriteFileResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { createObjectGraph, parseExternalAppIntent, parseIntentAtBoundary } from "./index";

function createCapabilities(): Capabilities {
  return {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
}

interface MockWorkspaceState {
  fileContent: string;
  fileRevision: string;
  files: Array<{ path: string; name: string; isDir: boolean; size: bigint; language: string }>;
  diffFiles: Array<{ path: string; added: number; deleted: number; patch: string }>;
  stagedPaths: Set<string>;
  unstagedPaths: Set<string>;
  branch: string;
  commitCount: number;
  stashes: Array<{ ref: string; message: string; createdAt: string }>;
  scriptTrusted: boolean;
  ports: Array<{
    port: number;
    address: string;
    pid: number;
    command: string;
    cwd: string;
    projectId: string;
    url: string;
    ownedBySolir: boolean;
  }>;
  prNumber: number;
  prTitle: string;
  prDraft: boolean;
}

type RpcFrameResult =
  | { readonly ok: true; readonly payload: Uint8Array }
  | {
      readonly ok: false;
      readonly code: StatusCode;
      readonly reason: string;
      readonly i18nKey: string;
      readonly detail: string;
    };

function buildInitialMockState(): MockWorkspaceState {
  return {
    fileContent: "export const version = 1;\n",
    fileRevision: "rev-1",
    files: [
      { path: "src/app.ts", name: "app.ts", isDir: false, size: 26n, language: ".ts" },
      { path: "assets/logo.png", name: "logo.png", isDir: false, size: 4n, language: ".png" },
    ],
    diffFiles: [{ path: "src/app.ts", added: 1, deleted: 0, patch: "@@ -1 +1,2 @@" }],
    stagedPaths: new Set<string>(),
    unstagedPaths: new Set<string>(["src/app.ts"]),
    branch: "main",
    commitCount: 1,
    stashes: [],
    scriptTrusted: false,
    ports: [
      {
        port: 5173,
        address: "127.0.0.1",
        pid: 4201,
        command: "vite",
        cwd: "/repo/solir",
        projectId: "proj-1",
        url: "http://127.0.0.1:5173",
        ownedBySolir: true,
      },
      {
        port: 8080,
        address: "127.0.0.1",
        pid: 4202,
        command: "go run",
        cwd: "/repo/solir",
        projectId: "proj-1",
        url: "http://127.0.0.1:8080",
        ownedBySolir: false,
      },
    ],
    prNumber: 0,
    prTitle: "",
    prDraft: false,
  };
}

function buildGitStatusPayload(state: MockWorkspaceState): Uint8Array {
  const paths = new Set<string>([...state.stagedPaths, ...state.unstagedPaths]);
  const files = Array.from(paths).map((path) => {
    let stagedCode = " ";
    if (state.stagedPaths.has(path)) stagedCode = "M";
    let unstagedCode = " ";
    if (state.unstagedPaths.has(path)) unstagedCode = "M";
    return {
      path,
      stagedCode,
      unstagedCode,
      untracked: false,
      conflicted: false,
      additions: 3,
      deletions: 1,
    };
  });
  return toBinary(
    GitStatusResponseSchema,
    create(GitStatusResponseSchema, {
      isGitRepo: true,
      branch: state.branch,
      upstream: `origin/${state.branch}`,
      ahead: state.commitCount,
      behind: 0,
      headSha: `abc000${state.commitCount}`,
      files,
      stashCount: state.stashes.length,
    })
  );
}

function handleReadFileMock(state: MockWorkspaceState, payload: Uint8Array): RpcFrameResult {
  const req = fromBinary(ReadFileRequestSchema, payload);
  if (req.relPath === "assets/logo.png") {
    return {
      ok: true,
      payload: toBinary(
        ReadFileResponseSchema,
        create(ReadFileResponseSchema, {
          relPath: req.relPath,
          content: "",
          revision: "rev-bin-1",
          mediaType: "image/png",
          isBinary: true,
          rawBytes: new Uint8Array([137, 80, 78, 71]),
          totalSize: 4n,
          truncated: false,
        })
      ),
    };
  }
  return {
    ok: true,
    payload: toBinary(
      ReadFileResponseSchema,
      create(ReadFileResponseSchema, {
        relPath: req.relPath,
        content: state.fileContent,
        revision: state.fileRevision,
        mediaType: "text/typescript",
        isBinary: false,
        rawBytes: new Uint8Array(0),
        totalSize: BigInt(state.fileContent.length),
        truncated: false,
      })
    ),
  };
}

function handleWriteFileMock(state: MockWorkspaceState, payload: Uint8Array): RpcFrameResult {
  const req = fromBinary(WriteFileRequestSchema, payload);
  if (req.expectedRevision && req.expectedRevision !== state.fileRevision) {
    return {
      ok: false,
      code: StatusCode.ABORTED,
      reason: "REVISION_CONFLICT",
      i18nKey: "err.conflict",
      detail: `revision mismatch: expected ${req.expectedRevision}, current ${state.fileRevision}`,
    };
  }
  state.fileContent = req.content;
  state.fileRevision = "rev-2";
  state.unstagedPaths.add(req.relPath);
  state.diffFiles = [{ path: req.relPath, added: 5, deleted: 1, patch: "@@ -1 +1,5 @@" }];
  return {
    ok: true,
    payload: toBinary(
      WriteFileResponseSchema,
      create(WriteFileResponseSchema, { revision: state.fileRevision })
    ),
  };
}

function handleGitBranchesMock(state: MockWorkspaceState, payload: Uint8Array): RpcFrameResult {
  const req = fromBinary(GitBranchesRequestSchema, payload);
  const branches = [
    {
      name: "main",
      current: state.branch === "main",
      upstream: "origin/main",
      headSha: "abc0001",
      merged: true,
      unmergedCommits: 0,
    },
    {
      name: "feat/unmerged",
      current: state.branch === "feat/unmerged",
      upstream: "",
      headSha: "def9999",
      merged: false,
      unmergedCommits: 2,
    },
  ];
  if (req.action === "delete" && req.branchName === "feat/unmerged" && !req.force) {
    return {
      ok: true,
      payload: toBinary(
        GitBranchesResponseSchema,
        create(GitBranchesResponseSchema, {
          currentBranch: state.branch,
          branches,
          refusedUnmergedWork: true,
          detail: "Refused to delete feat/unmerged: 2 unmerged commits",
        })
      ),
    };
  }
  if (req.action === "checkout" && req.branchName) {
    state.branch = req.branchName;
  }
  return {
    ok: true,
    payload: toBinary(
      GitBranchesResponseSchema,
      create(GitBranchesResponseSchema, {
        currentBranch: state.branch,
        branches,
        refusedUnmergedWork: false,
        detail: `Branch action ${req.action} completed`,
      })
    ),
  };
}

function handleProjectConfigRunMock(
  state: MockWorkspaceState,
  payload: Uint8Array
): RpcFrameResult {
  const req = fromBinary(ProjectConfigRunScriptRequestSchema, payload);
  if (!state.scriptTrusted && !req.approveTrust) {
    return {
      ok: true,
      payload: toBinary(
        ProjectConfigRunScriptResponseSchema,
        create(ProjectConfigRunScriptResponseSchema, {
          scriptName: req.scriptName,
          exitCode: 0,
          stdout: "",
          stderr: "script is untrusted",
          blockedUntrusted: true,
          durationMs: 0n,
        })
      ),
    };
  }
  state.scriptTrusted = true;
  return {
    ok: true,
    payload: toBinary(
      ProjectConfigRunScriptResponseSchema,
      create(ProjectConfigRunScriptResponseSchema, {
        scriptName: req.scriptName,
        exitCode: 0,
        stdout: "tests ok\n",
        stderr: "",
        blockedUntrusted: false,
        durationMs: 142n,
      })
    ),
  };
}

function handleProjectPathMutationMock(
  state: MockWorkspaceState,
  op: ClefOp,
  payload: Uint8Array
): RpcFrameResult {
  if (op === ClefOp.PROJECT_CREATE_DIR) {
    const req = fromBinary(ProjectCreateDirRequestSchema, payload);
    state.files.push({ path: req.relPath, name: req.relPath, isDir: true, size: 0n, language: "" });
    return {
      ok: true,
      payload: toBinary(
        ProjectPathMutationResponseSchema,
        create(ProjectPathMutationResponseSchema, { ok: true, relPath: req.relPath })
      ),
    };
  }
  if (op === ClefOp.PROJECT_RENAME_PATH) {
    const req = fromBinary(ProjectRenamePathRequestSchema, payload);
    state.files = state.files.map((f) => {
      if (f.path !== req.oldPath) return f;
      return { ...f, path: req.newPath, name: req.newPath.split("/").pop() ?? req.newPath };
    });
    return {
      ok: true,
      payload: toBinary(
        ProjectPathMutationResponseSchema,
        create(ProjectPathMutationResponseSchema, { ok: true, relPath: req.newPath })
      ),
    };
  }
  const req = fromBinary(ProjectDeletePathRequestSchema, payload);
  state.files = state.files.filter((f) => f.path !== req.relPath);
  return {
    ok: true,
    payload: toBinary(
      ProjectPathMutationResponseSchema,
      create(ProjectPathMutationResponseSchema, { ok: true, relPath: req.relPath })
    ),
  };
}

function buildPrStatusPayload(state: MockWorkspaceState): Uint8Array {
  let prState = "";
  let url = "";
  let detail = "No PR open";
  if (state.prNumber > 0) {
    prState = "OPEN";
    url = `https://github.com/solir/repo/pull/${state.prNumber}`;
    detail = `PR #${state.prNumber}`;
  }
  return toBinary(
    GitHubPullRequestStatusResponseSchema,
    create(GitHubPullRequestStatusResponseSchema, {
      ghAvailable: true,
      hasPr: state.prNumber > 0,
      number: state.prNumber,
      title: state.prTitle,
      state: prState,
      url,
      headBranch: state.branch,
      baseBranch: "main",
      mergeable: "MERGEABLE",
      reviewDecision: "APPROVED",
      isDraft: state.prDraft,
      checks: [
        {
          name: "ci/stave-test",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          detailsUrl: "https://github.com/solir/repo/runs/1",
        },
      ],
      detail,
    })
  );
}

function createRpcHandlers(
  state: MockWorkspaceState
): Readonly<Record<number, (payload: Uint8Array) => RpcFrameResult>> {
  return {
    [ClefOp.SESSION_BOOTSTRAP]: () => ({
      ok: true,
      payload: toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          projects: [
            {
              id: "proj-1",
              name: "solir",
              dir: "/repo/solir",
              branch: "main",
              coordinatorTool: "claude",
              isGitRepo: true,
              mainSessionId: "sess-1",
            },
          ],
          sessions: [
            {
              id: "sess-1",
              title: "solir",
              projectId: "proj-1",
              toolId: "claude",
            },
          ],
        })
      ),
    }),
    [ClefOp.PROJECT_LIST_FILES]: () => ({
      ok: true,
      payload: toBinary(
        ListFilesResponseSchema,
        create(ListFilesResponseSchema, { files: state.files })
      ),
    }),
    [ClefOp.PROJECT_DIFF]: () => ({
      ok: true,
      payload: toBinary(
        ProjectDiffResponseSchema,
        create(ProjectDiffResponseSchema, { projectId: "proj-1", files: state.diffFiles })
      ),
    }),
    [ClefOp.PROJECT_READ_FILE]: (p) => handleReadFileMock(state, p),
    [ClefOp.PROJECT_WRITE_FILE]: (p) => handleWriteFileMock(state, p),
    [ClefOp.PROJECT_CREATE_DIR]: (p) =>
      handleProjectPathMutationMock(state, ClefOp.PROJECT_CREATE_DIR, p),
    [ClefOp.PROJECT_RENAME_PATH]: (p) =>
      handleProjectPathMutationMock(state, ClefOp.PROJECT_RENAME_PATH, p),
    [ClefOp.PROJECT_DELETE_PATH]: (p) =>
      handleProjectPathMutationMock(state, ClefOp.PROJECT_DELETE_PATH, p),
    [ClefOp.GIT_STATUS]: (p) => {
      fromBinary(GitStatusRequestSchema, p);
      return { ok: true, payload: buildGitStatusPayload(state) };
    },
    [ClefOp.GIT_STAGE_UNSTAGE]: (p) => {
      const req = fromBinary(GitStageUnstageRequestSchema, p);
      for (const path of req.paths) {
        if (req.stage) {
          state.stagedPaths.add(path);
          state.unstagedPaths.delete(path);
        } else {
          state.stagedPaths.delete(path);
          state.unstagedPaths.add(path);
        }
      }
      return { ok: true, payload: buildGitStatusPayload(state) };
    },
    [ClefOp.GIT_DISCARD]: (p) => {
      const req = fromBinary(GitDiscardRequestSchema, p);
      for (const path of req.paths) {
        state.unstagedPaths.delete(path);
      }
      state.diffFiles = [];
      return { ok: true, payload: buildGitStatusPayload(state) };
    },
    [ClefOp.GIT_COMMIT]: (p) => {
      const req = fromBinary(GitCommitRequestSchema, p);
      state.commitCount += 1;
      state.stagedPaths.clear();
      state.diffFiles = [];
      return {
        ok: true,
        payload: toBinary(
          GitCommitResponseSchema,
          create(GitCommitResponseSchema, {
            commitSha: `abc000${state.commitCount}`,
            summary: `[${state.branch} abc000${state.commitCount}] ${req.message}`,
          })
        ),
      };
    },
    [ClefOp.GIT_BRANCHES]: (p) => handleGitBranchesMock(state, p),
    [ClefOp.GIT_STASH]: (p) => {
      const req = fromBinary(GitStashRequestSchema, p);
      if (req.action === "push") {
        state.stashes.unshift({
          ref: "stash@{0}",
          message: req.message || "WIP",
          createdAt: "2026-12-14T11:00:00Z",
        });
      }
      return {
        ok: true,
        payload: toBinary(
          GitStashResponseSchema,
          create(GitStashResponseSchema, {
            entries: state.stashes,
            detail: `Stash ${req.action} complete`,
          })
        ),
      };
    },
    [ClefOp.GIT_LOG_AND_SYNC]: (p) => {
      const req = fromBinary(GitLogAndSyncRequestSchema, p);
      return {
        ok: true,
        payload: toBinary(
          GitLogAndSyncResponseSchema,
          create(GitLogAndSyncResponseSchema, {
            commits: [
              {
                sha: "abc0001000000000",
                shortSha: "abc0001",
                subject: "feat(stave): wave 2b workspace ops",
                author: "Solir Engineer",
                authoredAt: "2026-12-14T10:00:00Z",
              },
            ],
            detail: `Git ${req.action} complete`,
          })
        ),
      };
    },
    [ClefOp.PROJECT_CONFIG_GET]: (p) => {
      const req = fromBinary(ProjectConfigGetRequestSchema, p);
      return {
        ok: true,
        payload: toBinary(
          ProjectConfigResponseSchema,
          create(ProjectConfigResponseSchema, {
            projectId: req.projectId,
            configPath: "/repo/solir/solir.yaml",
            found: true,
            setupScripts: [
              {
                name: "install",
                command: "pnpm install",
                phase: "setup",
                contentSha256: "sha-install",
                trusted: true,
              },
            ],
            archiveScripts: [],
            namedScripts: [
              {
                name: "test",
                command: "pnpm test:stave",
                phase: "scripts",
                contentSha256: "sha-test",
                trusted: state.scriptTrusted,
              },
            ],
            declaredPorts: [5173, 8080],
            requireQualityGate: true,
            defaultCli: "claude",
            defaultModel: "claude-sonnet-4-6",
            defaultProfile: "default",
          })
        ),
      };
    },
    [ClefOp.PROJECT_CONFIG_RUN_SCRIPT]: (p) => handleProjectConfigRunMock(state, p),
    [ClefOp.PORTS_LIST]: (p) => {
      const req = fromBinary(PortsListRequestSchema, p);
      const filtered = state.ports.filter(
        (entry) => !req.projectId || entry.projectId === req.projectId
      );
      return {
        ok: true,
        payload: toBinary(
          PortsListResponseSchema,
          create(PortsListResponseSchema, { ports: filtered })
        ),
      };
    },
    [ClefOp.PORTS_KILL]: (p) => {
      const req = fromBinary(PortsKillRequestSchema, p);
      state.ports = state.ports.filter((entry) => entry.pid !== req.pid);
      return {
        ok: true,
        payload: toBinary(
          PortsKillResponseSchema,
          create(PortsKillResponseSchema, {
            killed: true,
            pid: req.pid,
            detail: `Killed PID ${req.pid}`,
          })
        ),
      };
    },
    [ClefOp.GITHUB_PR_STATUS]: (p) => {
      fromBinary(GitHubPullRequestStatusRequestSchema, p);
      return { ok: true, payload: buildPrStatusPayload(state) };
    },
    [ClefOp.GITHUB_PR_CREATE]: (p) => {
      const req = fromBinary(GitHubPullRequestCreateRequestSchema, p);
      state.prNumber = 42;
      state.prTitle = req.title;
      state.prDraft = req.draft;
      return { ok: true, payload: buildPrStatusPayload(state) };
    },
  };
}

function makeWorkspaceOpsHarness() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const rpcs: RpcRequest[] = [];
  const state = buildInitialMockState();
  const handlers = createRpcHandlers(state);

  const emit = (frame: Uint8Array) => {
    const ab = toArrayBuffer(frame);
    for (const fn of listeners) fn(ab);
  };

  const link: LinkModule = {
    async send(buf: ArrayBuffer): Promise<void> {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(buf));
      for (const frame of frames) {
        if (frame.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, frame);
        rpcs.push(req);
        const handler = handlers[req.op];
        if (!handler) {
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: false,
              error: {
                code: StatusCode.UNIMPLEMENTED,
                reason: "UNIMPLEMENTED",
                detail: `Unhandled op ${req.op}`,
              },
            })
          );
          continue;
        }
        const result = handler(req.payload);
        if (result.ok) {
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: result.payload,
            })
          );
        } else {
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: false,
              error: {
                code: result.code,
                reason: result.reason,
                i18nKey: result.i18nKey,
                detail: result.detail,
              },
            })
          );
        }
      }
    },
    onFrame(cb: (buf: ArrayBuffer) => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString() {}, remove() {} },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "tester",
        };
      },
    },
    desktop: {},
  };

  const graph = createObjectGraph({ native, capabilities: createCapabilities() });
  return { graph, rpcs, state };
}

describe("Wave 2B Workspace Ops: file, git, projectConfig, ports, and GitHub PR", () => {
  it("populates binary and text metadata on project.readFile and clears conflict state", async () => {
    const { graph } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "assets/logo.png",
    });
    const binState = graph.getState();
    expect(selectedFile(binState).revision).toBe("rev-bin-1");
    expect(selectedFile(binState).mediaType).toBe("image/png");
    expect(selectedFile(binState).isBinary).toBe(true);
    expect(Array.from(selectedFile(binState).rawBytes ?? [])).toEqual([137, 80, 78, 71]);
    expect(selectedFile(binState).conflict).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/app.ts",
    });
    const textState = graph.getState();
    expect(selectedFile(textState).revision).toBe("rev-1");
    expect(selectedFile(textState).mediaType).toBe("text/typescript");
    expect(selectedFile(textState).isBinary).toBe(false);
    expect(selectedFile(textState).rawBytes).toBeNull();
    expect(selectedFile(textState).content).toBe("export const version = 1;\n");
    graph.dispose();
  });

  it("handles file.save optimistic locking, revision conflicts, and path CRUD refreshes", async () => {
    const { graph, rpcs } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/app.ts",
    });

    await graph.dispatcher.dispatch({
      kind: "file.save",
      projectId: "proj-1",
      relPath: "src/app.ts",
      content: "export const version = 99;\n",
      expectedRevision: "rev-stale",
    });
    expect(selectedFile(graph.getState()).saving).toBe(false);
    expect(selectedFile(graph.getState()).conflict).toBeTruthy();
    expect(selectedFile(graph.getState()).revision).toBe("rev-1");

    await graph.dispatcher.dispatch({
      kind: "file.save",
      projectId: "proj-1",
      relPath: "src/app.ts",
      content: "export const version = 2;\n",
      expectedRevision: "rev-1",
    });
    expect(selectedFile(graph.getState()).conflict).toBeNull();
    expect(selectedFile(graph.getState()).revision).toBe("rev-2");
    expect(selectedFile(graph.getState()).content).toBe("export const version = 2;\n");
    expect(graph.getState().diffs[0]?.added).toBe(5);
    expect(graph.getState().gitStatus?.branch).toBe("main");

    await graph.dispatcher.dispatch({
      kind: "file.createDir",
      projectId: "proj-1",
      relPath: "src/components",
    });
    expect(
      graph.getState().files.some((f) => f.path === "src/components" && f.kind === "directory")
    ).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "file.renamePath",
      projectId: "proj-1",
      oldPath: "src/app.ts",
      newPath: "src/main.ts",
    });
    expect(selectedFile(graph.getState()).path).toBe("src/main.ts");
    expect(graph.getState().files.some((f) => f.path === "src/main.ts")).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "file.deletePath",
      projectId: "proj-1",
      relPath: "src/main.ts",
    });
    expect(selectedFile(graph.getState()).path).toBe("");
    expect(selectedFile(graph.getState()).revision).toBeNull();
    expect(graph.getState().files.some((f) => f.path === "src/main.ts")).toBe(false);
    expect(rpcs.filter((r) => r.op === ClefOp.PROJECT_LIST_FILES).length).toBeGreaterThanOrEqual(3);
    graph.dispose();
  });

  it("wires git status, stage/unstage, discard, and commit with diff refresh", async () => {
    const { graph, rpcs } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({ kind: "git.status", projectId: "proj-1" });
    const initialStatus = graph.getState().gitStatus;
    expect(initialStatus).not.toBeNull();
    expect(initialStatus?.isGitRepo).toBe(true);
    expect(initialStatus?.files[0]?.unstagedCode).toBe("M");

    await graph.dispatcher.dispatch({
      kind: "git.stageUnstage",
      projectId: "proj-1",
      paths: ["src/app.ts"],
      stage: true,
    });
    expect(graph.getState().gitStatus?.files[0]?.stagedCode).toBe("M");
    expect(rpcs.some((r) => r.op === ClefOp.PROJECT_DIFF)).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "git.stageUnstage",
      projectId: "proj-1",
      paths: ["src/app.ts"],
      stage: false,
    });
    expect(graph.getState().gitStatus?.files[0]?.unstagedCode).toBe("M");

    await graph.dispatcher.dispatch({
      kind: "git.discard",
      projectId: "proj-1",
      paths: ["src/app.ts"],
    });
    expect(graph.getState().gitStatus?.files).toHaveLength(0);

    await graph.dispatcher.dispatch({
      kind: "git.stageUnstage",
      projectId: "proj-1",
      paths: ["src/app.ts"],
      stage: true,
    });
    await graph.dispatcher.dispatch({
      kind: "git.commit",
      projectId: "proj-1",
      message: "feat: save app.ts",
    });
    expect(graph.getState().gitLastDetail).toContain("feat: save app.ts");
    expect(graph.getState().diffs).toHaveLength(0);
    expect(graph.getState().gitBusy).toBe(false);
    graph.dispose();
  });

  it("handles git branch refusal, stash, and logAndSync", async () => {
    const { graph } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "git.branches",
      projectId: "proj-1",
      action: "delete",
      branchName: "feat/unmerged",
      force: false,
    });
    expect(graph.getState().gitBranches).toHaveLength(2);
    expect(graph.getState().gitLastDetail).toContain("2 unmerged commits");
    expect(graph.getState().toastMessage).toContain("2 unmerged commits");

    await graph.dispatcher.dispatch({
      kind: "git.stash",
      projectId: "proj-1",
      action: "push",
      message: "wip save",
    });
    const stashes = graph.getState().gitStashes;
    expect(stashes).toHaveLength(1);
    expect(stashes[0]?.message).toBe("wip save");

    await graph.dispatcher.dispatch({
      kind: "git.logAndSync",
      projectId: "proj-1",
      action: "log",
      limit: 10,
    });
    const commits = graph.getState().gitCommits;
    expect(commits).toHaveLength(1);
    expect(commits[0]?.shortSha).toBe("abc0001");
    expect(graph.getState().gitBusy).toBe(false);
    graph.dispose();
  });

  it("loads solir.yaml projectConfig and enforces untrusted script block before approval", async () => {
    const { graph } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({ kind: "projectConfig.get", projectId: "proj-1" });
    const cfg = graph.getState().projectConfig;
    expect(cfg).not.toBeNull();
    expect(cfg!.found).toBe(true);
    expect(cfg!.declaredPorts).toEqual([5173, 8080]);
    expect(cfg!.requireQualityGate).toBe(true);
    expect(cfg?.namedScripts[0]?.trusted).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "projectConfig.runScript",
      projectId: "proj-1",
      phase: "scripts",
      scriptName: "test",
    });
    expect(graph.getState().projectScriptResult!.blockedUntrusted).toBe(true);
    expect(graph.getState().toastMessage).toContain("trust approval");

    await graph.dispatcher.dispatch({
      kind: "projectConfig.runScript",
      projectId: "proj-1",
      phase: "scripts",
      scriptName: "test",
      approveTrust: true,
    });
    const result = graph.getState().projectScriptResult!;
    expect(result.blockedUntrusted).toBe(false);
    expect(result.stdout).toBe("tests ok\n");
    expect(result.durationMs).toBe(142);
    expect(graph.getState().projectConfig?.namedScripts[0]?.trusted).toBe(true);
    expect(graph.getState().projectScriptBusy).toBe(false);
    graph.dispose();
  });

  it("lists and kills listening ports", async () => {
    const { graph } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({ kind: "ports.list", projectId: "proj-1" });
    const before = graph.getState().listeningPorts;
    expect(before).toHaveLength(2);
    expect(before[0]?.port).toBe(5173);

    await graph.dispatcher.dispatch({
      kind: "ports.kill",
      pid: 4201,
      port: 5173,
      projectId: "proj-1",
    });
    const after = graph.getState().listeningPorts;
    expect(after).toHaveLength(1);
    expect(after[0]?.pid).toBe(4202);
    expect(graph.getState().portsLoading).toBe(false);
    graph.dispose();
  });

  it("reads GitHub PR status and creates a pull request", async () => {
    const { graph } = makeWorkspaceOpsHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({ kind: "githubPr.status", projectId: "proj-1" });
    const initialPr = graph.getState().githubPrStatus!;
    expect(initialPr.ghAvailable).toBe(true);
    expect(initialPr.hasPr).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "githubPr.create",
      projectId: "proj-1",
      title: "feat: wave 2b workspace ops",
      body: "Adds file, git, config, ports, and PR controllers.",
      baseBranch: "main",
      draft: true,
    });
    const pr = graph.getState().githubPrStatus!;
    expect(pr.hasPr).toBe(true);
    expect(pr.number).toBe(42);
    expect(pr.title).toBe("feat: wave 2b workspace ops");
    expect(pr.isDraft).toBe(true);
    expect(pr.checks[0]?.conclusion).toBe("SUCCESS");
    expect(graph.getState().githubPrLoading).toBe(false);
    graph.dispose();
  });

  it("validates L0 external parsing and boundary parsing for workspace ops intents", () => {
    expect(
      parseExternalAppIntent({
        kind: "file.save",
        projectId: "proj-1",
        relPath: "README.md",
        content: "# Solir\n",
        expectedRevision: "rev-1",
      })
    ).toEqual({
      kind: "file.save",
      projectId: "proj-1",
      relPath: "README.md",
      content: "# Solir\n",
      expectedRevision: "rev-1",
    });

    expect(
      parseExternalAppIntent({
        kind: "git.branches",
        projectId: "proj-1",
        action: "create",
        branchName: "feat/new",
        startPoint: "main",
      }).kind
    ).toBe("git.branches");

    expect(
      parseExternalAppIntent({
        kind: "ports.kill",
        pid: 1234,
        port: 3000,
      })
    ).toEqual({
      kind: "ports.kill",
      pid: 1234,
      port: 3000,
      projectId: undefined,
    });

    expect(() =>
      parseExternalAppIntent({ kind: "git.branches", projectId: "proj-1", action: "nuke" })
    ).toThrow(/L0 intent parse error/);
    expect(() =>
      parseExternalAppIntent({
        kind: "projectConfig.runScript",
        projectId: "proj-1",
        phase: "invalid",
        scriptName: "test",
      })
    ).toThrow(/L0 intent parse error/);
    expect(() => parseExternalAppIntent({ kind: "ports.kill", pid: "bad" })).toThrow(
      /L0 intent parse error/
    );

    expect(
      parseIntentAtBoundary({ kind: "git.commit", projectId: "proj-1", message: "   " }).ok
    ).toBe(false);
    expect(
      parseIntentAtBoundary({ kind: "git.branches", projectId: "proj-1", action: "checkout" }).ok
    ).toBe(false);
    expect(parseIntentAtBoundary({ kind: "ports.kill", pid: 0 }).ok).toBe(false);
    expect(
      parseIntentAtBoundary({ kind: "githubPr.create", projectId: "proj-1", title: "  " }).ok
    ).toBe(false);
  });
});
