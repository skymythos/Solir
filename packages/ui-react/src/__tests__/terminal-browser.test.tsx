import { describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  PtyKillRequestSchema,
  PtyKillResponseSchema,
  PtyProfile,
  PtySpawnRequestSchema,
  PtySpawnResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, type BrowserSlotBridge } from "@solir/stave";
import { ReviewRailDrawer } from "../components/ReviewRailDrawer";
import { EmbeddedBrowserSlotView } from "../components/workbench/EmbeddedBrowserSlotView";
import { TerminalTabView } from "../components/workbench/TerminalTabView";
import { WorkbenchPanel } from "../components/workbench/WorkbenchPanel";
import { StaveProvider } from "../primitives/StaveContext";

function makeTestGraph(options: {
  readonly supportsLocalPty: boolean;
  readonly withBrowserBridge: boolean;
}) {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const killedIds: string[] = [];
  const browserRequests: Record<string, unknown>[] = [];
  const browserEvents = new Set<(ev: Record<string, unknown>) => void>();
  let ptySeq = 0;

  const emitFrame = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.PTY_SPAWN) {
          const spawnReq = fromBinary(PtySpawnRequestSchema, req.payload);
          ptySeq += 1;
          const sessionId = `pty-ui-${ptySeq}`;
          emitFrame(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
                PtySpawnResponseSchema,
                create(PtySpawnResponseSchema, {
                  session: {
                    sessionId,
                    projectId: spawnReq.projectId,
                    cwd: "/repo",
                    profile: spawnReq.profile,
                    cols: spawnReq.cols,
                    rows: spawnReq.rows,
                    running: true,
                    sandboxAutoAllow: spawnReq.profile === PtyProfile.SANDBOXED,
                    createdAtMs: BigInt(1700000000000 + ptySeq),
                  },
                })
              ),
            })
          );
        } else if (req.op === ClefOp.PTY_KILL) {
          const killReq = fromBinary(PtyKillRequestSchema, req.payload);
          killedIds.push(killReq.sessionId);
          emitFrame(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
                PtyKillResponseSchema,
                create(PtyKillResponseSchema, { sessionId: killReq.sessionId, killed: true })
              ),
            })
          );
        }
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };

  const tabs: {
    tabId: string;
    mode: "user" | "preview";
    url: string;
    title: string;
    suspended: boolean;
    agentActive: boolean;
    partition: string;
  }[] = [];

  let browserBridge: BrowserSlotBridge | null = null;
  if (options.withBrowserBridge) {
    browserBridge = {
      async invoke(req) {
        browserRequests.push(req);
        if (req.op === "openTab") {
          const tabId = String(req.tabId);
          let mode: "user" | "preview" = "user";
          if (req.mode === "preview") mode = "preview";
          let partition = "persist:solir-browser";
          if (mode === "preview") partition = `solir-preview-${tabId}`;
          tabs.push({
            tabId,
            mode,
            url: String(req.url),
            title: String(req.url),
            suspended: false,
            agentActive: false,
            partition,
          });
          return { ok: true, tabs: [...tabs], activeTabId: tabId };
        }
        if (req.op === "listChromeProfiles") {
          return {
            ok: true,
            profiles: [{ id: "Default", name: "Work Chrome", email: "ops@solir.ai" }],
          };
        }
        if (req.op === "importChromeCookies" || req.op === "importJsonCookies") {
          return {
            ok: true,
            cookieImport: { importedCount: 5, skippedCount: 0, domainsCount: 2 },
          };
        }
        return { ok: true };
      },
      onEvent(cb) {
        browserEvents.add(cb);
        return () => {
          browserEvents.delete(cb);
        };
      },
    };
  }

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
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: options.supportsLocalPty,
    supportsLocalPty: options.supportsLocalPty,
    supportsFilePicker: options.supportsLocalPty,
    supportsP2PDirect: options.supportsLocalPty,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({
    native,
    capabilities,
    ptyBridge: null,
    browserBridge,
  });

  const emitBrowserEvent = (ev: Record<string, unknown>) => {
    for (const cb of browserEvents) cb(ev);
  };

  return { graph, killedIds, browserRequests, emitBrowserEvent };
}

describe("Workbench Terminal & Embedded Browser UI", () => {
  it("gates terminal and browser tabs strictly to desktop hosts (zero mobile leakage)", () => {
    const mobile = makeTestGraph({ supportsLocalPty: false, withBrowserBridge: false });
    const mobileView = render(
      <StaveProvider graph={mobile.graph}>
        <WorkbenchPanel onClose={() => {}} />
      </StaveProvider>
    );
    expect(mobileView.queryByText("Terminal")).toBeNull();
    expect(mobileView.queryByText("Browser")).toBeNull();
    cleanup();
    mobile.graph.dispose();

    const desktop = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: true });
    const desktopView = render(
      <StaveProvider graph={desktop.graph}>
        <WorkbenchPanel onClose={() => {}} />
      </StaveProvider>
    );
    expect(desktopView.getByText("Terminal")).toBeTruthy();
    expect(desktopView.getByText("Browser")).toBeTruthy();
    cleanup();
    desktop.graph.dispose();
  });

  it("renders sandboxed & host_shell badges, keeps daemon PTY alive on unmount, and kills on explicit close", async () => {
    const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: false });
    const view = render(
      <StaveProvider graph={env.graph}>
        <TerminalTabView />
      </StaveProvider>
    );

    const spawnBtn = view.getAllByText("New Sandboxed Terminal")[0];
    expect(spawnBtn).toBeDefined();
    if (spawnBtn) fireEvent.click(spawnBtn);
    await waitFor(() => {
      expect(view.getByText("Sandboxed · Auto-Allow")).toBeTruthy();
    });

    fireEvent.click(view.getByText("New Host Shell"));
    await waitFor(() => {
      expect(view.getByText("Host Shell · Unsandboxed · Local Only")).toBeTruthy();
      expect(view.getByRole("alert")).toBeTruthy();
    });

    view.unmount();
    expect(env.killedIds).toEqual([]);

    const remounted = render(
      <StaveProvider graph={env.graph}>
        <TerminalTabView />
      </StaveProvider>
    );
    const closeBtn = remounted.getAllByLabelText("Close terminal session")[0];
    expect(closeBtn).toBeDefined();
    if (closeBtn) fireEvent.click(closeBtn);
    await waitFor(() => {
      expect(env.killedIds).toEqual(["pty-ui-1"]);
    });

    cleanup();
    env.graph.dispose();
  });

  it("opens preview tab, submits navigation, reports viewport bounds, and displays agent-active banner", async () => {
    const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: true });
    const view = render(
      <StaveProvider graph={env.graph}>
        <EmbeddedBrowserSlotView />
      </StaveProvider>
    );

    fireEvent.click(view.getByText("Open Sandbox Preview"));
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-viewport-slot")).toBeTruthy();
    });
    expect(env.browserRequests.some((r) => r.op === "openTab" && r.mode === "preview")).toBe(true);
    expect(env.browserRequests.some((r) => r.op === "setBounds")).toBe(true);
    expect(view.queryByTestId("solir-browser-devtools-btn")).toBeNull();

    const urlInput = view.getByLabelText("Browser address bar");
    fireEvent.focus(urlInput);
    fireEvent.change(urlInput, { target: { value: "docs.solir.dev" } });
    fireEvent.submit(urlInput.closest("form") as HTMLFormElement);

    await waitFor(() => {
      expect(
        env.browserRequests.some((r) => r.op === "navigate" && r.url === "https://docs.solir.dev")
      ).toBe(true);
    });

    env.emitBrowserEvent({ type: "agentState", tabId: "btab-1", active: true });
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-agent-banner")).toBeTruthy();
    });

    cleanup();
    env.graph.dispose();
  });

  it("supports browser AI annotation tray, sidebar batch review queue, and Chrome cookie import dialog", async () => {
    const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: true });
    const view = render(
      <StaveProvider graph={env.graph}>
        <EmbeddedBrowserSlotView />
        <ReviewRailDrawer />
      </StaveProvider>
    );

    fireEvent.click(view.getByText("Open Dev Profile Tab"));
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-viewport-slot")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-browser-devtools-btn"));
    await waitFor(() => {
      expect(
        env.browserRequests.some((r) => r.op === "toggleDevTools" && r.tabId === "btab-1")
      ).toBe(true);
    });

    fireEvent.click(view.getByLabelText("Toggle AI page annotation mode (⌘⇧.)"));
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-annotation-tray")).toBeTruthy();
    });

    env.emitBrowserEvent({
      type: "annotationPicked",
      tabId: "btab-1",
      url: "https://example.com",
      selector: "#signup-btn",
      tagName: "button",
      textExcerpt: "Sign Up",
      rect: { x: 24, y: 80, width: 120, height: 36 },
    });

    await waitFor(() => {
      expect(view.getByTestId("solir-browser-annotation-1")).toBeTruthy();
      expect(view.getByTestId("solir-review-annotations-queue").textContent).toContain(
        "#signup-btn"
      );
    });

    const noteInput = view.getByPlaceholderText(
      "Add instruction for AI (e.g. adjust spacing, update copy)..."
    );
    fireEvent.change(noteInput, { target: { value: "Align with header baseline" } });

    const reviewSendBtn = view
      .getByTestId("solir-review-annotations-queue")
      .querySelector("button[type='button']:last-of-type") as HTMLButtonElement;
    fireEvent.click(reviewSendBtn);

    await waitFor(() => {
      expect(env.graph.getState().browserAnnotations).toHaveLength(0);
    });

    fireEvent.click(view.getByLabelText("Browser actions"));
    fireEvent.click(view.getByText("Import Chrome or JSON cookies"));
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-cookie-dialog")).toBeTruthy();
      expect(view.getByText("Work Chrome")).toBeTruthy();
    });

    fireEvent.click(view.getByText("Import from Chrome"));
    await waitFor(() => {
      expect(
        env.browserRequests.some((r) => r.op === "importChromeCookies" && r.profileId === "Default")
      ).toBe(true);
    });

    cleanup();
    env.graph.dispose();
  });
});
