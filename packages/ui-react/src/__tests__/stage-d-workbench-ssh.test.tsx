import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  SshHostConnectRequestSchema,
  SshHostDeleteRequestSchema,
  SshHostDeleteResponseSchema,
  SshHostDisconnectRequestSchema,
  SshHostProfileSchema,
  SshHostUpsertRequestSchema,
  UpsertWorkspaceTabRequestSchema,
  WorkspaceTabsStateSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type PbWorkspaceTab,
  type SshHostProfile,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { P2PSettingsSection } from "../components/settings/SettingsGeneralSections";
import { RemoteSshSettingsCard } from "../components/settings/RemoteSshSettingsCard";
import { WorkbenchFileViewer } from "../components/workbench/WorkbenchFileViewer";
import { WorkspaceTabStrip } from "../components/workbench/WorkspaceTabStrip";

interface MutableWindowBridge {
  solirElectronBridge?: {
    desktopDelight?: {
      detachTab: (tabId: string, kind: string, title: string) => Promise<boolean>;
      restoreTab: (tabId: string) => Promise<boolean>;
    };
  };
}

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as MutableWindowBridge).solirElectronBridge;
});

const MOCK_FILE_CONTENTS: Readonly<Record<string, string>> = {
  "docs/architecture.md": "# Solir Architecture\nZero exposed TCP ports.",
  "specs/protocol.pdf": "PDF specification section 2.1",
};

function createSshProfileFromUpsert(
  input: SshHostProfile | undefined,
  nextId: string
): SshHostProfile {
  if (!input) {
    return create(SshHostProfileSchema, { id: nextId, port: 22, state: "disconnected" });
  }
  return create(SshHostProfileSchema, {
    ...input,
    id: input.id || nextId,
    port: input.port || 22,
    remoteSocketPath: input.remoteSocketPath || "~/.solir/solird.sock",
    localTunnelSocket: "",
    state: "disconnected",
    lastError: "",
    lastConnectedAt: "",
  });
}

function updateSshProfileState(
  existing: SshHostProfile | undefined,
  hostId: string,
  patch: {
    readonly state: string;
    readonly localTunnelSocket: string;
    readonly lastConnectedAt?: string;
  }
): SshHostProfile {
  if (!existing) {
    return create(SshHostProfileSchema, { id: hostId, ...patch });
  }
  return create(SshHostProfileSchema, { ...existing, ...patch });
}

function makeStageDGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const sentPrompts: string[] = [];
  const upsertedHosts: SshHostProfile[] = [];
  const sshStore = new Map<string, SshHostProfile>();
  const tabStore = new Map<string, PbWorkspaceTab>();
  let activeTabId = "";
  let nextSshSeq = 1;

  const emit = (ab: ArrayBuffer) => {
    for (const cb of listeners) cb(ab);
  };

  const respond = (reqId: string, payload: Uint8Array) => {
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
      )
    );
  };

  const rpcHandlers: Readonly<Record<number, (payload: Uint8Array) => Uint8Array>> = {
    [ClefOp.WORKSPACE_TAB_UPSERT]: (payload) => {
      const parsed = fromBinary(UpsertWorkspaceTabRequestSchema, payload);
      if (parsed.tab) {
        tabStore.set(parsed.tab.id, parsed.tab);
        if (parsed.activate || !activeTabId) activeTabId = parsed.tab.id;
      }
      return toBinary(
        WorkspaceTabsStateSchema,
        create(WorkspaceTabsStateSchema, {
          tabs: Array.from(tabStore.values()),
          activeTabId,
          layoutMode: parsed.layoutMode || "split",
        })
      );
    },
    [ClefOp.PROJECT_READ_FILE]: (payload) => {
      const parsed = fromBinary(ReadFileRequestSchema, payload);
      const content = MOCK_FILE_CONTENTS[parsed.relPath] ?? "Sample file content";
      return toBinary(
        ReadFileResponseSchema,
        create(ReadFileResponseSchema, { relPath: parsed.relPath, content })
      );
    },
    [ClefOp.SESSION_SEND]: (payload) => {
      const parsed = fromBinary(SendPromptRequestSchema, payload);
      sentPrompts.push(parsed.prompt);
      return toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, { userEventSeq: 2n })
      );
    },
    [ClefOp.REMOTE_SSH_UPSERT]: (payload) => {
      const parsed = fromBinary(SshHostUpsertRequestSchema, payload);
      const profile = createSshProfileFromUpsert(parsed.host, `ssh-${nextSshSeq++}`);
      sshStore.set(profile.id, profile);
      upsertedHosts.push(profile);
      return toBinary(SshHostProfileSchema, profile);
    },
    [ClefOp.REMOTE_SSH_CONNECT]: (payload) => {
      const parsed = fromBinary(SshHostConnectRequestSchema, payload);
      const updated = updateSshProfileState(sshStore.get(parsed.hostId), parsed.hostId, {
        state: "connected",
        localTunnelSocket: `/tmp/solir-${parsed.hostId}.sock`,
        lastConnectedAt: "2026-12-13T00:00:00Z",
      });
      sshStore.set(parsed.hostId, updated);
      return toBinary(SshHostProfileSchema, updated);
    },
    [ClefOp.REMOTE_SSH_DISCONNECT]: (payload) => {
      const parsed = fromBinary(SshHostDisconnectRequestSchema, payload);
      const updated = updateSshProfileState(sshStore.get(parsed.hostId), parsed.hostId, {
        state: "disconnected",
        localTunnelSocket: "",
      });
      sshStore.set(parsed.hostId, updated);
      return toBinary(SshHostProfileSchema, updated);
    },
    [ClefOp.REMOTE_SSH_DELETE]: (payload) => {
      const parsed = fromBinary(SshHostDeleteRequestSchema, payload);
      sshStore.delete(parsed.hostId);
      return toBinary(
        SshHostDeleteResponseSchema,
        create(SshHostDeleteResponseSchema, { hostId: parsed.hostId, deleted: true })
      );
    },
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        const handler = rpcHandlers[req.op];
        if (handler) {
          respond(req.reqId, handler(req.payload));
          continue;
        }
        respond(req.reqId, new Uint8Array());
      }
    },
    onFrame(cb) {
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
          actor: "test",
        };
      },
    },
    desktop: {},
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

  const graph = createObjectGraph({ native, capabilities });
  return { graph, sentOps, sentPrompts, upsertedHosts };
}

describe("Stage D detached workbench tabs, unified annotations, and SSH host manager", () => {
  it("detaches and restores a workbench tab in WorkspaceTabStrip and invokes desktopDelight", async () => {
    const { graph } = makeStageDGraph();
    const detachTab = vi.fn(async () => true);
    const restoreTab = vi.fn(async () => true);
    (window as unknown as MutableWindowBridge).solirElectronBridge = {
      desktopDelight: { detachTab, restoreTab },
    };

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: "tab-term-1",
        kind: "terminal",
        title: "Build Shell",
        order: 0,
        isPreview: false,
      },
      activate: true,
    });

    const view = render(
      <StaveProvider graph={graph}>
        <WorkspaceTabStrip />
      </StaveProvider>
    );

    const detachBtn = view.getByTestId("solir-workspace-detach-tab-tab-term-1");
    fireEvent.click(detachBtn);

    await waitFor(() => {
      expect(graph.getState().detachedTabIds).toContain("tab-term-1");
      expect(view.getByText("Floating")).toBeTruthy();
      expect(view.getByTestId("solir-workspace-restore-tab-tab-term-1")).toBeTruthy();
    });
    expect(detachTab).toHaveBeenCalledWith("tab-term-1", "terminal", "Build Shell");

    fireEvent.click(view.getByTestId("solir-workspace-restore-tab-tab-term-1"));

    await waitFor(() => {
      expect(graph.getState().detachedTabIds).not.toContain("tab-term-1");
      expect(view.queryByText("Floating")).toBeNull();
    });
    expect(restoreTab).toHaveBeenCalledWith("tab-term-1");
  });

  it("adds Markdown and PDF annotations in WorkbenchFileViewer and delivers them via SESSION_SEND", async () => {
    const { graph, sentOps, sentPrompts } = makeStageDGraph();

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "docs/architecture.md",
    });

    const view = render(
      <StaveProvider graph={graph}>
        <WorkbenchFileViewer />
      </StaveProvider>
    );

    const input = view.getByTestId("solir-file-annotation-input");
    fireEvent.change(input, { target: { value: "Clarify zero-port UDS invariant" } });
    fireEvent.click(view.getByTestId("solir-file-annotation-submit"));

    await waitFor(() => {
      expect(graph.getState().unifiedAnnotations).toHaveLength(1);
      expect(graph.getState().unifiedAnnotations[0]?.source).toBe("markdown");
      expect(view.getByTestId("solir-unified-annotation-tray")).toBeTruthy();
      expect(view.getByText("Clarify zero-port UDS invariant")).toBeTruthy();
    });

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "specs/protocol.pdf",
    });

    fireEvent.change(view.getByTestId("solir-file-annotation-input"), {
      target: { value: "Cross-check section 2.1 checksum" },
    });
    fireEvent.click(view.getByTestId("solir-file-annotation-submit"));

    await waitFor(() => {
      expect(graph.getState().unifiedAnnotations).toHaveLength(2);
      expect(graph.getState().unifiedAnnotations[1]?.source).toBe("pdf");
      expect(view.getByText("Cross-check section 2.1 checksum")).toBeTruthy();
    });

    fireEvent.click(view.getByText("Send Annotations to Agent"));

    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.SESSION_SEND);
      expect(graph.getState().unifiedAnnotations).toHaveLength(0);
      expect(view.queryByTestId("solir-unified-annotation-tray")).toBeNull();
    });
    expect(sentPrompts[0]).toContain("Clarify zero-port UDS invariant");
    expect(sentPrompts[0]).toContain("Cross-check section 2.1 checksum");
  });

  it("creates a strict-known-hosts FIDO SSH profile, connects, disconnects, and deletes it", async () => {
    const { graph, sentOps, upsertedHosts } = makeStageDGraph();

    const view = render(
      <StaveProvider graph={graph}>
        <P2PSettingsSection />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-remote-ssh-card")).toBeTruthy();
    expect(view.getByTestId("solir-ssh-strict-badge")).toBeTruthy();
    expect(view.getByTestId("solir-ssh-empty")).toBeTruthy();

    fireEvent.change(view.getByTestId("solir-ssh-name-input"), {
      target: { value: "build-box" },
    });
    fireEvent.change(view.getByTestId("solir-ssh-host-input"), {
      target: { value: "10.0.0.8" },
    });
    fireEvent.change(view.getByTestId("solir-ssh-user-input"), {
      target: { value: "ops" },
    });
    fireEvent.change(view.getByTestId("solir-ssh-identity-input"), {
      target: { value: "~/.ssh/id_ed25519_sk" },
    });
    fireEvent.change(view.getByTestId("solir-ssh-known-hosts-input"), {
      target: { value: "~/.ssh/known_hosts" },
    });
    fireEvent.click(view.getByTestId("solir-ssh-fido-toggle"));
    fireEvent.click(view.getByTestId("solir-ssh-add-submit"));

    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.REMOTE_SSH_UPSERT);
      expect(view.getByTestId("solir-ssh-host-ssh-1")).toBeTruthy();
      expect(view.getByText("ops@10.0.0.8:22")).toBeTruthy();
      expect(view.getByTestId("solir-ssh-fido-badge-ssh-1")).toBeTruthy();
    });
    expect(upsertedHosts[0]?.strictKnownHosts).toBe(true);
    expect(upsertedHosts[0]?.fidoResidentAuth).toBe(true);

    fireEvent.click(view.getByTestId("solir-ssh-connect-ssh-1"));
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.REMOTE_SSH_CONNECT);
      expect(view.getByTestId("solir-ssh-disconnect-ssh-1")).toBeTruthy();
      expect(view.getByText("connected")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-ssh-disconnect-ssh-1"));
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.REMOTE_SSH_DISCONNECT);
      expect(view.getByTestId("solir-ssh-connect-ssh-1")).toBeTruthy();
      expect(view.getByText("disconnected")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-ssh-delete-ssh-1"));
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.REMOTE_SSH_DELETE);
      expect(view.queryByTestId("solir-ssh-host-ssh-1")).toBeNull();
      expect(view.getByTestId("solir-ssh-empty")).toBeTruthy();
    });

    view.unmount();

    const standalone = render(
      <StaveProvider graph={graph}>
        <RemoteSshSettingsCard />
      </StaveProvider>
    );
    expect(standalone.getByTestId("solir-ssh-empty")).toBeTruthy();
  });
});
