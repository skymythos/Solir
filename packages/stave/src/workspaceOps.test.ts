import { selectedFile } from "./state/fileDocuments";
import { describe, expect, it, vi } from "vite-plus/test";
import { fileSnapshot } from "./controllers/fileCopy";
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
  ListFilesRequestSchema,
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
  ProjectDiffRequestSchema,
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
  redacted?: boolean;
  files: Array<{ path: string; name: string; isDir: boolean; size: bigint; language: string }>;
  listTruncated?: boolean;
  treeFailure?: boolean;
  treeLegacy?: boolean;
  reviewError?: boolean;
  reviewChanged?: boolean;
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
        redacted: state.redacted,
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
  state: MockWorkspaceState,
  privateCopy: boolean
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
              mainSessionId: (!privateCopy && "sess-1") || "",
            },
          ],
          sessions: [
            {
              id: "sess-1",
              title: "solir",
              worktreeMode: (privateCopy && "worktree") || "",
              worktreePath: (privateCopy && "/sandbox/private") || "",
              projectId: "proj-1",
              toolId: "claude",
            },
          ],
        })
      ),
    }),
    [ClefOp.PROJECT_LIST_FILES]: (p) => {
      const input = fromBinary(ListFilesRequestSchema, p);
      if (state.treeFailure)
        return {
          ok: false,
          code: StatusCode.UNAVAILABLE,
          reason: "NO_TREE",
          detail: "failed",
          i18nKey: "",
        };
      if (input.contentQuery && !state.treeLegacy) {
        const { query, fileMask } = input.contentQuery;
        const path = state.files[0]?.path ?? "src/app.ts";
        const matches = [{ path, line: 2, before: "const ", match: query, after: " = 42;" }];
        return {
          ok: true,
          payload: toBinary(
            ListFilesResponseSchema,
            create(ListFilesResponseSchema, {
              scoped: true,
              contentResults: {
                matches,
                limited: true,
                skipped: true,
                invalidMask: fileMask === "[",
              },
            })
          ),
        };
      }
      const scoped = !state.treeLegacy && (!!input.filter || input.directChildren);
      return {
        ok: true,
        payload: toBinary(
          ListFilesResponseSchema,
          create(ListFilesResponseSchema, {
            files: state.files.filter((item) => item.path.includes(input.filter)),
            truncated: state.listTruncated && !scoped,
            scoped,
          })
        ),
      };
    },
    [ClefOp.PROJECT_DIFF]: (p) => {
      if (state.reviewError)
        return {
          ok: false,
          code: StatusCode.UNAVAILABLE,
          reason: "NO_REVIEW",
          detail: "unavailable",
          i18nKey: "",
        };
      const { source, previewPath } = fromBinary(ProjectDiffRequestSchema, p);
      let preview;
      if (previewPath)
        preview = {
          path: previewPath,
          mediaType: "image/png",
          before: new Uint8Array([1, 2]),
          after: new Uint8Array([3, 4]),
        };
      return {
        ok: true,
        payload: toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: "proj-1",
            files: state.diffFiles,
            reviewRevision: "a".repeat(64),
            reviewStatus: fromBinary(GitStatusResponseSchema, buildGitStatusPayload(state)),
            source,
            preview,
          })
        ),
      };
    },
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
      if (state.reviewChanged)
        return {
          ok: false,
          code: StatusCode.FAILED_PRECONDITION,
          reason: "REVIEW_CHANGED",
          detail: "outdated",
          i18nKey: "",
        };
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

function makeWorkspaceOpsHarness(file?: NativeModules["desktop"]["file"], privateCopy = false) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const rpcs: RpcRequest[] = [];
  const state = buildInitialMockState();
  const handlers = createRpcHandlers(state, privateCopy);
  let held: ((send: () => void) => void) | undefined;
  let delayed: ClefOp = ClefOp.PROJECT_DIFF;
  function deferReview(operation: ClefOp = ClefOp.PROJECT_DIFF) {
    delayed = operation;
    return new Promise<() => void>((resolve) => {
      held = resolve;
    });
  }

  function deliver(op: ClefOp, reply: () => void) {
    if (!held || op !== delayed) return reply();
    held(reply);
    held = undefined;
  }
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
          const reply = () =>
            emit(
              encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
                reqId: req.reqId,
                ok: true,
                payload: result.payload,
              })
            );
          deliver(req.op, reply);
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
    desktop: { file },
  };

  const graph = createObjectGraph({ native, capabilities: createCapabilities() });
  return { graph, rpcs, state, deferReview };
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
    const { graph, rpcs } = makeWorkspaceOpsHarness(undefined, true);
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "changes", kind: "diff", title: "Changes", order: 0 },
      activate: true,
      layoutMode: "split",
    });
    const reviewed = async () => {
      await graph.dispatcher.dispatch({ kind: "review.read" });
      return graph.getState().review?.id ?? "";
    };
    await graph.dispatcher.dispatch({ kind: "git.status", projectId: "proj-1" });
    const initialStatus = graph.getState().gitStatus;
    expect(initialStatus).not.toBeNull();
    expect(initialStatus).toMatchObject({
      isGitRepo: true,
      files: [expect.objectContaining({ unstagedCode: "M" })],
    });

    await graph.dispatcher.dispatch({
      kind: "git.stageUnstage",
      reviewId: await reviewed(),
      projectId: "proj-1",
      paths: ["src/app.ts"],
      stage: true,
    });
    expect(graph.getState().gitStatus?.files[0]?.stagedCode).toBe("M");
    expect(rpcs.some((r) => r.op === ClefOp.PROJECT_DIFF)).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "git.stageUnstage",
      reviewId: await reviewed(),
      projectId: "proj-1",
      paths: ["src/app.ts"],
      stage: false,
    });
    expect(graph.getState().gitStatus?.files[0]?.unstagedCode).toBe("M");

    await graph.dispatcher.dispatch({
      kind: "git.discard",
      reviewId: await reviewed(),
      projectId: "proj-1",
      paths: ["src/app.ts"],
    });
    expect(graph.getState().gitStatus?.files).toHaveLength(0);

    await graph.dispatcher.dispatch({
      kind: "git.stageUnstage",
      reviewId: await reviewed(),
      projectId: "proj-1",
      paths: ["src/app.ts"],
      stage: true,
    });
    await graph.dispatcher.dispatch({
      kind: "git.commit",
      reviewId: await reviewed(),
      projectId: "proj-1",
      message: "feat: save app.ts",
    });
    expect(graph.getState().gitLastDetail).toContain("feat: save app.ts");
    expect(graph.getState().diffs).toHaveLength(0);
    expect(graph.getState().gitBusy).toBe(false);
    const commit = rpcs.find((r) => r.op === ClefOp.GIT_COMMIT);
    expect(
      fromBinary(GitCommitRequestSchema, commit?.payload ?? new Uint8Array()).expectedReview
    ).toBe("a".repeat(64));
    expect(rpcs.some((r) => r.op === ClefOp.GIT_LOG_AND_SYNC)).toBe(false);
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
      parseIntentAtBoundary({
        kind: "git.commit",
        reviewId: "draft",
        projectId: "proj-1",
        message: "   ",
      }).ok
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

async function scopedWorkspace(file?: NativeModules["desktop"]["file"], privateCopy = false) {
  const harness = makeWorkspaceOpsHarness(file, privateCopy);
  const { graph } = harness;
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "session.bootstrap" });
  await dispatch({
    kind: "workspaceTab.upsert",
    tab: { id: "changes", kind: "diff", title: "Changes", order: 0 },
    activate: true,
    layoutMode: "split",
  });
  const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
  const change = (source: "unstaged" | "staged") =>
    dispatch({ kind: "tool.adjust", viewKey, tabId, options: { source } });
  await change("unstaged");
  return { ...harness, dispatch, change };
}

describe("Scoped Git reads", () => {
  it("refreshes the session patch and the chosen review after a stale write, without replaying it", async () => {
    const { graph, state, dispatch, rpcs } = await scopedWorkspace(undefined, true);
    const projectId = "proj-1";
    await dispatch({ kind: "project.refreshDiff", projectId });
    await dispatch({ kind: "review.read" });
    const reviewId = graph.getState().review?.id ?? "";
    const path = "src/app.ts";
    const patch = "updated outside the current view";
    state.diffFiles[0]!.patch = patch;
    state.reviewChanged = true;
    const start = rpcs.length;
    await dispatch({ kind: "git.stageUnstage", projectId, reviewId, paths: [path], stage: true });
    const next = graph.getState();
    expect(next.gitRequest?.result).toBe("failed");
    expect(next.review?.status).toBe("ready");
    expect(next.review?.id).not.toBe(reviewId);
    expect(next.review?.files[0]?.patch).toBe(patch);
    expect(next.diffs[0]?.patch).toBe(patch);
    const writes = rpcs.slice(start);
    expect(writes.filter((r) => r.op === ClefOp.GIT_STAGE_UNSTAGE)).toHaveLength(1);
    expect(
      writes
        .filter((r) => r.op === ClefOp.PROJECT_DIFF)
        .map((r) => fromBinary(ProjectDiffRequestSchema, r.payload).source)
    ).toEqual(["", "unstaged"]);
    graph.dispose();
  });

  it("coalesces identical default updates while invalidating stale reviews before any write", async () => {
    const { graph, state, dispatch, deferReview, rpcs } = await scopedWorkspace(undefined, true);
    const refresh = () => dispatch({ kind: "project.refreshDiff", projectId: "proj-1" });
    await refresh();
    await dispatch({ kind: "review.read" });
    const before = graph.getState().review;
    expect(before?.status).toBe("ready");
    await refresh();
    expect(graph.getState().review).toBe(before);
    const held = deferReview();
    const loading = dispatch({ kind: "review.read" });
    const reply = await held;
    state.diffFiles[0]!.patch = "changed behind the current view";
    await refresh();
    reply();
    await loading;
    const invalidated = graph.getState().review;
    expect(invalidated?.status).toBe("stale");
    expect(invalidated?.revision).toBeUndefined();
    expect(invalidated?.files).toBe(before?.files);
    const write = {
      kind: "git.stageUnstage",
      projectId: "proj-1",
      reviewId: before?.id ?? "",
      paths: ["src/app.ts"],
      stage: true,
    } as const;
    await dispatch(write);
    await dispatch({ kind: "review.read" });
    await dispatch(write);
    expect(rpcs.some((r) => r.op === ClefOp.GIT_STAGE_UNSTAGE)).toBe(false);
    expect(() => parseExternalAppIntent(write)).toThrow();
    graph.dispose();
  });

  it("does not send commit or discard requests from a main checkout", async () => {
    const { graph, dispatch, rpcs } = await scopedWorkspace();
    await dispatch({ kind: "review.read" });
    const reviewId = graph.getState().review?.id ?? "";
    await dispatch({ kind: "git.commit", reviewId, projectId: "proj-1", message: "not allowed" });
    await dispatch({ kind: "git.discard", reviewId, projectId: "proj-1", paths: ["src/app.ts"] });
    expect(
      rpcs.filter((r) => r.op === ClefOp.GIT_COMMIT || r.op === ClefOp.GIT_DISCARD)
    ).toHaveLength(0);
    graph.dispose();
  });

  it("isolates late results across review sources and keeps a previous view on failed refresh", async () => {
    const { graph, dispatch, change, deferReview, state } = await scopedWorkspace();
    const held = deferReview();
    const old = dispatch({ kind: "review.read" });
    const complete = await held;
    state.diffFiles[0]!.patch = "new snapshot";
    await change("staged");
    await dispatch({ kind: "review.read" });
    expect(graph.getState().review?.files[0]?.patch).toBe("new snapshot");
    complete();
    await old;
    expect(graph.getState().review?.files[0]?.patch).toBe("new snapshot");
    state.reviewError = true;
    await dispatch({ kind: "review.read" });
    expect(graph.getState().review?.status).toBe("failed");
    expect(graph.getState().review?.files[0]?.patch).toBe("new snapshot");
    state.reviewError = false;
    state.diffFiles = [];
    await dispatch({ kind: "review.read" });
    expect(graph.getState().review).toMatchObject({ status: "ready", files: [] });
    graph.dispose();
  });

  it("fetches one file on demand and keeps repeated context expansion local", async () => {
    const { graph, dispatch, rpcs, state } = await scopedWorkspace();
    const path = "src/app.ts";
    const expand = { kind: "review.context", path, gap: 1, direction: "down" } as const;
    await dispatch({ kind: "review.read" });
    const count = rpcs.length;
    await dispatch({ ...expand, path: "unknown.txt" });
    await dispatch({ ...expand, gap: -1 });
    expect(rpcs).toHaveLength(count);
    state.reviewError = true;
    await dispatch(expand);
    expect(graph.getState().review?.context?.get(path)?.status).toBe("failed");
    state.reviewError = false;
    await dispatch(expand);
    await dispatch(expand);
    await dispatch({ ...expand, direction: "up" });
    expect(rpcs).toHaveLength(count + 2);
    expect(fromBinary(ProjectDiffRequestSchema, rpcs.at(-1)!.payload)).toMatchObject({
      contextPath: path,
      source: "unstaged",
      fullContext: true,
    });
    expect(graph.getState().review?.context?.get(path)?.edges.get(1)).toEqual({ up: 20, down: 40 });
    graph.dispose();
  });

  it("bounds visible previews, deduplicates concurrent reads, and drops replies across scopes", async () => {
    const { graph, dispatch, deferReview, rpcs, state, change } = await scopedWorkspace();
    state.diffFiles = Array.from({ length: 10 }, (_, i) => ({
      path: "media-" + i + ".png",
      added: 0,
      deleted: 0,
      patch: "Binary files differ",
    }));
    const load = (i: number) => dispatch({ kind: "review.media", path: "media-" + i + ".png" });
    await dispatch({ kind: "review.read" });
    const count = rpcs.length;
    const status = (i: number) =>
      graph.getState().review?.media?.get("media-" + i + ".png")?.status;
    const one = deferReview();
    const first = load(0);
    const releaseOne = await one;
    const two = deferReview();
    const second = load(1);
    const releaseTwo = await two;
    await load(0);
    await load(2);
    await load(99);
    expect(rpcs).toHaveLength(count + 2);
    expect(fromBinary(ProjectDiffRequestSchema, rpcs.at(-1)!.payload)).toMatchObject({
      source: "unstaged",
      previewPath: "media-1.png",
      contextPath: "",
    });
    releaseTwo();
    await second;
    expect(graph.getState().review?.media?.get("media-1.png")).toMatchObject({
      status: "ready",
      mime: "image/png",
      after: new Uint8Array([3, 4]),
    });
    await load(1);
    expect(rpcs).toHaveLength(count + 2);
    await change("staged");
    await dispatch({ kind: "review.read" });
    releaseOne();
    await first;
    expect(graph.getState().review?.media).toBeUndefined();
    state.reviewError = true;
    await load(0);
    expect(status(0)).toBe("failed");
    state.reviewError = false;
    for (let i = 0; i < 10; i += 1) await load(i);
    expect(status(0)).toBe("evicted");
    expect(status(1)).toBe("evicted");
    expect(status(2)).toBe("ready");
    await load(0);
    expect(status(0)).toBe("ready");
    graph.dispose();
  });
  it("drops expanded lines when a refresh supersedes their baseline", async () => {
    const { graph, dispatch, deferReview } = await scopedWorkspace();
    await dispatch({ kind: "review.read" });
    const held = deferReview();
    const old = dispatch({ kind: "review.context", path: "src/app.ts", gap: 0, direction: "up" });
    const complete = await held;
    await dispatch({ kind: "review.read" });
    complete();
    await old;
    expect(graph.getState().review?.status).toBe("ready");
    expect(graph.getState().review?.context).toBeUndefined();
    graph.dispose();
  });
});

describe("File tree beyond the initial listing", () => {
  it("preserves the base listing across filtered reads and drops earlier replies", async () => {
    const { graph, state, deferReview, rpcs, dispatch } = await scopedWorkspace();
    state.listTruncated = true;
    await dispatch({ kind: "files.browse" });
    const baseline = graph.getState().files;
    expect(graph.getState().fileCatalog?.truncated).toBe(true);
    const held = deferReview(ClefOp.PROJECT_LIST_FILES);
    const earlier = dispatch({ kind: "files.browse", filter: "old" });
    const complete = await held;
    state.files = [
      { name: "target.ts", path: "later/target.ts", isDir: false, size: 0n, language: ".ts" },
    ];
    await dispatch({ kind: "files.browse", filter: "target" });
    complete();
    await earlier;
    expect(graph.getState().files).toBe(baseline);
    const { search } = graph.getState().fileCatalog!;
    expect(search).toMatchObject({
      filter: "target",
      status: "ready",
      files: [{ path: "later/target.ts" }],
    });
    expect(fromBinary(ListFilesRequestSchema, rpcs.at(-1)!.payload)).toMatchObject({
      filter: "target",
      projectId: "proj-1",
      sessionId: "sess-1",
    });
    const count = rpcs.length;
    await dispatch({ kind: "files.browse", filter: "target" });
    expect(rpcs).toHaveLength(count);
    await dispatch({ kind: "files.browse", target: "mention", filter: "other" });
    expect(graph.getState().fileCatalog?.mention).toMatchObject({
      filter: "other",
      status: "ready",
    });
    expect(graph.getState().fileCatalog?.search).toBe(search);
    await dispatch({ kind: "files.browse", directory: "later" });
    expect(graph.getState().fileCatalog?.folders.get("later")?.status).toBe("ready");
    expect(graph.getState().fileCatalog?.search).toBe(search);
    graph.dispose();
  });

  it("retries failed reads, rejects unsupported peers and clears pages on refresh", async () => {
    const { graph, state, dispatch } = await scopedWorkspace();
    state.listTruncated = true;
    await dispatch({ kind: "files.browse" });
    const root = { kind: "files.browse", directory: "" } as const;
    const status = () => graph.getState().fileCatalog?.folders.get("")?.status;
    state.treeFailure = true;
    await dispatch(root);
    expect(status()).toBe("failed");
    state.treeFailure = false;
    await dispatch(root);
    expect(status()).toBe("ready");
    state.treeLegacy = true;
    await dispatch({ kind: "files.browse", filter: "target" });
    expect(graph.getState().fileCatalog?.search?.status).toBe("unsupported");
    state.listTruncated = false;
    await dispatch({ kind: "files.browse" });
    expect(status()).toBeUndefined();
    expect(graph.getState().fileCatalog?.search).toBeUndefined();
    graph.dispose();
  });
  it("accepts direct child reads or trimmed search terms but never both", () => {
    for (const input of [
      { directory: "/other" },
      { directory: "src/../x" },
      { directory: "src", filter: "app" },
      { filter: "  " },
      { directory: "src/" },
    ]) {
      expect(parseIntentAtBoundary({ kind: "files.browse", ...input }).ok).toBe(false);
    }
    expect(parseExternalAppIntent({ kind: "files.browse", directory: "src" })).toMatchObject({
      kind: "files.browse",
      directory: "src",
    });
  });
});

function copyWorkspace(saveCopy: (name: string, bytes: Uint8Array) => Promise<boolean>) {
  return scopedWorkspace({ pickDirectory: async () => null, openInHost: async () => {}, saveCopy });
}
describe("Native file copies", () => {
  it("treats a masked file as read only without losing its distinct truncation metadata", async () => {
    const save = vi.fn().mockResolvedValue(true);
    const { graph, dispatch, rpcs, state } = await copyWorkspace(save);
    state.redacted = true;
    state.fileContent = "value = '[REDACTED]'";
    const path = "src/app.ts";
    await dispatch({ kind: "project.readFile", path });
    expect(selectedFile(graph.getState())).toMatchObject({ truncated: false, redacted: true });
    const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
    const count = rpcs.length;
    await dispatch({ kind: "file.edit", viewKey, tabId, content: "replacement" });
    await dispatch({
      kind: "file.save",
      projectId: "proj-1",
      relPath: path,
      content: "replacement",
    });
    await dispatch({ kind: "file.saveCopy", path });
    await dispatch({ kind: "file.attribution" });
    expect(rpcs).toHaveLength(count);
    expect(selectedFile(graph.getState()).draft).toBeUndefined();
    expect(save).not.toHaveBeenCalled();
    graph.dispose();
  });
  it("retains a hidden explorer between previews and pins the tab while composing a note", async () => {
    const { graph, dispatch } = await scopedWorkspace();
    await dispatch({ kind: "project.readFile", path: "src/app.ts" });
    const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
    const fileNote = { comment: "Remember", text: "version", line: 1 };
    await dispatch({ kind: "tool.adjust", viewKey, tabId, options: { fileNote } });
    await dispatch({ kind: "project.readFile", path: "assets/logo.png" });
    const next = graph.getState();
    expect(next.workspaceTabs.find((tab) => tab.id === tabId)?.isPreview).toBe(false);
    expect(next.toolViews.get(tabId)?.fileNote).toEqual(fileNote);
    expect(next.toolViews.get(next.activeWorkspaceTabId)?.tree).toBeFalsy();
    graph.dispose();
  });
  it("keeps a dirty source and snapshots the visible draft once even across a cancelled chooser", async () => {
    let decline!: (saved: boolean) => void;
    const choice = new Promise<boolean>((resolve) => {
      decline = resolve;
    });
    const save = vi.fn(() => choice);
    const { graph, dispatch, rpcs } = await copyWorkspace(save);
    const path = "src/app.ts";
    await dispatch({ kind: "project.readFile", path });
    const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
    const content = "new content\r\nnot saved";
    await dispatch({ kind: "file.edit", viewKey, tabId, content });
    const task = dispatch({ kind: "file.saveCopy", path });
    await dispatch({ kind: "file.saveCopy", path });
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith("app.ts", new TextEncoder().encode(content));
    await dispatch({ kind: "file.edit", viewKey, tabId, content: "later edit" });
    decline(false);
    await task;
    expect(graph.getState().exportingFile).toBeUndefined();
    expect(selectedFile(graph.getState()).draft).toBe("later edit");
    expect(rpcs.filter((r) => r.op === ClefOp.PROJECT_WRITE_FILE)).toHaveLength(0);
    graph.dispose();
  });
  it("reads the selected asset, preserves binary bytes and retries a native error", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("Disk full")).mockResolvedValueOnce(true);
    const { graph, dispatch } = await copyWorkspace(save);
    const intent = { kind: "file.saveCopy", path: "assets/logo.png" } as const;
    await dispatch(intent);
    expect(save).toHaveBeenCalledWith("logo.png", new Uint8Array([137, 80, 78, 71]));
    expect(graph.getState().toastMessage).toContain("save a copy");
    expect(graph.getState().exportingFile).toBeUndefined();
    await dispatch(intent);
    expect(graph.getState().toastMessage).toContain("logo.png");
    expect(graph.getState().activeWorkspaceTabId).toBe("changes");
    graph.dispose();
  });
  it("drops a delayed file read after a tab switch and refuses incomplete previews", async () => {
    const save = vi.fn().mockResolvedValue(true);
    const { graph, dispatch, deferReview } = await copyWorkspace(save);
    const delayed = deferReview(ClefOp.PROJECT_READ_FILE);
    const copy = dispatch({ kind: "file.saveCopy", path: "assets/logo.png" });
    const complete = await delayed;
    await dispatch({ kind: "project.readFile", path: "src/app.ts" });
    complete();
    await copy;
    expect(save).not.toHaveBeenCalled();
    const file = selectedFile(graph.getState());
    expect(fileSnapshot({ ...file, truncated: true })).toBeUndefined();
    expect(fileSnapshot({ ...file, redacted: true })).toBeUndefined();
    expect(fileSnapshot({ ...file, isBinary: true, rawBytes: null })).toBeUndefined();
    expect(fileSnapshot({ ...file, isBinary: true, rawBytes: new Uint8Array() })).toBeUndefined();
    expect(parseIntentAtBoundary({ kind: "file.saveCopy", path: "../../secret" }).ok).toBe(false);
    graph.dispose();
  });
});

describe("Closing a modified file", () => {
  it("binds discard to a single draft and tab focus, cancels without writes and restores only disk content", async () => {
    const { dispatch, graph, rpcs } = await scopedWorkspace();
    const path = "src/app.ts";
    await dispatch({ kind: "project.readFile", path });
    const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
    const edit = (content: string) => dispatch({ kind: "file.edit", tabId, viewKey, content });
    const close = () => dispatch({ kind: "workspaceTab.close", tabId });
    const confirm = (token: string, discard = true) =>
      dispatch({ kind: "workspaceTab.resolveFileClose", token, discard });
    const state = () => graph.getState();
    await edit("A");
    await close();
    const original = state().fileClose!.token;
    await close();
    expect(state().fileClose!.token).toBe(original);
    await confirm(original, false);
    expect(state().fileClose).toBeUndefined();
    expect(selectedFile(state()).draft).toBe("A");
    await close();
    const stale = state().fileClose!.token;
    await edit("B");
    expect(state().fileClose).toBeUndefined();
    await confirm(stale);
    expect(selectedFile(state()).draft).toBe("B");
    await close();
    const moved = state().fileClose!.token;
    await dispatch({ kind: "workspaceTab.select", tabId: "changes" });
    expect(state().fileClose).toBeUndefined();
    await close();
    expect(state().activeWorkspaceTabId).toBe(tabId);
    const current = state().fileClose!.token;
    await confirm(moved);
    expect(state().fileClose!.token).toBe(current);
    await confirm(current);
    expect(state().activeWorkspaceTabId).toBe("changes");
    expect(state().documents.has(tabId)).toBe(false);
    expect(state().fileClose).toBeUndefined();
    expect(rpcs.some((r) => r.op === ClefOp.PROJECT_WRITE_FILE)).toBe(false);
    await dispatch({ kind: "workspaceTab.undoClose" });
    await vi.waitFor(() =>
      expect(selectedFile(state()).content).toBe("export const version = 1;\n")
    );
    expect(selectedFile(state()).draft).toBeUndefined();
    await confirm(current);
    expect(state().activeWorkspaceTabId).toBe(tabId);
    graph.dispose();
  });
  it("guards an unsaved comment on its own and abandons the request on panel collapse", async () => {
    const { dispatch, graph } = await scopedWorkspace();
    await dispatch({ kind: "project.readFile", path: "src/app.ts" });
    const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
    const fileNote = { comment: "Improve", text: "version", line: 1 };
    await dispatch({ kind: "tool.adjust", tabId, viewKey, options: { fileNote } });
    await dispatch({ kind: "workspaceTab.closeMany", tabIds: [tabId], viewKey });
    expect(graph.getState().activeWorkspaceTabId).toBe(tabId);
    await dispatch({ kind: "workspaceTab.close", tabId });
    const pending = graph.getState().fileClose!;
    expect(pending.note).toEqual(fileNote);
    await dispatch({ kind: "workspace.setLayoutMode", mode: "chat" });
    expect(graph.getState().fileClose).toBeUndefined();
    await dispatch({ kind: "workspaceTab.resolveFileClose", token: pending.token, discard: true });
    expect(graph.getState().toolViews.get(tabId)?.fileNote).toEqual(fileNote);
    graph.dispose();
  });
});

const textQuery = (viewKey: string, id: string) =>
  ({
    kind: "files.search",
    query: id,
    id,
    fileMask: "*.ts",
    directory: "src",
    viewKey,
  }) as const;

describe("Scoped content search", () => {
  it("serves only the last waiting query, preserves tree rows, and ignores an older dismissal", async () => {
    const { graph, dispatch, rpcs, state, deferReview } = await scopedWorkspace();
    const { sessionViewKey: key, files } = graph.getState();
    state.files = [{ name: "app.ts", path: "src/app.ts", isDir: false, size: 10n, language: "ts" }];
    const held = deferReview(ClefOp.PROJECT_LIST_FILES);
    const first = dispatch(textQuery(key, "first"));
    const finish = await held;
    const middle = dispatch(textQuery(key, "second"));
    const latest = dispatch(textQuery(key, "last"));
    await dispatch({ kind: "files.endSearch", id: "first", remember: true });
    expect(graph.getState().fileSearch?.id).toBe("last");
    finish();
    await Promise.all([first, middle, latest]);
    const sent = rpcs
      .filter((r) => r.op === ClefOp.PROJECT_LIST_FILES)
      .map((r) => fromBinary(ListFilesRequestSchema, r.payload))
      .filter((r) => r.contentQuery);
    expect(sent.map((r) => r.contentQuery?.query)).toEqual(["first", "last"]);
    expect(sent[1]).toMatchObject({
      sessionId: "sess-1",
      projectId: "proj-1",
      contentQuery: { fileMask: "*.ts" },
      relPath: "src",
    });
    expect(graph.getState().files).toBe(files);
    expect(graph.getState().fileSearch).toMatchObject({
      status: "ready",
      limited: true,
      skipped: true,
      matches: [{ line: 2, path: "src/app.ts", match: "last" }],
    });
    await dispatch({ kind: "files.endSearch", id: "last", remember: true });
    expect(graph.getState().fileSearch).toBeUndefined();
    expect(graph.getState().searchRecall).toEqual({
      queries: ["last"],
      masks: ["*.ts"],
      fileMask: "*.ts",
    });
    graph.dispose();
  });
  it("rejects stale scopes and out-of-scope results, and treats an old peer as unavailable", async () => {
    const { graph, state, dispatch, rpcs, deferReview } = await scopedWorkspace();
    const key = graph.getState().sessionViewKey;
    const before = rpcs.length;
    await dispatch(textQuery("other", "test"));
    expect(rpcs).toHaveLength(before);
    const held = deferReview(ClefOp.PROJECT_LIST_FILES);
    const pending = dispatch(textQuery(key, "awaiting"));
    const finish = await held;
    await dispatch({ kind: "files.endSearch", id: "awaiting" });
    finish();
    await pending;
    expect(graph.getState().fileSearch).toBeUndefined();
    state.files = [
      { path: "other/app.ts", name: "app.ts", isDir: false, size: 0n, language: "ts" },
    ];
    await dispatch(textQuery(key, "escaped"));
    expect(graph.getState().fileSearch).toMatchObject({ status: "failed", matches: [] });
    await dispatch({ ...textQuery(key, "badMask"), fileMask: "[" });
    expect(graph.getState().fileSearch?.status).toBe("invalidMask");
    state.treeLegacy = true;
    await dispatch(textQuery(key, "legacy"));
    expect(graph.getState().fileSearch?.status).toBe("unsupported");
    state.treeFailure = true;
    await dispatch(textQuery(key, "error"));
    expect(graph.getState().fileSearch?.status).toBe("failed");
    expect(graph.getState().searchRecall).toBeUndefined();
    graph.dispose();
  });
  it("validates a single line and opens the chosen row without replacing unsaved work", async () => {
    const intent = textQuery("session", "target");
    expect(parseExternalAppIntent(intent)).toEqual(intent);
    for (const input of [
      { query: " " },
      { query: "a\nb" },
      { query: "x".repeat(257) },
      { directory: "../other" },
      { fileMask: "*.a\0" },
      { id: "" },
    ]) {
      expect(parseIntentAtBoundary({ ...intent, ...input }).ok).toBe(false);
    }
    const { graph, dispatch } = await scopedWorkspace();
    const open = { kind: "project.readFile", path: "src/app.ts" } as const;
    await dispatch(open);
    const { activeWorkspaceTabId: tabId, sessionViewKey: viewKey } = graph.getState();
    await dispatch({ kind: "file.edit", viewKey, tabId, content: "draft\nnew line" });
    await dispatch({ ...open, line: 2 });
    expect(selectedFile(graph.getState())).toMatchObject({
      draft: "draft\nnew line",
      highlightLine: 2,
    });
    graph.dispose();
  });
});
