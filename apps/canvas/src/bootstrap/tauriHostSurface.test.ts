import {
  approvalStatus,
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  PbApprovalStatus,
  PbExecutionEnvironment,
  RiskLevel,
  RpcRequestSchema,
  RpcResponseSchema,
  toBinary,
  type SessionSummary,
} from "@solir/protocol";
import type { LinkModule } from "@solir/native-spec";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as ui from "@solir/ui-react";
import { createObjectGraph } from "@solir/stave";
import { createDevNativeModules } from "./devNativeModules";
import { attachTauriHostSurface } from "./tauriHostSurface";
import { buildTrayStatusSnapshot } from "./trayProjection";
import { createWebViewDomHelpers } from "./webviewDomHelpers";

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

function createBootstrappedLink(bootstrapBytes: Uint8Array): LinkModule {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  return {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const item of frames) {
        if (item.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, item);
        let payload: Uint8Array = new Uint8Array();
        if (req.op === ClefOp.SESSION_BOOTSTRAP) payload = bootstrapBytes;
        const encoded = toArrayBuffer(
          encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
            reqId: req.reqId,
            ok: true,
            payload,
          })
        );
        for (const cb of listeners) cb(encoded);
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

function setup(bootstrapBytes?: Uint8Array) {
  const invoke = vi.fn<(cmd: string, args?: unknown) => Promise<undefined>>(async () => undefined);
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const baseNative = createDevNativeModules(createWebViewDomHelpers());
  let native = baseNative;
  if (bootstrapBytes) {
    native = { ...baseNative, link: createBootstrappedLink(bootstrapBytes) };
  }
  const graph = createObjectGraph({
    native,
    windowId: null,
    capabilities: {
      supportsNativeLiquidGlass: false,
      supportsLocalPty: true,
      supportsFilePicker: false,
      supportsP2PDirect: false,
      supportsSystemKeychain: false,
      prefersReducedTransparency: false,
      prefersReducedMotion: false,
      viewportClass: "wide",
    },
  });
  const detach = attachTauriHostSurface(graph);
  return {
    invoke,
    state: graph.getState,
    dispatch: graph.dispatcher.dispatch,
    dispose() {
      detach();
      graph.dispose();
    },
  };
}

function makeSession(overrides: Partial<SessionSummary> & { readonly id: string }): SessionSummary {
  return {
    title: overrides.id,
    cli: "claude",
    permissionMode: "standard",
    epoch: 1,
    lastSeq: 1,
    eventCount: 1,
    pendingApproval: false,
    updatedAt: "2026-12-30T01:00:00Z",
    ...overrides,
  };
}

function menu(action: string) {
  window.dispatchEvent(
    new CustomEvent("solir:host-event", { detail: { type: "menuAction", action } })
  );
}

function requestClose() {
  const detail = { closeWindow: false };
  window.dispatchEvent(new CustomEvent("solir:close-tab", { detail }));
  return detail.closeWindow;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("workspace menu on the main canvas", () => {
  it("prefers terminal creation and clear when the native menu targets a focused PTY", () => {
    const { state, dispose } = setup();
    try {
      const terminal = vi.spyOn(ui, "focusedTerminalCommand").mockReturnValue(true);
      menu("new-tab");
      menu("command-palette");
      expect(terminal.mock.calls).toEqual([["create"], ["clear"]]);
      expect(state().workspaceTabs).toHaveLength(0);
      expect(state().spotlightOpen).toBe(false);
      terminal.mockReturnValue(false);
      menu("command-palette");
      expect(state().spotlightOpen).toBe(true);
    } finally {
      dispose();
    }
  });

  it("routes New Tab to the launcher and closes the tab before asking to close the window", () => {
    const { state, dispose } = setup();
    try {
      menu("new-tab");
      expect(state().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab"]);
      expect(state().ptySessionsById).toEqual({});
      const active = state().activeWorkspaceTabId;
      expect(requestClose()).toBe(false);
      expect(state().workspaceTabs).toHaveLength(0);
      expect(requestClose()).toBe(true);
      menu("reopen-closed-tab");
      expect(state().activeWorkspaceTabId).toBe(active);
    } finally {
      dispose();
    }
    expect(requestClose()).toBe(false);
  });

  it("opens a single full-view launcher from chat and restores split on the next invocation", () => {
    const { state, dispose } = setup();
    try {
      menu("full-view");
      expect(state().workspaceLayoutMode).toBe("full");
      expect(state().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab"]);
      const active = state().activeWorkspaceTabId;
      menu("full-view");
      expect(state().workspaceLayoutMode).toBe("split");
      expect(state().activeWorkspaceTabId).toBe(active);
    } finally {
      dispose();
    }
  });

  it("keeps the pinned file tab, reuses review and toggles only the selected surface", async () => {
    const { state, dispatch, dispose } = setup();
    try {
      menu("toggle-files");
      expect(state().workbenchTab).toBe("files");
      const tabId = state().activeWorkspaceTabId;
      await dispatch({ kind: "workspaceTab.setPinned", tabId, pinned: true });
      menu("new-tab");
      menu("open-review");
      const active = state().activeWorkspaceTabId;
      menu("open-review");
      expect(state().workbenchTab).toBe("diff");
      expect(state().workspaceTabs).toHaveLength(3);
      menu("close-other-tabs");
      expect(state().workspaceTabs.map((tab) => tab.id)).toEqual([tabId, active]);
      menu("toggle-changes");
      expect(state().workbenchOpen).toBe(false);
      menu("toggle-files");
      expect(state().activeWorkspaceTabId).toBe(tabId);
    } finally {
      dispose();
    }
  });

  it("does not act on a tab or window beneath the command palette or a confirmation", async () => {
    const { state, dispatch, dispose } = setup();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "alertdialog");
    try {
      await dispatch({ kind: "ui.setSpotlight", open: true });
      expect(requestClose()).toBe(false);
      menu("new-tab");
      expect(state().workspaceTabs).toHaveLength(0);
      await dispatch({ kind: "ui.setSpotlight", open: false });
      menu("new-tab");
      document.body.append(dialog);
      expect(requestClose()).toBe(false);
      menu("toggle-files");
      expect(state().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab"]);
    } finally {
      dialog.remove();
      dispose();
    }
  });

  it("keeps the active session visible, filters remote/archived/side chats, and ranks recent sessions", () => {
    const { state, dispose } = setup();
    try {
      const snapshot = buildTrayStatusSnapshot({
        ...state(),
        activeSessionId: "s-oldest",
        projects: [
          {
            id: "proj-1",
            name: "Solir",
            dir: "/repo",
            branch: "main",
            coordinatorCli: "claude",
            isGitRepo: true,
            archived: false,
          },
        ],
        sessions: [
          makeSession({ id: "s-oldest", title: "Old Active", updatedAt: "2026-12-29T00:00:00Z" }),
          makeSession({
            id: "s-1",
            title: "One",
            projectId: "proj-1",
            updatedAt: "2026-12-30T01:00:00Z",
          }),
          makeSession({ id: "s-2", title: "Two", updatedAt: "2026-12-30T02:00:00Z" }),
          makeSession({ id: "s-3", title: "Three", updatedAt: "2026-12-30T03:00:00Z" }),
          makeSession({ id: "s-4", title: "Four", updatedAt: "2026-12-30T04:00:00Z" }),
          makeSession({ id: "s-5", title: "Five", updatedAt: "2026-12-30T05:00:00Z" }),
          makeSession({ id: "s-arch", archived: true, updatedAt: "2026-12-30T06:00:00Z" }),
          makeSession({ id: "s-side", sideChat: true, updatedAt: "2026-12-30T07:00:00Z" }),
          makeSession({ id: "s-ssh", sshHostId: "box-1", updatedAt: "2026-12-30T08:00:00Z" }),
          makeSession({
            id: "s-rem",
            executionEnv: "remote",
            updatedAt: "2026-12-30T09:00:00Z",
          }),
        ],
        streamingBySession: { "s-5": true },
        approvalsById: {
          "ap-1": {
            id: "ap-1",
            taskId: "t-1",
            sessionId: "s-4",
            riskLevel: "high",
            title: "Run command",
            action: "git push",
            impactScope: "repo",
            channel: "local",
            status: approvalStatus.pending,
            createdAt: "2026-12-30T05:00:00Z",
          },
        },
      });
      expect(snapshot).toEqual({
        activeRuns: 1,
        pendingApprovals: 1,
        recentSessions: [
          {
            sessionId: "s-oldest",
            title: "Old Active",
            active: true,
            running: false,
            pendingApproval: false,
          },
          { sessionId: "s-5", title: "Five", active: false, running: true, pendingApproval: false },
          {
            sessionId: "s-4",
            title: "Four",
            active: false,
            running: false,
            pendingApproval: true,
          },
          {
            sessionId: "s-3",
            title: "Three",
            active: false,
            running: false,
            pendingApproval: false,
          },
          { sessionId: "s-2", title: "Two", active: false, running: false, pendingApproval: false },
        ],
      });
    } finally {
      dispose();
    }
  });

  it("syncs update_tray on session changes, skips unchanged drafts, and routes open-approvals", async () => {
    const boot = toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        daemonEpoch: 1n,
        projects: [{ id: "proj-1", name: "Solir", dir: "/repo" }],
        sessions: [
          {
            id: "s-other",
            title: "Other",
            projectId: "proj-1",
            updatedAt: "2026-12-30T02:00:00Z",
          },
          {
            id: "s-target",
            title: "Target",
            projectId: "proj-1",
            updatedAt: "2026-12-30T01:00:00Z",
          },
          {
            id: "s-remote",
            title: "Remote",
            executionEnv: PbExecutionEnvironment.REMOTE,
            updatedAt: "2026-12-30T03:00:00Z",
          },
        ],
        approvals: [
          {
            approvalId: "ap-9",
            runId: "t-9",
            sessionId: "s-target",
            riskLevel: RiskLevel.HIGH,
            title: "Approve",
            action: "rm -rf build",
            impactScope: "local",
            channel: "local",
            status: PbApprovalStatus.PENDING,
          },
        ],
      })
    );
    const { invoke, state, dispatch, dispose } = setup(boot);
    try {
      await dispatch({ kind: "session.bootstrap" });
      const trayCalls = () => invoke.mock.calls.filter((call) => call[0] === "update_tray");
      const countAfterBootstrap = trayCalls().length;
      expect(countAfterBootstrap).toBeGreaterThanOrEqual(2);
      expect(trayCalls().at(-1)?.[1]).toEqual({
        activeRuns: 0,
        pendingApprovals: 1,
        recentSessions: [
          {
            sessionId: "s-other",
            title: "Other",
            projectName: "Solir",
            active: true,
            running: false,
            pendingApproval: false,
          },
          {
            sessionId: "s-target",
            title: "Target",
            projectName: "Solir",
            active: false,
            running: false,
            pendingApproval: true,
          },
        ],
      });
      await dispatch({ kind: "composer.seedDraft", text: "typing token", switchToChat: false });
      expect(trayCalls()).toHaveLength(countAfterBootstrap);
      await dispatch({ kind: "nav.setTab", tab: "settings" });
      expect(state().activeTab).toBe("settings");
      menu("open-approvals");
      expect(state().activeTab).toBe("chat");
      expect(state().activeSessionId).toBe("s-target");
      expect(state().activeApprovalModalId).toBe("ap-9");
    } finally {
      dispose();
    }
  });
});
