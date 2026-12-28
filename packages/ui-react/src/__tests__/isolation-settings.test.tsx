import { requestOwner } from "../components/portal/ThreadApproval";

import { describe, expect, it } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  Capabilities,
  ComputerUseHostStatus,
  LinkModule,
  NativeModules,
} from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  CheckAuthResponseSchema,
  ClefOp,
  FRAME_KIND,
  ImportAuthRequestSchema,
  ImportAuthResponseSchema,
  ListToolsResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxSettingsSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerDock } from "../components/ComposerDock";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";
import { ComputerUseSettingsCard } from "../components/settings/general/ComputerUseSettingsCard";
import { IsolationSettingsSection } from "../components/settings/general/SettingsGeneralSections";

function emitResponse(
  listeners: ReadonlySet<(buf: ArrayBuffer) => void>,
  reqId: string,
  payload: Uint8Array
): void {
  const ab = toArrayBuffer(
    encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
  );
  for (const cb of listeners) cb(ab);
}

function makeIsolationGraph(installed = false) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const ops: number[] = [];

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        ops.push(req.op);
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          emitResponse(
            listeners,
            req.reqId,
            toBinary(
              BootstrapResponseSchema,
              create(BootstrapResponseSchema, {
                daemonEpoch: 1n,
                daemonPublicKeyHex: "aa",
                clis: [
                  { id: "claude", name: "Claude Code", enabled: true, found: false },
                  { id: "agy", name: "Antigravity CLI", enabled: true, found: installed },
                ],
                sandbox: {
                  rootPath: "/tmp/sb",
                  activeProfileId: "default",
                  profiles: [
                    {
                      id: "default",
                      name: "Default",
                      homePath: "/tmp/sb/profiles/default/home",
                    },
                  ],
                  discovery: { allowPathScan: false, allowAuthCheck: false },
                },
              })
            )
          );
        } else if (req.op === ClefOp.SANDBOX_SET_DISCOVERY) {
          emitResponse(
            listeners,
            req.reqId,
            toBinary(
              SandboxSettingsSchema,
              create(SandboxSettingsSchema, {
                rootPath: "/tmp/sb",
                activeProfileId: "default",
                profiles: [
                  {
                    id: "default",
                    name: "Default",
                    homePath: "/tmp/sb/profiles/default/home",
                  },
                ],
                discovery: { allowPathScan: true, allowAuthCheck: true },
              })
            )
          );
        } else if (req.op === ClefOp.SANDBOX_CHECK_AUTH) {
          emitResponse(
            listeners,
            req.reqId,
            toBinary(
              CheckAuthResponseSchema,
              create(CheckAuthResponseSchema, {
                profileId: "default",
                ready: ops.filter((op) => op === ClefOp.SANDBOX_CHECK_AUTH).length > 1,
                loginHome: "/tmp/sb/profiles/default/agy",
              })
            )
          );
        } else if (req.op === ClefOp.SANDBOX_IMPORT_AUTH) {
          const importReq = decodeProtoFrame(ImportAuthRequestSchema, f);
          emitResponse(
            listeners,
            req.reqId,
            toBinary(
              ImportAuthResponseSchema,
              create(ImportAuthResponseSchema, {
                imported: true,
                profileId: importReq.profileId || "default",
                toolId: importReq.toolId,
                copiedFiles: ["keychain:gemini/antigravity"],
              })
            )
          );
        } else if (req.op === ClefOp.TOOLS_LIST) {
          emitResponse(
            listeners,
            req.reqId,
            toBinary(
              ListToolsResponseSchema,
              create(ListToolsResponseSchema, {
                tools: [
                  {
                    id: "claude",
                    name: "Claude Code",
                    installed: true,
                    binaryPath: "/usr/local/bin/claude",
                    authenticated: true,
                    loginHint: "claude auth login",
                  },
                  {
                    id: "agy",
                    name: "Antigravity CLI",
                    installed: true,
                    binaryPath: "/Users/demo/.local/bin/agy",
                    authenticated: true,
                    loginHint: "agy login",
                  },
                ],
              })
            )
          );
        }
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
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "sig-ok",
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { graph: createObjectGraph({ native, capabilities }), ops };
}

const runningHost: ComputerUseHostStatus = {
  available: true,
  running: true,
  attribution: "host",
  binaryPath: "/fixture/cua-driver",
  permissionMode: "standard",
  requiresPermissions: true,
  accessibilityGranted: true,
  screenRecordingGranted: true,
};

describe("Desktop Control readiness", () => {
  it.each([
    ["Permissions required", { accessibilityGranted: false, screenRecordingGranted: false }],
    ["Permissions required", { accessibilityGranted: false }],
    ["Permissions required", { screenRecordingGranted: false }],
    ["Ready", {}],
    [
      "Ready",
      { requiresPermissions: false, accessibilityGranted: false, screenRecordingGranted: false },
    ],
    ["Unavailable", { available: false }],
    ["Unavailable", { available: false, requiresPermissions: false, running: false }],
    ["Unavailable", { running: false }],
    ["Unavailable", { error: "Driver failed" }],
    ["Unavailable", {}, false],
    ["Off", { running: false }, false],
    ["Checking…", {}, true, true],
  ] as const)(
    "renders %s for %j with the saved policy",
    async (label, changes, enabled: boolean = true, busy: boolean = false) => {
      const { graph } = makeIsolationGraph();
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      const state = graph.getState();
      const sandbox = state.sandbox;
      if (!sandbox) throw new Error("missing sandbox policy");
      const computerUseHost = { ...runningHost, ...changes };
      const snapshot = {
        ...state,
        computerUseHost,
        computerUseBusy: busy,
        sandbox: { ...sandbox, computerUse: { ...sandbox.computerUse, enabled } },
      };
      const view = render(
        <StaveProvider graph={{ ...graph, getState: () => snapshot }}>
          <ComputerUseSettingsCard />
        </StaveProvider>
      );
      const toggle = screen.getByRole("switch", { name: "Desktop Control" });
      expect(toggle.getAttribute("aria-checked")).toBe(String(enabled));
      expect(toggle.hasAttribute("disabled")).toBe(busy);
      expect(screen.getByText(label)).toBeTruthy();
      expect(Boolean(screen.queryByText("Ready"))).toBe(label === "Ready");
      expect(Boolean(screen.queryByText("Re-check"))).toBe(
        computerUseHost.requiresPermissions || !computerUseHost.available
      );
      expect(Boolean(screen.queryByText("Open System Settings"))).toBe(
        label === "Permissions required"
      );
      view.unmount();
      graph.dispose();
    }
  );
});

describe("IsolationSettingsSection host CLI discovery and user attachment bubbles", () => {
  it("checks before handoff and uses official login without sending the draft", async () => {
    const { graph, ops } = makeIsolationGraph(true);
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const input = view.container.querySelector("textarea");
    if (!input) throw new Error("missing composer");
    fireEvent.change(input, { target: { value: "Review my edits" } });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "agy" });
    });
    const notice = await screen.findByTestId("runtime-connection");
    expect(ops).toContain(ClefOp.SANDBOX_CHECK_AUTH);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(ops).not.toContain(ClefOp.SESSION_SEND);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(notice.textContent).toContain('HOME="/tmp/sb/profiles/default/agy" agy login');
    fireEvent.click(screen.getByRole("button", { name: "Check connection again" }));
    await waitFor(() => expect(notice.isConnected).toBe(false));
    expect(ops).not.toContain(ClefOp.SANDBOX_IMPORT_AUTH);
    expect(input.value).toBe("Review my edits");
    expect(ops).not.toContain(ClefOp.SESSION_SEND);
    view.unmount();
    graph.dispose();
  });

  it("toggles host CLI discovery and syncs detected CLIs into Stave state", async () => {
    const { graph, ops } = makeIsolationGraph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const { container } = render(
      <StaveProvider graph={graph}>
        <IsolationSettingsSection />
      </StaveProvider>
    );

    const toggle = container.querySelector('button[aria-label="Local Agent CLI Discovery"]');
    expect(toggle).not.toBeNull();
    if (toggle) {
      fireEvent.click(toggle);
    }

    await waitFor(() => {
      expect(ops).toContain(ClefOp.SANDBOX_SET_DISCOVERY);
      expect(ops).toContain(ClefOp.TOOLS_LIST);
      expect(graph.getState().sandbox?.discovery.allowPathScan).toBe(true);
      expect(graph.getState().clis.find((c) => c.id === "claude")?.found).toBe(true);
      expect(graph.getState().clis.find((c) => c.id === "agy")?.path).toBe(
        "/Users/demo/.local/bin/agy"
      );
      expect(container.textContent).toContain("/usr/local/bin/claude");
      expect(container.textContent).toContain("/Users/demo/.local/bin/agy");
    });

    const importButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
      btn.textContent?.includes("Import local login")
    );
    expect(importButtons.length).toBe(1);
    const trigger = importButtons[0];
    if (!trigger) throw new Error("missing login import");
    fireEvent.click(trigger);
    expect(ops).not.toContain(ClefOp.SANDBOX_IMPORT_AUTH);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(ops).not.toContain(ClefOp.SANDBOX_IMPORT_AUTH);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId("confirm-login-import"));
    await waitFor(() => {
      expect(ops).toContain(ClefOp.SANDBOX_IMPORT_AUTH);
    });

    const otherButtons = Array.from(container.querySelectorAll("button")).filter((btn) =>
      btn.textContent?.includes("Use another account")
    );
    expect(otherButtons.length).toBeGreaterThanOrEqual(2);
    if (otherButtons[1]) {
      fireEvent.click(otherButtons[1]);
    }
    await waitFor(() => {
      expect(container.textContent).toContain('HOME="/tmp/sb/profiles/default/home" agy login');
    });

    cleanup();
    graph.dispose();
  });

  it("renders sent image attachment chips in user message bubbles", () => {
    const { graph } = makeIsolationGraph();
    const graphWithBlocks = createObjectGraph({
      native: {
        cache: {
          async get() {
            return null;
          },
          async put() {},
          async evict() {},
        },
        storage: { getString: () => null, setString() {}, remove() {} },
        hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
        link: {
          async send() {},
          onFrame: () => () => {},
        },
        secureStorage: {
          async hasKey() {
            return false;
          },
          async setSecret() {},
          async deleteSecret() {},
        },
        trust: {
          async publicKey() {
            return "00".repeat(32);
          },
          async authorize() {
            return {
              grantScope: "once",
              publicKeyHex: "00".repeat(32),
              signatureHex: "sig-ok",
              actor: "test",
            };
          },
        },
        desktop: {},
      },
      capabilities: {
        supportsNativeLiquidGlass: false,
        supportsLocalPty: false,
        supportsFilePicker: false,
        supportsP2PDirect: false,
        supportsSystemKeychain: false,
        prefersReducedTransparency: false,
        prefersReducedMotion: false,
        viewportClass: "wide",
      },
      seedBlocks: {
        s1: [
          {
            id: "u-img-1",
            sessionId: "s1",
            role: "user",
            kind: "text",
            content: "What is in this screenshot?",
            meta: { attachments: ["/Users/demo/.solir/uploads/s1/seedance25-sidebar.png"] },
            createdAt: "2026-12-11T00:00:00Z",
          },
        ],
      },
    });

    const { container } = render(
      <StaveProvider graph={graphWithBlocks}>
        <StreamBlockRow blockId="u-img-1" />
      </StaveProvider>
    );

    expect(container.textContent).toContain("seedance25-sidebar.png");
    expect(container.textContent).toContain("What is in this screenshot?");

    cleanup();
    graph.dispose();
    graphWithBlocks.dispose();
  });
});

it("scopes network decisions to the project and dispatch decisions to the active thread", () => {
  const global = {
    id: "network",
    taskId: "",
    sessionId: "",
    riskLevel: "high",
    title: "Network",
    action: "network",
    impactScope: "domain",
    channel: "desktop",
    status: "pending",
    createdAt: "",
  } as const;
  const task = { ...global, id: "dispatch", sessionId: "main" };
  const other = { ...task, id: "other", sessionId: "child" };
  const project = { ...global, projectId: "shop" };
  expect(requestOwner(global, "main", "main", "shop")).toBe(true);
  expect(requestOwner(project, "child", "main", "shop")).toBe(false);
  expect(requestOwner(project, "main", "main", "other")).toBe(false);
  expect(requestOwner(task, "main", "main", "shop")).toBe(true);
  expect(requestOwner(other, "main", "main", "shop")).toBe(false);
  expect(requestOwner(other, "child", "main", "shop")).toBe(true);
});
