import { ComposerDock } from "../components/ComposerDock";
import { TooltipProvider } from "../components/ui/tooltip";
import { SendPromptRequestSchema } from "@solir/protocol";
import { PullRequestTab } from "../components/workbench/review/PullRequestTab";
import { selectedFile } from "@solir/stave";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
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
  GitHubReviewSchema,
  GitHubReviewRequestSchema,
  GitHubPullRequestStatusResponseSchema,
  GitLogAndSyncRequestSchema,
  GitLogAndSyncResponseSchema,
  GitStageUnstageRequestSchema,
  GitStashRequestSchema,
  GitStashResponseSchema,
  GitStatusResponseSchema,
  ListFilesResponseSchema,
  ListFilesRequestSchema,
  TerminalSourcesResponseSchema,
  PortsKillRequestSchema,
  PortsKillResponseSchema,
  PortsListResponseSchema,
  ProjectConfigResponseSchema,
  ProjectConfigRunScriptRequestSchema,
  ProjectConfigRunScriptResponseSchema,
  ProjectCreateDirRequestSchema,
  ProjectDeletePathRequestSchema,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  ProjectPathMutationResponseSchema,
  ProjectRenamePathRequestSchema,
  OfficeDocumentSchema,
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
  type StreamBlock,
} from "@solir/protocol";
import { createObjectGraph, type BrowserSlotBridge } from "@solir/stave";
import { parseDelimitedGrid } from "../primitives/csvParser";
import { StaveProvider } from "../primitives/StaveContext";
import { ResourceTab } from "../components/conversation/ConversationResources";
import { RecentOutputs } from "../components/conversation/SummaryActivity";
import { PortsPanel } from "../components/workbench/PortsPanel";
import { ProjectScriptsBar } from "../components/workbench/ProjectScriptsBar";
import { RichDiffView } from "../components/workbench/RichDiffView";
import { WorkbenchFileViewer } from "../components/workbench/WorkbenchFileViewer";
import { WorkbenchTabBody } from "../components/workbench/WorkbenchTabBody";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

interface MockFileEntry {
  document?: import("@solir/protocol").OfficeDocument;
  content: string;
  revision: string;
  mediaType: string;
  isBinary: boolean;
  rawBytes: Uint8Array;
}

function makeWave2BHarness(outputs?: readonly StreamBlock[]) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentReqs: RpcRequest[] = [];
  const browserOpens: string[] = [];

  const fileStore = new Map<string, MockFileEntry>([
    [
      "data/budget.xlsx",
      {
        content: "",
        revision: "budget-r1",
        mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        isBinary: true,
        rawBytes: new Uint8Array(),
        document: create(OfficeDocumentSchema, {
          spreadsheet: true,
          sections: [
            {
              name: "Budget",
              values: [
                { row: 0, column: 0, text: "Travel" },
                { row: 0, column: 1, text: "=B4", locked: true, style: "formula" },
              ],
            },
          ],
        }),
      },
    ],
    [
      "src/app.ts",
      {
        content: "export const greeting = 'hello';\n",
        revision: "rev-1",
        mediaType: "text/typescript",
        isBinary: false,
        rawBytes: new Uint8Array(),
      },
    ],
    [
      "docs/guide.md",
      {
        content: "# Guide\n\n```mermaid\ngraph TD\n  A --> B\n```\n",
        revision: "rev-md-1",
        mediaType: "text/markdown",
        isBinary: false,
        rawBytes: new Uint8Array(),
      },
    ],
    [
      "data/metrics.csv",
      {
        content: 'name,notes\nalpha,"hello, world"\nbeta,"line ""quoted"""\n',
        revision: "rev-csv-1",
        mediaType: "text/csv",
        isBinary: false,
        rawBytes: new Uint8Array(),
      },
    ],
    [
      "specs/manual.pdf",
      {
        content: "Manual section 1",
        revision: "rev-pdf-1",
        mediaType: "application/pdf",
        isBinary: true,
        rawBytes: new Uint8Array([37, 80, 68, 70]),
      },
    ],
  ]);

  let gitBranch = "feat/wave2b";
  let gitStaged = false;
  let scriptTrusted = false;
  let hasPr = false;
  let prTitle = "";
  let forceConflictNextWrite = false;
  let openPorts = [
    {
      port: 3000,
      address: "127.0.0.1:3000",
      pid: 4201,
      command: "vite",
      cwd: "/tmp/proj",
      projectId: "proj-1",
      url: "http://127.0.0.1:3000",
      ownedBySolir: false,
    },
    {
      port: 9001,
      address: "127.0.0.1:9001",
      pid: 4202,
      command: "solird-proxy",
      cwd: "/tmp/proj",
      projectId: "proj-1",
      url: "http://127.0.0.1:9001",
      ownedBySolir: true,
    },
  ];

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const respondOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const respondErr = (reqId: string, code: StatusCode, reason: string, detail: string) => {
    emit(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId,
        ok: false,
        error: { code, reason, detail, i18nKey: "err.conflict" },
      })
    );
  };

  const buildGitStatusBytes = () => {
    let stagedCode = "";
    let unstagedCode = "M";
    if (gitStaged) {
      stagedCode = "M";
      unstagedCode = "";
    }
    return toBinary(
      GitStatusResponseSchema,
      create(GitStatusResponseSchema, {
        isGitRepo: true,
        branch: gitBranch,
        upstream: `origin/${gitBranch}`,
        ahead: 2,
        behind: 1,
        headSha: "abcdef1234",
        stashCount: 1,
        files: [
          {
            path: "src/app.ts",
            stagedCode,
            unstagedCode,
            untracked: false,
            conflicted: false,
            additions: 2,
            deletions: 1,
          },
        ],
      })
    );
  };

  const buildPrStatusBytes = () => {
    if (!hasPr) {
      return toBinary(
        GitHubPullRequestStatusResponseSchema,
        create(GitHubPullRequestStatusResponseSchema, {
          ghAvailable: true,
          hasPr: false,
          headBranch: gitBranch,
          baseBranch: "main",
        })
      );
    }
    return toBinary(
      GitHubPullRequestStatusResponseSchema,
      create(GitHubPullRequestStatusResponseSchema, {
        ghAvailable: true,
        hasPr: true,
        number: 142,
        title: prTitle || "Wave 2B Workbench",
        state: "OPEN",
        url: "https://github.com/solir/solir/pull/142",
        headBranch: gitBranch,
        baseBranch: "main",
        mergeable: "MERGEABLE",
        reviewDecision: "APPROVED",
        isDraft: false,
        checks: [
          { name: "vitest", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "" },
          { name: "lint-gate", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "" },
        ],
      })
    );
  };

  const rpcHandlers: Readonly<Record<number, (req: RpcRequest) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (req) => {
      respondOk(
        req.reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [
              {
                id: "proj-1",
                name: "Solir",
                dir: "/tmp/proj",
                branch: gitBranch,
                coordinatorTool: "claude",
                isGitRepo: true,
                mainSessionId: "sess-1",
              },
            ],
            sessions: [
              { id: "sess-1", projectId: "proj-1", title: "Wave 2B", toolId: "claude" },
              {
                id: "sess-edit",
                projectId: "proj-1",
                title: "Edit",
                toolId: "claude",
                worktreeMode: "worktree",
                worktreePath: "/tmp/isolated",
                branch: "isolated",
                baselineRevision: "3".repeat(64),
              },
            ],
          })
        )
      );
    },
    [ClefOp.TERMINAL_SOURCES]: (req) =>
      respondOk(
        req.reqId,
        toBinary(
          TerminalSourcesResponseSchema,
          create(TerminalSourcesResponseSchema, {
            roots: [
              {
                key: "1".repeat(64),
                name: "Current",
                cwd: "/tmp/isolated",
                sessionId: "sess-edit",
              },
              { key: "2".repeat(64), name: "Library", cwd: "/tmp/library", sessionId: "other" },
              { key: "3".repeat(64), name: "Removed", cwd: "/tmp/removed", sessionId: "removed" },
            ],
          })
        )
      ),
    [ClefOp.PROJECT_LIST_FILES]: (req) => {
      const input = fromBinary(ListFilesRequestSchema, req.payload);
      if (input.directChildren) {
        let items = [{ name: "src", path: "src", isDir: true }];
        if (input.relPath === "src") items = [{ name: "app.ts", path: "src/app.ts", isDir: false }];
        return respondOk(
          req.reqId,
          toBinary(
            ListFilesResponseSchema,
            create(ListFilesResponseSchema, { files: items, scoped: true, rootKey: input.rootKey })
          )
        );
      }
      const files = [...fileStore.keys()].map((p) => ({
        path: p,
        name: p.split("/").pop() ?? p,
        isDir: false,
        size: 128n,
        language: "",
      }));
      respondOk(
        req.reqId,
        toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, { files }))
      );
    },
    [ClefOp.PROJECT_READ_FILE]: (req) => {
      const parsed = fromBinary(ReadFileRequestSchema, req.payload);
      const entry = fileStore.get(parsed.relPath) ?? {
        content: "",
        revision: "rev-0",
        mediaType: "text/plain",
        isBinary: false,
        rawBytes: new Uint8Array(),
      };
      respondOk(
        req.reqId,
        toBinary(
          ReadFileResponseSchema,
          create(ReadFileResponseSchema, {
            relPath: parsed.relPath,
            rootKey: parsed.rootKey,
            content: (parsed.rootKey && "linkedContents") || entry.content,
            revision: entry.revision,
            mediaType: entry.mediaType,
            isBinary: entry.isBinary,
            rawBytes: entry.rawBytes,
            ...(parsed.includeDocument && { document: entry.document }),
          })
        )
      );
    },
    [ClefOp.PROJECT_WRITE_FILE]: (req) => {
      const parsed = fromBinary(WriteFileRequestSchema, req.payload);
      const entry = fileStore.get(parsed.relPath);
      const revisionMismatch = Boolean(
        entry && parsed.expectedRevision && entry.revision !== parsed.expectedRevision
      );
      if (forceConflictNextWrite || revisionMismatch) {
        forceConflictNextWrite = false;
        respondErr(req.reqId, StatusCode.ABORTED, "REVISION_CONFLICT", "disk revision rev-99");
        return;
      }
      const nextRev = "rev-2";
      fileStore.set(parsed.relPath, {
        content: parsed.content,
        revision: nextRev,
        mediaType: entry?.mediaType ?? "text/plain",
        isBinary: false,
        rawBytes: new Uint8Array(),
      });
      respondOk(
        req.reqId,
        toBinary(WriteFileResponseSchema, create(WriteFileResponseSchema, { revision: nextRev }))
      );
    },
    [ClefOp.PROJECT_CREATE_DIR]: (req) => {
      const parsed = fromBinary(ProjectCreateDirRequestSchema, req.payload);
      respondOk(
        req.reqId,
        toBinary(
          ProjectPathMutationResponseSchema,
          create(ProjectPathMutationResponseSchema, { ok: true, relPath: parsed.relPath })
        )
      );
    },
    [ClefOp.PROJECT_RENAME_PATH]: (req) => {
      const parsed = fromBinary(ProjectRenamePathRequestSchema, req.payload);
      const existing = fileStore.get(parsed.oldPath);
      if (existing) {
        fileStore.delete(parsed.oldPath);
        fileStore.set(parsed.newPath, existing);
      }
      respondOk(
        req.reqId,
        toBinary(
          ProjectPathMutationResponseSchema,
          create(ProjectPathMutationResponseSchema, { ok: true, relPath: parsed.newPath })
        )
      );
    },
    [ClefOp.PROJECT_DELETE_PATH]: (req) => {
      const parsed = fromBinary(ProjectDeletePathRequestSchema, req.payload);
      fileStore.delete(parsed.relPath);
      respondOk(
        req.reqId,
        toBinary(
          ProjectPathMutationResponseSchema,
          create(ProjectPathMutationResponseSchema, { ok: true, relPath: parsed.relPath })
        )
      );
    },
    [ClefOp.PROJECT_DIFF]: (req) => {
      const request = fromBinary(ProjectDiffRequestSchema, req.payload);
      if (request.snapshotPath)
        return respondOk(
          req.reqId,
          toBinary(
            ProjectDiffResponseSchema,
            create(ProjectDiffResponseSchema, {
              projectId: "proj-1",
              source: request.source,
              rootKey: request.rootKey,
              commitSha: request.commitSha,
              turnId: request.turnId,
              snapshot: { relPath: "src/app.ts", content: "savedOutput" },
            })
          )
        );
      respondOk(
        req.reqId,
        toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: "proj-1",
            source: request.source,
            rootKey: request.rootKey.replaceAll("3", "1"),
            commitSha: request.commitSha,
            files: [
              {
                path: "src/app.ts",
                added: 2,
                deleted: 1,
                patch:
                  "@@ -1,2 +1,3 @@\n-export const greeting = 'old';\n+export const greeting = 'new';\n+export const version = 2;\n export const ok = true;",
              },
            ],
          })
        )
      );
    },
    [ClefOp.GIT_STATUS]: (req) => respondOk(req.reqId, buildGitStatusBytes()),
    [ClefOp.GIT_STAGE_UNSTAGE]: (req) => {
      gitStaged = fromBinary(GitStageUnstageRequestSchema, req.payload).stage;
      respondOk(req.reqId, buildGitStatusBytes());
    },
    [ClefOp.GIT_DISCARD]: (req) => {
      fromBinary(GitDiscardRequestSchema, req.payload);
      respondOk(req.reqId, buildGitStatusBytes());
    },
    [ClefOp.GIT_COMMIT]: (req) => {
      const parsed = fromBinary(GitCommitRequestSchema, req.payload);
      respondOk(
        req.reqId,
        toBinary(
          GitCommitResponseSchema,
          create(GitCommitResponseSchema, { commitSha: "1234abc", summary: parsed.message })
        )
      );
    },
    [ClefOp.GIT_BRANCHES]: (req) => {
      const parsed = fromBinary(GitBranchesRequestSchema, req.payload);
      if ((parsed.action === "create" || parsed.action === "checkout") && parsed.branchName) {
        gitBranch = parsed.branchName;
      }
      respondOk(
        req.reqId,
        toBinary(
          GitBranchesResponseSchema,
          create(GitBranchesResponseSchema, {
            currentBranch: gitBranch,
            branches: [
              {
                name: gitBranch,
                current: true,
                upstream: "",
                headSha: "abc",
                merged: true,
                unmergedCommits: 0,
              },
              {
                name: "main",
                current: false,
                upstream: "origin/main",
                headSha: "def",
                merged: true,
                unmergedCommits: 0,
              },
            ],
            detail: parsed.action,
          })
        )
      );
    },
    [ClefOp.GIT_STASH]: (req) => {
      fromBinary(GitStashRequestSchema, req.payload);
      respondOk(
        req.reqId,
        toBinary(
          GitStashResponseSchema,
          create(GitStashResponseSchema, { entries: [], detail: "stashed" })
        )
      );
    },
    [ClefOp.GIT_LOG_AND_SYNC]: (req) => {
      const parsed = fromBinary(GitLogAndSyncRequestSchema, req.payload);
      respondOk(
        req.reqId,
        toBinary(
          GitLogAndSyncResponseSchema,
          create(GitLogAndSyncResponseSchema, {
            rootKey: parsed.rootKey,
            commits: [
              {
                sha: "a".repeat(40),
                subject: "A traced commit",
                author: "Jo",
                shortSha: "aaaaaaa",
              },
            ],
            sourceUrl: "https://github.com/team/app/blob/" + "a".repeat(40) + "/src/app.ts",
            detail: `${parsed.action} complete`,
          })
        )
      );
    },
    [ClefOp.PROJECT_CONFIG_GET]: (req) => {
      respondOk(
        req.reqId,
        toBinary(
          ProjectConfigResponseSchema,
          create(ProjectConfigResponseSchema, {
            projectId: "proj-1",
            configPath: "solir.yaml",
            found: true,
            setupScripts: [
              {
                name: "bootstrap",
                command: "pnpm install",
                phase: "setup",
                contentSha256: "sha-1",
                trusted: scriptTrusted,
              },
            ],
            archiveScripts: [],
            namedScripts: [
              {
                name: "test",
                command: "pnpm test",
                phase: "scripts",
                contentSha256: "sha-2",
                trusted: true,
              },
            ],
            declaredPorts: [3000],
          })
        )
      );
    },
    [ClefOp.PROJECT_CONFIG_RUN_SCRIPT]: (req) => {
      const parsed = fromBinary(ProjectConfigRunScriptRequestSchema, req.payload);
      if (!scriptTrusted && !parsed.approveTrust && parsed.scriptName === "bootstrap") {
        respondOk(
          req.reqId,
          toBinary(
            ProjectConfigRunScriptResponseSchema,
            create(ProjectConfigRunScriptResponseSchema, {
              scriptName: parsed.scriptName,
              exitCode: 0,
              blockedUntrusted: true,
              durationMs: 0n,
            })
          )
        );
        return;
      }
      if (parsed.approveTrust) scriptTrusted = true;
      respondOk(
        req.reqId,
        toBinary(
          ProjectConfigRunScriptResponseSchema,
          create(ProjectConfigRunScriptResponseSchema, {
            scriptName: parsed.scriptName,
            exitCode: 0,
            stdout: "bootstrap ready\n",
            stderr: "",
            blockedUntrusted: false,
            durationMs: 42n,
          })
        )
      );
    },
    [ClefOp.PORTS_LIST]: (req) => {
      respondOk(
        req.reqId,
        toBinary(PortsListResponseSchema, create(PortsListResponseSchema, { ports: openPorts }))
      );
    },
    [ClefOp.PORTS_KILL]: (req) => {
      const parsed = fromBinary(PortsKillRequestSchema, req.payload);
      openPorts = openPorts.filter((p) => p.pid !== parsed.pid);
      respondOk(
        req.reqId,
        toBinary(
          PortsKillResponseSchema,
          create(PortsKillResponseSchema, { killed: true, pid: parsed.pid, detail: "stopped" })
        )
      );
    },
    [ClefOp.GITHUB_PR_REVIEW]: (req) => {
      const input = fromBinary(GitHubReviewRequestSchema, req.payload);
      let path = "latest.md";
      if (input.commitSha) path = "previous.md";
      respondOk(
        req.reqId,
        toBinary(
          GitHubReviewSchema,
          create(GitHubReviewSchema, {
            revision: "b".repeat(64),
            commitSha: input.commitSha,
            head: "b".repeat(40),
            repository: "example/app",
            filesLoaded: true,
            files: [{ path, patch: "@@ -1 +1 @@\n-old\n+new", additions: 1, deletions: 1 }],
            status: {
              title: "Review revision",
              number: 7,
              hasPr: true,
              state: "OPEN",
              url: "https://github.com/example/app/pull/7",
            },
            commits: [
              { sha: "a".repeat(40), title: "Record version", parentSha: "d".repeat(40) },
              { sha: "b".repeat(40), title: "Missing parent" },
            ],
          })
        )
      );
    },
    [ClefOp.GITHUB_PR_STATUS]: (req) => respondOk(req.reqId, buildPrStatusBytes()),
    [ClefOp.GITHUB_PR_CREATE]: (req) => {
      const parsed = fromBinary(GitHubPullRequestCreateRequestSchema, req.payload);
      hasPr = true;
      prTitle = parsed.title;
      respondOk(req.reqId, buildPrStatusBytes());
    },
  };

  const link: LinkModule = {
    async send(buf: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(buf));
      for (const frame of frames) {
        if (frame.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, frame);
        sentReqs.push(req);
        const handler = rpcHandlers[req.op];
        if (handler) {
          handler(req);
          continue;
        }
        respondOk(req.reqId, new Uint8Array());
      }
    },
    onFrame: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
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
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const browserBridge: BrowserSlotBridge = {
    async invoke(req) {
      if (req.op === "openTab") {
        const nextUrl = String(req.url ?? "about:blank");
        browserOpens.push(nextUrl);
        return {
          ok: true,
          tab: {
            tabId: String(req.tabId ?? "btab-1"),
            mode: "preview",
            url: nextUrl,
            title: "Preview",
            partition: "solir-preview-1",
            canGoBack: false,
            canGoForward: false,
            isLoading: false,
            suspended: false,
            agentActive: false,
          },
        };
      }
      return { ok: true };
    },
    onEvent: () => () => {},
  };

  const graph = createObjectGraph({
    native: { ...native, desktop: { browser: browserBridge } },
    ...(outputs && { seedBlocks: { "sess-edit": outputs } }),
    capabilities,
  });
  const bootstrapProject = async () => {
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-1" });
  };

  return {
    graph,
    sentReqs,
    browserOpens,
    bootstrapProject,
    setForceConflictNextWrite: (flag: boolean) => {
      forceConflictNextWrite = flag;
    },
    setHasPr: (flag: boolean) => {
      hasPr = flag;
    },
  };
}

describe("Wave 2B Workbench UI", () => {
  it.each(["outputs", "recent"])(
    "opens the saved version of a repeated path from %s",
    async (entry) => {
      const changes = ["first-turn", "final-turn"].map((id, index): StreamBlock => ({
        kind: "diff",
        role: "assistant",
        sessionId: "sess-edit",
        id,
        content: "patch",
        createdAt: "2026-12-24T00:00:00Z",
        meta: { eventSeq: index + 1, turnId: id, filePath: "src/app.ts" },
      }));
      const h = makeWave2BHarness(changes);
      await h.bootstrapProject();
      await h.graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-edit" });
      const view = render(
        <StaveProvider graph={h.graph}>
          {entry === "outputs" && <ResourceTab group="outputs" />}
          {entry === "recent" && <RecentOutputs />}
        </StaveProvider>
      );
      fireEvent.click(view.getByText("app.ts"));
      const state = h.graph.getState();
      const tab = state.workspaceTabs.find((item) => item.id === state.activeWorkspaceTabId);
      expect(tab).toMatchObject({
        kind: "files",
        targetId: "src/app.ts",
        turn: { id: "final-turn", side: "after", sessionId: "sess-edit" },
      });
      if (!tab) throw new Error("Output tab missing");
      view.rerender(
        <StaveProvider graph={h.graph}>
          <WorkbenchTabBody tab={tab} />
        </StaveProvider>
      );
      expect(await view.findByText("savedOutput")).toBeTruthy();
      expect(h.sentReqs.some((req) => req.op === ClefOp.PROJECT_READ_FILE)).toBe(false);
      h.graph.dispose();
    }
  );

  it("parses RFC 4180 CSV/TSV with quoted commas, escaped quotes, and multiline cells", () => {
    const grid = parseDelimitedGrid('colA,colB\n"a,b","c""d"\n"line1\nline2",plain\n');
    expect(grid.headers).toEqual(["colA", "colB"]);
    expect(grid.totalRows).toBe(2);
    expect(grid.rows[0]).toEqual(["a,b", 'c"d']);
    expect(grid.rows[1]).toEqual(["line1\nline2", "plain"]);
  });

  it("edits and saves via CodeMirror with expectedRevision, shows conflict banner + Reload, and runs tree ops", async () => {
    const h = makeWave2BHarness();
    await h.bootstrapProject();
    await h.graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-edit" });
    await h.graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/app.ts",
    });

    const view = render(
      <StaveProvider graph={h.graph}>
        <WorkbenchFileViewer />
      </StaveProvider>
    );

    const editorHost = await view.findByTestId("solir-code-viewer-content");
    await waitFor(() =>
      expect(editorHost.textContent).toContain("export const greeting = 'hello';")
    );

    const cmView = EditorView.findFromDOM(editorHost);
    expect(cmView).not.toBeNull();
    cmView?.dispatch({
      changes: {
        from: 0,
        to: cmView.state.doc.length,
        insert: "export const greeting = 'updated';\n",
      },
    });

    await waitFor(() => {
      expect(view.getByTestId("solir-file-dirty-badge")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-file-save-btn"));
    await waitFor(() => {
      expect(selectedFile(h.graph.getState()).revision).toBe("rev-2");
      expect(view.queryByTestId("solir-file-dirty-badge")).toBeNull();
    });

    const writeReq = h.sentReqs.find((r) => r.op === ClefOp.PROJECT_WRITE_FILE);
    expect(writeReq).toBeTruthy();
    if (writeReq) {
      const decoded = fromBinary(WriteFileRequestSchema, writeReq.payload);
      expect(decoded.expectedRevision).toBe("rev-1");
      expect(decoded.content).toContain("updated");
    }

    h.setForceConflictNextWrite(true);
    cmView?.dispatch({
      changes: {
        from: 0,
        to: cmView.state.doc.length,
        insert: "export const greeting = 'conflict';\n",
      },
    });
    await waitFor(() => {
      expect(view.getByTestId("solir-file-dirty-badge")).toBeTruthy();
    });
    fireEvent.click(view.getByTestId("solir-file-save-btn"));

    await waitFor(() => {
      expect(view.getByTestId("solir-file-conflict-banner")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-file-reload-btn"));
    await waitFor(() => {
      expect(view.queryByTestId("solir-file-conflict-banner")).toBeNull();
    });

    fireEvent.click(view.getByRole("button", { name: "Workspace Files" }));
    fireEvent.click(view.getByTestId("solir-file-create-dir-btn"));
    fireEvent.change(view.getByTestId("solir-file-create-dir-input"), {
      target: { value: "src/components" },
    });
    fireEvent.click(view.getByTestId("solir-file-create-dir-submit"));
    await waitFor(() => {
      expect(h.sentReqs.some((r) => r.op === ClefOp.PROJECT_CREATE_DIR)).toBe(true);
    });

    fireEvent.click(view.getByTestId("solir-file-rename-btn"));
    fireEvent.change(view.getByTestId("solir-file-rename-input"), {
      target: { value: "src/main.ts" },
    });
    fireEvent.click(view.getByTestId("solir-file-rename-submit"));
    await waitFor(() => {
      expect(h.sentReqs.some((r) => r.op === ClefOp.PROJECT_RENAME_PATH)).toBe(true);
    });

    fireEvent.click(view.getByTestId("solir-file-delete-btn"));
    fireEvent.click(view.getByTestId("solir-file-delete-confirm"));
    await waitFor(() => {
      expect(h.sentReqs.some((r) => r.op === ClefOp.PROJECT_DELETE_PATH)).toBe(true);
    });

    h.graph.dispose();
  });

  it("toggles Preview/Source for Markdown+Mermaid and CSV and defaults PDF to Preview while preserving annotations", async () => {
    const h = makeWave2BHarness();
    await h.bootstrapProject();
    await h.graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "docs/guide.md",
    });

    const view = render(
      <StaveProvider graph={h.graph}>
        <WorkbenchFileViewer />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "Add comment" }));
    fireEvent.click(view.getByTestId("solir-file-mode-preview"));
    await waitFor(() => {
      expect(view.getByTestId("solir-markdown-preview")).toBeTruthy();
      expect(view.getByTestId("solir-mermaid-fallback").textContent).toContain("A --> B");
      expect(view.getByTestId("solir-file-annotation-bar")).toBeTruthy();
    });

    await h.graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "data/metrics.csv",
    });
    fireEvent.click(view.getByTestId("solir-file-mode-preview"));
    await waitFor(() => {
      const csvTable = view.getByTestId("solir-csv-preview");
      expect(csvTable.textContent).toContain("hello, world");
      expect(csvTable.textContent).toContain('line "quoted"');
    });

    await h.graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "specs/manual.pdf",
    });
    fireEvent.click(view.getByRole("button", { name: "Add comment" }));
    await waitFor(() => {
      expect(view.getByTestId("solir-pdf-preview")).toBeTruthy();
      expect(view.getByTestId("solir-pdf-fallback").textContent).toContain("Manual section 1");
      expect(view.getByTestId("solir-file-annotation-bar")).toBeTruthy();
    });

    h.graph.dispose();
  });

  it("keeps repository status read-only and toggles RichDiffView unified/split modes", async () => {
    const h = makeWave2BHarness();
    await h.bootstrapProject();
    await h.graph.dispatcher.dispatch({ kind: "git.status", projectId: "proj-1" });
    await h.graph.dispatcher.dispatch({ kind: "project.refreshDiff", projectId: "proj-1" });

    await h.graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "diff", kind: "diff", title: "Changes", order: 0 },
      activate: true,
      layoutMode: "split",
    });
    const view = render(
      <StaveProvider graph={h.graph}>
        <RichDiffView focusPath="removed.ts" />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-diff-card-src/app.ts")).toBeTruthy();
    expect(view.queryByTestId("solir-pr-status-card")).toBeNull();
    expect(view.queryByTestId("solir-workbench-utility-content")).toBeNull();
    const pr = view.getByRole("button", { name: "Pull Request" });
    fireEvent.click(pr);
    expect(await view.findByTestId("solir-pr-refresh-btn")).toBeTruthy();
    fireEvent.click(pr);
    expect(h.sentReqs.some((r) => r.op === ClefOp.GITHUB_PR_CREATE)).toBe(false);
    expect(view.getByTestId("solir-git-control-bar")).toBeTruthy();
    expect(view.getByTestId("solir-git-branch-trigger").textContent).toContain("feat/wave2b");
    expect(view.getByTestId("solir-git-ahead-behind")).toBeTruthy();

    fireEvent.click(view.getByTestId("solir-git-branch-trigger"));
    expect(await view.findByTestId("solir-git-file-src/app.ts")).toBeTruthy();
    expect(view.queryByTestId("solir-git-stage-src/app.ts")).toBeNull();
    expect(view.queryByTestId("solir-git-new-branch-input")).toBeNull();
    expect(view.queryByTestId("solir-git-commit-input")).toBeNull();
    expect(
      h.sentReqs.some((r) => r.op === ClefOp.GIT_STAGE_UNSTAGE || r.op === ClefOp.GIT_COMMIT)
    ).toBe(false);
    fireEvent.click(view.getByTestId("solir-git-branch-trigger"));
    fireEvent.click(view.getByRole("button", { name: "Split" }));
    await waitFor(() => {
      expect(view.container.querySelector('[data-diff-view-mode="split"]')).toBeTruthy();
    });

    const addNoteButtons = view.getAllByLabelText("Add review note on line");
    expect(addNoteButtons.length).toBeGreaterThan(0);
    fireEvent.click(addNoteButtons[0]!);
    await waitFor(() => {
      expect(view.getByTestId("solir-diff-note-composer")).toBeTruthy();
    });

    h.graph.dispose();
  });

  it("opens pull request details and shows CI badges without offering creation", async () => {
    const h = makeWave2BHarness();
    await h.bootstrapProject();
    await h.graph.dispatcher.dispatch({ kind: "githubPr.status", projectId: "proj-1" });

    const view = render(
      <StaveProvider graph={h.graph}>
        <RichDiffView />
      </StaveProvider>
    );

    const toggle = view.getByRole("button", { name: "Pull Request" });
    fireEvent.click(toggle);
    expect(view.queryByTestId("solir-pr-create-toggle")).toBeNull();
    expect(view.getByTestId("solir-pr-details")).toBeTruthy();
    h.setHasPr(true);
    fireEvent.click(view.getByTestId("solir-pr-refresh-btn"));
    await waitFor(() => {
      expect(view.getByText("#142")).toBeTruthy();
      expect(view.getByTestId("solir-pr-check-vitest")).toBeTruthy();
      expect(view.getByTestId("solir-pr-check-lint-gate")).toBeTruthy();
    });
    fireEvent.click(view.getByTestId("solir-pr-details"));
    expect(h.graph.getState().workbenchTab).toBe("pull-request");
    expect(h.sentReqs.some((r) => r.op === ClefOp.GITHUB_PR_CREATE)).toBe(false);

    h.graph.dispose();
  });

  it("handles PortsPanel open/kill (disabling Solir-owned ports) and ProjectScriptsBar trust-and-run", async () => {
    const h = makeWave2BHarness();
    await h.bootstrapProject();
    await h.graph.dispatcher.dispatch({ kind: "ports.list", projectId: "proj-1" });
    await h.graph.dispatcher.dispatch({ kind: "projectConfig.get", projectId: "proj-1" });

    const view = render(
      <StaveProvider graph={h.graph}>
        <div>
          <PortsPanel />
          <ProjectScriptsBar />
        </div>
      </StaveProvider>
    );

    const solirKillBtn = view.getByTestId("solir-port-kill-9001") as HTMLButtonElement;
    expect(solirKillBtn.disabled).toBe(true);

    fireEvent.click(view.getByTestId("solir-port-open-3000"));
    await waitFor(() => {
      expect(h.browserOpens).toContain("http://127.0.0.1:3000");
    });

    fireEvent.click(view.getByTestId("solir-port-kill-3000"));
    await waitFor(() => {
      expect(h.sentReqs.some((r) => r.op === ClefOp.PORTS_KILL)).toBe(true);
      expect(view.queryByTestId("solir-port-row-3000")).toBeNull();
    });

    fireEvent.click(view.getByTestId("solir-script-run-setup-bootstrap"));
    await waitFor(() => {
      expect(view.getByTestId("solir-script-untrusted-banner")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-script-trust-run-btn"));
    await waitFor(() => {
      const outcome = view.getByTestId("solir-script-result");
      expect(outcome.textContent).toContain("bootstrap ready");
      expect(outcome.textContent).toContain("exit 0");
    });

    const tabView = render(
      <StaveProvider graph={h.graph}>
        <WorkbenchTabBody tab={{ id: "t-1", kind: "files", title: "Files", order: 0 }} />
      </StaveProvider>
    );
    expect(tabView.getByTestId("solir-workbench-utility-strip")).toBeTruthy();
    fireEvent.click(tabView.getByTestId("solir-utility-strip-toggle"));
    await waitFor(() => {
      expect(tabView.getByTestId("solir-workbench-utility-content")).toBeTruthy();
    });

    h.graph.dispose();
  });
});

it("edits a spreadsheet through the same workbench save and sends only changed cells", async () => {
  const h = makeWave2BHarness();
  await h.bootstrapProject();
  await h.graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-edit" });
  await h.graph.dispatcher.dispatch({
    kind: "project.readFile",
    projectId: "proj-1",
    path: "data/budget.xlsx",
  });
  const view = render(
    <StaveProvider graph={h.graph}>
      <WorkbenchFileViewer />
    </StaveProvider>
  );
  const editor = await view.findByRole("textbox", { name: "Edit A1" });
  fireEvent.change(editor, { target: { value: "Meals" } });
  fireEvent.click(view.getByRole("button", { name: "B1" }));
  expect(view.getByRole("textbox", { name: "Edit B1" }).hasAttribute("readonly")).toBe(true);
  fireEvent.click(view.getByTestId("solir-file-save-btn"));
  await waitFor(() => expect(view.queryByTestId("solir-file-dirty-badge")).toBeNull());
  const sent = h.sentReqs.find((r) => r.op === ClefOp.PROJECT_WRITE_FILE);
  if (!sent) throw new Error("missing document write");
  const payload = fromBinary(WriteFileRequestSchema, sent.payload);
  expect(payload.content).toBe("");
  expect(payload.expectedRevision).toBe("budget-r1");
  expect(payload.documentEdits).toMatchObject([{ section: 0, index: 0, text: "Meals" }]);
});

it("edits table cells and undoes a column insertion before saving", async () => {
  const h = makeWave2BHarness();
  await h.bootstrapProject();
  await h.graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-edit" });
  await h.graph.dispatcher.dispatch({
    kind: "project.readFile",
    projectId: "proj-1",
    path: "data/metrics.csv",
  });
  const view = render(
    <StaveProvider graph={h.graph}>
      <WorkbenchFileViewer />
    </StaveProvider>
  );
  fireEvent.click(view.getByTestId("solir-file-mode-preview"));
  fireEvent.click(await view.findByRole("button", { name: "B2" }));
  fireEvent.change(view.getByRole("textbox", { name: "Edit B2" }), {
    target: { value: "new, note" },
  });
  fireEvent.click(view.getByRole("button", { name: "Insert column to the right" }));
  expect(view.getByRole("button", { name: "C2" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Undo" }));
  expect(view.queryByRole("button", { name: "C2" })).toBeNull();
  fireEvent.click(view.getByTestId("solir-file-save-btn"));
  await waitFor(() => expect(view.queryByTestId("solir-file-dirty-badge")).toBeNull());
  const sent = h.sentReqs.find((r) => r.op === ClefOp.PROJECT_WRITE_FILE);
  if (!sent) throw new Error("missing file write");
  expect(fromBinary(WriteFileRequestSchema, sent.payload).content).toContain('alpha,"new, note"');
});

async function openRepositoryHarness() {
  const h = makeWave2BHarness();
  await h.bootstrapProject();
  const { graph } = h;
  await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-edit" });
  await graph.dispatcher.dispatch({
    kind: "workspaceTab.upsert",
    tab: { id: "diff", kind: "diff", title: "Changes", order: 0 },
    activate: true,
    layoutMode: "split",
  });
  const view = render(
    <StaveProvider graph={graph}>
      <RichDiffView />
    </StaveProvider>
  );
  function active() {
    const state = graph.getState();
    const tab = state.workspaceTabs.find((t) => t.id === state.activeWorkspaceTabId);
    if (!tab) throw new Error("No active tab");
    view.rerender(
      <StaveProvider graph={graph}>
        <WorkbenchTabBody tab={tab} />
      </StaveProvider>
    );
    return tab;
  }
  return { ...h, view, active };
}

it("selects a commit, opens the exact version and returns to its diff", async () => {
  const { graph, view, active, sentReqs } = await openRepositoryHarness();
  try {
    fireEvent.keyDown(view.getByLabelText("Changes to review"), { key: "ArrowDown" });
    fireEvent.click(await view.findByText("Commits"));
    fireEvent.click(await view.findByText("A traced commit"));
    await waitFor(() => expect(graph.getState().review?.historical).toBe(true));
    const menu = await view.findByLabelText("File actions");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.click(await view.findByText("Before this commit"));
    await waitFor(() => expect(graph.getState().workbenchTab).toBe("files"));
    expect(active().turn).toMatchObject({ commit: true, id: "a".repeat(40), side: "before" });
    expect(await view.findByText("savedOutput")).toBeTruthy();
    const snapshot = sentReqs
      .filter((r) => r.op === ClefOp.PROJECT_DIFF)
      .map((r) => fromBinary(ProjectDiffRequestSchema, r.payload))
      .find((i) => i.snapshotPath);
    expect(snapshot).toMatchObject({ commitSha: "a".repeat(40), beforeSnapshot: true, turnId: "" });
    fireEvent.click(view.getByLabelText("Back to changes"));
    await waitFor(() => expect(graph.getState().activeWorkspaceTabId).toBe("diff"));
  } finally {
    graph.dispose();
  }
});

it("keeps matching paths distinct, rejects a different root and opens the linked file read-only", async () => {
  const { graph, view, active, sentReqs } = await openRepositoryHarness();
  try {
    fireEvent.click(view.getByLabelText("Select a repository"));
    fireEvent.click(await view.findByText("All repositories"));
    expect(await view.findByText("Couldn’t load this view")).toBeTruthy();
    const paths = view.getAllByText("src/app.ts");
    expect(paths.length).toBe(2);
    fireEvent.click(paths[1]!);
    const menu = await view.findByLabelText("File actions");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.click(await view.findByText("Open file in a tab"));
    await waitFor(() => expect(graph.getState().workbenchTab).toBe("source-tree"));
    expect(active().kind).toBe("source-tree");
    expect(await view.findByText("linkedContents")).toBeTruthy();
    expect(view.container.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe(
      "false"
    );
    fireEvent.click(view.getByRole("button", { name: "app.ts" }));
    expect(await view.findByLabelText("Search this folder")).toBeTruthy();
    expect(
      sentReqs.some((req) => req.op === ClefOp.PROJECT_WRITE_FILE || req.op === ClefOp.PTY_SPAWN)
    ).toBe(false);
  } finally {
    graph.dispose();
  }
});

it("switches a PR to its recorded commit and back without replacing the current discussion", async () => {
  const h = makeWave2BHarness();
  try {
    await h.bootstrapProject();
    const view = render(
      <StaveProvider graph={h.graph}>
        <PullRequestTab />
      </StaveProvider>
    );
    fireEvent.click(await view.findByText("Files changed"));
    expect(await view.findByTitle("latest.md")).toBeTruthy();
    fireEvent.keyDown(view.getByLabelText("PR revision"), { key: "ArrowDown" });
    fireEvent.click(await view.findByText("Commits"));
    expect(
      view.getByText("Missing parent").closest("[role=menuitem]")?.getAttribute("aria-disabled")
    ).toBe("true");
    fireEvent.click(view.getByText("Record version"));
    expect(await view.findByTitle("previous.md")).toBeTruthy();
    expect(h.graph.getState().pullRequest?.data?.files[0]?.path).toBe("latest.md");
    fireEvent.keyDown(view.getByLabelText("PR revision"), { key: "ArrowDown" });
    fireEvent.click(await view.findByText("All PR changes"));
    expect(await view.findByTitle("latest.md")).toBeTruthy();
    expect(
      h.sentReqs
        .filter((req) => req.op === ClefOp.GITHUB_PR_REVIEW)
        .map((req) => fromBinary(GitHubReviewRequestSchema, req.payload).action)
    ).toEqual(["load", "files"]);
  } finally {
    h.graph.dispose();
  }
});

it("reviews just the file list and live editor selection and invalidates changed selections", async ({
  onTestFinished,
}) => {
  for (const [name, value] of Object.entries({
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  })) {
    if (name in Range.prototype) continue;
    Object.defineProperty(Range.prototype, name, { value, configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(Range.prototype, name);
    });
  }
  const h = makeWave2BHarness();
  onTestFinished(() => h.graph.dispose());
  await h.bootstrapProject();
  const { dispatch } = h.graph.dispatcher;
  await dispatch({ kind: "session.select", sessionId: "sess-edit" });
  await dispatch({ kind: "project.readFile", projectId: "proj-1", path: "src/app.ts" });
  const view = render(
    <StaveProvider graph={h.graph}>
      <TooltipProvider>
        <WorkbenchFileViewer />
        <ComposerDock />
      </TooltipProvider>
    </StaveProvider>
  );
  const host = await view.findByTestId("solir-code-viewer-content");
  const editor = EditorView.findFromDOM(host);
  if (!editor) throw new Error("Missing editor");
  editor.dispatch({ selection: { anchor: 13, head: 21 } });
  const input = view.container.querySelector("#solir-composer-input") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "/ide" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await view.findByLabelText("Turn off IDE context")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Explain this variable" } });
  const submit = () => fireEvent.submit(input.closest("form")!);
  submit();
  const dialog = await view.findByRole("dialog");
  expect(dialog.querySelector("pre")?.textContent).toBe("greeting");
  expect(dialog.textContent).toContain("src/app.ts");
  expect(dialog.textContent).not.toContain("hello");
  editor.dispatch({ selection: { anchor: 0, head: 6 } });
  fireEvent.click(view.getByText("Send with context"));
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(h.sentReqs.some((r) => r.op === ClefOp.SESSION_SEND)).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  submit();
  fireEvent.click(await view.findByText("Send with context"));
  await waitFor(() => expect(h.sentReqs.some((r) => r.op === ClefOp.SESSION_SEND)).toBe(true));
  const req = h.sentReqs.find((r) => r.op === ClefOp.SESSION_SEND)!;
  const sent = fromBinary(SendPromptRequestSchema, req.payload);
  expect(sent.prompt).toContain("Explain this variable");
  expect(sent.prompt).toContain("export");
  expect(sent.prompt).not.toContain("greeting");
  expect(sent.prompt).not.toContain("hello");
});
