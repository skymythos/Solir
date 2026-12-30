import { describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  BootstrapResponseSchema,
  TerminalSourcesResponseSchema,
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
import { ToolBoundary } from "../components/workbench/ToolBoundary";
import { TerminalTabView } from "../components/workbench/TerminalTabView";
import { WorkbenchPanel } from "../components/workbench/WorkbenchPanel";
import { StaveProvider } from "../primitives/StaveContext";

function terminalBootstrap(op: number, linked?: boolean) {
  if (op === ClefOp.TERMINAL_SOURCES)
    return toBinary(
      TerminalSourcesResponseSchema,
      create(TerminalSourcesResponseSchema, {
        roots: [
          { sessionId: "test", cwd: "/copies/test", name: "test" },
          { sessionId: "aux", key: "aux-id", cwd: "/copies/aux", name: "aux" },
        ],
      })
    );
  if (op !== ClefOp.SESSION_BOOTSTRAP) return new Uint8Array();
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      projects: [
        {
          id: "p",
          name: "repo",
          dir: "/repo",
          branch: "main",
          isGitRepo: true,
          mainSessionId: "coord",
        },
      ],
      sessions: [
        { id: "coord", projectId: "p", toolId: "claude", title: "Coordinator" },
        {
          id: "test",
          projectId: "p",
          toolId: "claude",
          title: "Tests",
          worktreePath: "/copies/test",
          ...(linked && { branch: "test", baselineRevision: "id" }),
        },
      ],
    })
  );
}
function makeTestGraph(options: {
  readonly linked?: boolean;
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
        if (req.op !== ClefOp.PTY_SPAWN && req.op !== ClefOp.PTY_KILL) {
          const payload = terminalBootstrap(req.op, options.linked);
          emitFrame(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload,
            })
          );
          continue;
        }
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
                    ownerSessionId: spawnReq.ownerSessionId,
                    sourceKey: spawnReq.sourceKey,
                    hasInput: Boolean(spawnReq.replaceSessionId),
                    cwd: spawnReq.cwd,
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
    webKit: boolean;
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
            webKit: true,
          });
          return { ok: true, tabs: [...tabs], activeTabId: tabId };
        }
        if (req.op === "importJsonCookies") {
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
    desktop: { browser: browserBridge ?? undefined },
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
  });

  const emitBrowserEvent = (ev: Record<string, unknown>) => {
    for (const cb of browserEvents) cb(ev);
  };

  return { graph, killedIds, browserRequests, emitBrowserEvent };
}

async function browserLauncherFixture() {
  const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: true });
  const { graph } = env;
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "session.bootstrap" });
  await dispatch({ kind: "session.select", sessionId: "test" });
  await dispatch({ kind: "ui.toggleWorkbench" });
  const view = render(
    <StaveProvider graph={graph}>
      <WorkbenchPanel />
    </StaveProvider>
  );
  const original = graph.getState().activeWorkspaceTabId;
  fireEvent.click(await view.findByTestId("solir-newtab-open-browser"));
  const profile = await view.findByRole("button", { name: "Private Sandbox" });
  expect(graph.getState().workspaceTabs).toMatchObject([{ id: original, kind: "browser" }]);
  expect(view.getByTestId("solir-workbench-newtab")).toBeTruthy();
  expect(view.queryByLabelText("Browser address bar")).toBeNull();
  const search = view.getByRole("searchbox", { name: "Search files or enter a URL" });
  return { ...env, view, original, profile, search };
}

async function persistentBrowserFixture(url = "https://example.com") {
  const env = await browserLauncherFixture();
  const { view, search, profile, browserRequests } = env;
  fireEvent.change(search, { target: { value: url } });
  fireEvent.keyDown(profile, { key: "ArrowDown" });
  fireEvent.click(await view.findByText("Standard Dev"));
  expect(view.getByRole("searchbox")).toBe(view.getByDisplayValue(url));
  expect(browserRequests.some((r) => r.op === "openTab")).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(search));
  fireEvent.keyDown(search, { key: "Enter" });
  await view.findByTestId("solir-browser-viewport-slot");
  expect(browserRequests.filter((r) => r.op === "openTab")).toMatchObject([{ mode: "user" }]);
  return env;
}

describe("Workbench Terminal & Embedded Browser UI", () => {
  it("isolates a render failure to one tab and retries without replacing its neighbor", () => {
    const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: true });
    const caught = vi.fn();
    const read = vi.fn<() => void>(() => {
      throw new Error("unavailable renderer");
    });
    function Tool() {
      read();
      return <output data-testid="recovered" />;
    }
    const view = render(
      <StaveProvider graph={env.graph}>
        <input aria-label="Chat draft" />
        <ToolBoundary file>
          <Tool />
        </ToolBoundary>
      </StaveProvider>,
      { onCaughtError: caught }
    );
    const neighbor = view.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(neighbor, { target: { value: "Keep me" } });
    expect(caught).toHaveBeenCalledTimes(1);
    expect(view.getByRole("alert").textContent).not.toContain("unavailable renderer");
    read.mockReset();
    read.mockImplementation(() => undefined);
    fireEvent.click(view.getByRole("button"));
    expect(view.getByTestId("recovered")).toBeTruthy();
    expect(view.getByRole("textbox")).toBe(neighbor);
    expect(neighbor.value).toBe("Keep me");
    cleanup();
    env.graph.dispose();
  });
  it("gates terminal and browser tabs strictly to desktop hosts (zero mobile leakage)", async () => {
    const mobile = makeTestGraph({ supportsLocalPty: false, withBrowserBridge: false });
    await mobile.graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
    const mobileView = render(
      <StaveProvider graph={mobile.graph}>
        <WorkbenchPanel />
      </StaveProvider>
    );
    expect(mobileView.queryByText("Terminal")).toBeNull();
    expect(mobileView.queryByText("Browser")).toBeNull();
    cleanup();
    mobile.graph.dispose();

    const desktop = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: true });
    await desktop.graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
    const desktopView = render(
      <StaveProvider graph={desktop.graph}>
        <WorkbenchPanel />
      </StaveProvider>
    );
    expect(desktopView.getByText("Terminal")).toBeTruthy();
    expect(desktopView.getByText("Browser")).toBeTruthy();
    cleanup();
    desktop.graph.dispose();
  });

  it("displays the initial source list and consumes the physical Option digit exactly once", async () => {
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const runtime = await import("../primitives/terminalRuntime");
    canvas.mockRestore();
    const mount = vi.spyOn(runtime, "mountTerminal").mockReturnValue(undefined);
    const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: false, linked: true });
    const { dispatch } = env.graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "test" });
    await dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    const view = render(
      <StaveProvider graph={env.graph}>
        <TerminalTabView />
      </StaveProvider>
    );
    await view.findByText("Source directories");
    expect(view.getByRole("button", { name: "1 test" }).getAttribute("aria-current")).toBe(
      "location"
    );
    const container = view.getByTestId("solir-xterm-container");
    const key = { altKey: true, key: "2", code: "Digit2" };
    fireEvent.keyDown(container, { ...key, metaKey: true });
    expect(env.graph.getState().activePtySessionId).toBe("pty-ui-1");
    fireEvent.keyDown(container, key);
    await view.findByText("/copies/aux");
    expect(view.queryByText("Source directories")).toBeNull();
    expect(env.graph.getState().activePtySessionId).toBe("pty-ui-2");
    cleanup();
    mount.mockRestore();
    env.graph.dispose();
  });

  it("limits terminals to sandboxed copies, keeps daemon PTY alive on unmount, and kills on explicit close", async () => {
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const env = makeTestGraph({ supportsLocalPty: true, withBrowserBridge: false });
    await env.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await env.graph.dispatcher.dispatch({ kind: "session.select", sessionId: "test" });
    const view = render(
      <StaveProvider graph={env.graph}>
        <TerminalTabView />
      </StaveProvider>
    );

    fireEvent.click(view.getByText("New Sandboxed Terminal"));
    await waitFor(() => {
      expect(view.getByText("Sandboxed")).toBeTruthy();
    });

    await view.findByTestId("solir-xterm-container");
    canvas.mockRestore();
    expect(view.queryByText("New Host Shell")).toBeNull();
    expect(view.getByText("/copies/test")).toBeTruthy();
    fireEvent.click(view.getByText("New Sandboxed Terminal"));
    await waitFor(() => expect(env.graph.getState().activePtySessionId).toBe("pty-ui-2"));
    view.unmount();
    expect(env.killedIds).toEqual([]);

    const remounted = render(
      <StaveProvider graph={env.graph}>
        <TerminalTabView />
      </StaveProvider>
    );
    const activeId = env.graph.getState().activePtySessionId;
    expect(activeId).toBe("pty-ui-2");
    fireEvent.click(remounted.getByLabelText("Close terminal session"));
    await waitFor(() => expect(env.killedIds).toEqual([activeId]));
    expect(env.graph.getState().ptySessionsById["pty-ui-1"]?.running).toBe(true);

    cleanup();
    env.graph.dispose();
  });

  it("explains both profiles and returns keyboard focus to the launcher before navigation", async () => {
    const { graph, view, profile, search, browserRequests } = await browserLauncherFixture();
    fireEvent.keyDown(profile, { key: "ArrowDown" });
    const preview = await view.findByRole("menuitemradio", {
      name: /Private Sandbox/,
      checked: true,
    });
    const standard = view.getByRole("menuitemradio", { name: /Standard Dev/, checked: false });
    expect(preview.textContent).toContain(
      "Clears site data on close with no history. Blocks downloads, extensions, and DevTools."
    );
    expect(standard.textContent).toContain(
      "Keeps sign-ins, cookies, and history. Enables DevTools, downloads, and extensions."
    );
    await waitFor(() => expect(document.activeElement).toBe(preview));
    fireEvent.keyDown(preview, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(standard));
    fireEvent.keyDown(standard, { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(view.getByRole("button", { name: "Standard Dev" })).toBeTruthy();
    expect(browserRequests.some((request) => request.op === "openTab")).toBe(false);
    cleanup();
    graph.dispose();
  });

  it("returns to an existing page from an empty browser without opening a duplicate", async () => {
    const { graph, view, original, browserRequests } = await persistentBrowserFixture();
    const active = graph.getState().activeBrowserTabId;
    fireEvent.click(view.getByTestId("solir-workspace-add-tab-btn"));
    fireEvent.click(await view.findByTestId("solir-newtab-open-browser"));
    await view.findByRole("button", { name: "Private Sandbox" });
    const search = view.getByRole("searchbox", { name: "Search files or enter a URL" });
    fireEvent.change(search, { target: { value: "example.com" } });
    fireEvent.click(view.getByRole("button", { name: /Switch to tab/ }));
    await view.findByTestId("solir-browser-viewport-slot");
    expect(graph.getState().workspaceTabs).toHaveLength(1);
    expect(graph.getState().activeWorkspaceTabId).toBe(original);
    expect(graph.getState().activeBrowserTabId).toBe(active);
    expect(browserRequests.filter((r) => r.op === "openTab")).toHaveLength(1);
    cleanup();
    graph.dispose();
  });

  it("keeps the private badge while editing and opens a standard copy without changing the source", async () => {
    const { graph, view, search, original, browserRequests } = await browserLauncherFixture();
    const url = "https://example.com/";
    fireEvent.change(search, { target: { value: url } });
    fireEvent.keyDown(search, { key: "Enter" });
    await view.findByTestId("solir-browser-viewport-slot");
    const source = graph.getState().activeBrowserTabId;
    const field = view.getByLabelText("Browser address bar");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "https://unsubmitted.example/" } });
    expect(view.getByTestId("solir-browser-preview-badge").textContent).toBe("Private");
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.click(view.getByRole("button", { name: "Private Sandbox · Site information" }));
    fireEvent.click(await view.findByRole("button", { name: "Open a copy in Standard Dev" }));
    await waitFor(() => expect(graph.getState().workspaceTabs).toHaveLength(2));
    expect(graph.getState().activeWorkspaceTabId).not.toBe(original);
    expect(graph.getState().browserTabs).toMatchObject([
      { tabId: source, mode: "sandbox_preview", url },
      { mode: "user", url },
    ]);
    expect(browserRequests.filter((request) => request.op === "openTab")).toMatchObject([
      { mode: "preview", url },
      { mode: "user", url },
    ]);
    expect(view.queryByTestId("solir-browser-preview-badge")).toBeNull();
    await graph.dispatcher.dispatch({ kind: "workspaceTab.select", tabId: original });
    expect(await view.findByTestId("solir-browser-preview-badge")).toBeTruthy();
    expect(graph.getState().activeBrowserTabId).toBe(source);
    cleanup();
    graph.dispose();
  });

  it("cancels search, opens a preview in place and keeps loaded page controls", async () => {
    const env = await browserLauncherFixture();
    const { view, search, original } = env;
    fireEvent.change(search, { target: { value: "https://cancel.example/" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(view.queryByRole("group", { name: "Search results" })).toBeNull();
    expect(search).toHaveProperty("value", "");
    expect(env.browserRequests.some((r) => r.op === "openTab")).toBe(false);
    const url = "https://example.com/";
    fireEvent.change(search, { target: { value: url } });
    fireEvent.keyDown(search, { key: "Enter" });
    await view.findByTestId("solir-browser-viewport-slot");
    expect(view.queryByTestId("solir-workbench-newtab")).toBeNull();
    expect(env.graph.getState().activeWorkspaceTabId).toBe(original);
    expect(env.browserRequests.filter((r) => r.op === "openTab")).toMatchObject([
      { mode: "preview", url },
    ]);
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

    env.emitBrowserEvent({
      type: "agentState",
      tabId: env.graph.getState().activeBrowserTabId,
      active: true,
    });
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-agent-banner")).toBeTruthy();
    });

    cleanup();
    env.graph.dispose();
  });

  it("previews a matching visit, preserves the address draft and forgets a single visit without navigation", async () => {
    const env = await persistentBrowserFixture("https://example.org/");
    const { graph, view } = env;
    const visit = "https://docs.example.org/tutorial";
    const current = "https://example.org/";
    for (const url of [visit + "?q=private#details", current]) {
      env.emitBrowserEvent({
        type: "navigation",
        tabId: graph.getState().activeBrowserTabId,
        url,
        isLoading: false,
        canGoBack: true,
        canGoForward: false,
      });
    }
    await waitFor(() =>
      expect(graph.getState().browserLibrary.history.map((v) => v.url)).toEqual([current, visit])
    );
    const field = view.getByLabelText("Browser address bar");
    if (!(field instanceof HTMLInputElement)) throw new Error("Expected an address input");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "tutorial" } });
    const remove = view.getByRole("button", { name: /Remove suggestion for/ });
    fireEvent.keyDown(field, { key: "ArrowDown", isComposing: true });
    expect(field.value).toBe("tutorial");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field.value).toBe(visit);
    fireEvent.keyDown(field, { key: "Tab" });
    expect(document.activeElement).toBe(remove);
    fireEvent.keyDown(remove, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(field.value).toBe("tutorial");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.click(remove);
    await waitFor(() =>
      expect(graph.getState().browserLibrary.history.map((v) => v.url)).toEqual([current])
    );
    expect(field.value).toBe("tutorial");
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.value).toBe(current);
    expect(env.browserRequests.some((r) => r.op === "navigate")).toBe(false);
    expect(view.queryByLabelText("Address suggestions")).toBeNull();
    cleanup();
    graph.dispose();
  });

  it("supports sending annotations from the browser tray and importing cookies", async () => {
    const env = await persistentBrowserFixture();
    const { view } = env;
    fireEvent.click(view.getByTestId("solir-browser-devtools-btn"));
    await waitFor(() => {
      expect(
        env.browserRequests.some(
          (r) => r.op === "toggleDevTools" && r.tabId === env.graph.getState().activeBrowserTabId
        )
      ).toBe(true);
    });

    fireEvent.click(view.getByLabelText("Toggle AI page annotation mode (⌘⇧.)"));
    await waitFor(() => {
      expect(view.getByTestId("solir-browser-annotation-tray")).toBeTruthy();
    });

    env.emitBrowserEvent({
      type: "annotationPicked",
      tabId: env.graph.getState().activeBrowserTabId,
      url: "https://example.com",
      selector: "#signup-btn",
      tagName: "button",
      textExcerpt: "Sign Up",
      rect: { x: 24, y: 80, width: 120, height: 36 },
    });

    await waitFor(() => {
      expect(view.getByTestId("solir-browser-annotation-1")).toBeTruthy();
      expect(env.graph.getState().browserAnnotations[0]?.selector).toBe("#signup-btn");
    });

    const noteInput = view.getByPlaceholderText("Add a comment…");
    fireEvent.change(noteInput, { target: { value: "Align with header baseline" } });

    fireEvent.keyDown(noteInput, { key: "Enter", isComposing: true });
    expect(view.getByRole("dialog", { name: "Add a comment…" })).toBeTruthy();
    fireEvent.keyDown(noteInput, { key: "Enter" });
    await waitFor(() => expect(view.queryByRole("dialog", { name: "Add a comment…" })).toBeNull());
    expect(env.graph.getState().browserAnnotations[0]?.comment).toBe("Align with header baseline");
    fireEvent.click(
      view.getByRole("button", { name: "Send 1 annotations with selected screenshots" })
    );

    await waitFor(() => {
      expect(env.graph.getState().browserAnnotations).toHaveLength(0);
    });

    expect(
      Object.values(env.graph.getState().blocksById).some(
        (block) =>
          block.sessionId === "test" &&
          block.content.includes("#signup-btn") &&
          block.content.includes("Align with header baseline")
      )
    ).toBe(true);
    fireEvent.keyDown(view.getByLabelText("Browser actions"), { key: "ArrowDown" });
    fireEvent.click(await view.findByText("Manage cookies"));
    const input = await view.findByLabelText("Paste a JSON array of cookies");
    const rawPayload = JSON.stringify([{ domain: "example.com", name: "theme", value: "dark" }]);
    fireEvent.change(input, { target: { value: rawPayload } });
    fireEvent.click(view.getByText("Import Cookies"));
    await waitFor(() => {
      expect(env.browserRequests).toContainEqual({
        op: "importJsonCookies",
        rawPayload,
        domainFilter: undefined,
      });
      expect(view.queryByTestId("solir-browser-cookie-dialog")).toBeNull();
    });
    fireEvent.keyDown(view.getByLabelText("Browser actions"), { key: "ArrowDown" });
    fireEvent.click(await view.findByText("Manage cookies"));
    const reopened = (await view.findByLabelText(
      "Paste a JSON array of cookies"
    )) as HTMLTextAreaElement;
    expect(reopened.value).toBe("");
    fireEvent.click(view.getByLabelText("Clear Cookies"));
    expect(env.browserRequests.some((request) => request.op === "clearCookies")).toBe(false);
    fireEvent.click(view.getByText("Clear Cookies"));
    await waitFor(() => expect(env.browserRequests).toContainEqual({ op: "clearCookies" }));

    cleanup();
    env.graph.dispose();
  });
});

async function browserProfileFixture(url = "https://example.com") {
  const env = await persistentBrowserFixture(url);
  const { graph, view } = env;
  const tabId = graph.getState().activeBrowserTabId;
  if (!tabId) throw new Error("Expected active browser");
  await waitFor(() =>
    expect(env.browserRequests).toContainEqual({
      op: "manage",
      tabId,
      command: { kind: "inspect" },
    })
  );
  const report = {
    type: "browserProfile",
    tabId,
    revision: 4,
    directory: "/Test/Downloads",
    askLocation: true,
    defaults: {
      browse: "allow",
      download: "allow",
      upload: "ask",
      tools: "allow",
      camera: "ask",
      microphone: "ask",
      debug: "allow",
    },
    sites: { "https://example.com": { camera: "block" } },
    downloads: [
      {
        id: "d1",
        name: "report.pdf",
        time: 100,
        site: "https://example.com",
        received: 128,
        total: 1024,
        status: "running",
        pausable: true,
      },
    ],
    extensions: [
      {
        id: "ext",
        name: "Preview Tool",
        permissions: ["activeTab"],
        publisher: "Tools",
        version: "2",
        enabled: true,
        pinned: true,
        loaded: true,
      },
    ],
    extensionBusy: false,
  };
  env.emitBrowserEvent(report);
  fireEvent.click(await view.findByLabelText("Downloads"));
  return { ...env, tabId, report, view };
}

it("uses native download controls, ignores stale profiles and closes access on takeover", async ({
  onTestFinished,
}) => {
  const { graph, tabId, view, report, emitBrowserEvent, browserRequests } =
    await browserProfileFixture();
  onTestFinished(() => {
    cleanup();
    graph.dispose();
  });
  const command = (x: unknown) => ({ op: "manage", tabId, command: x });
  expect(await view.findByText("report.pdf")).toBeTruthy();
  expect(view.queryByTestId("solir-browser-viewport-slot")).toBeNull();
  emitBrowserEvent({ ...report, revision: 1, askLocation: false });
  const ask = view.getByRole("switch", { name: "Ask where to save downloads" });
  expect(ask.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(ask);
  await waitFor(() =>
    expect(browserRequests).toContainEqual(command({ kind: "askLocation", enabled: false }))
  );
  fireEvent.click(view.getByLabelText("Pause download"));
  await waitFor(() =>
    expect(browserRequests).toContainEqual(command({ kind: "transfer", id: "d1", action: "pause" }))
  );
  emitBrowserEvent({ type: "agentState", tabId, active: true });
  await view.findByText("Browser settings are unavailable for this page.");
  expect(view.queryByText("report.pdf")).toBeNull();
  emitBrowserEvent({ type: "agentState", tabId, active: false });
  await graph.dispatcher.dispatch({
    kind: "browser.manage",
    tabId,
    command: { kind: "chooseDirectory" },
  });
  expect(browserRequests).not.toContainEqual(command({ kind: "chooseDirectory" }));
});

it("edits a site exception and requires confirmation before removing an extension", async ({
  onTestFinished,
}) => {
  const { graph, view, tabId, browserRequests } = await browserProfileFixture();
  onTestFinished(() => {
    cleanup();
    graph.dispose();
  });
  fireEvent.click(view.getByText("Site permissions"));
  const cameras = await view.findAllByRole("combobox", { name: "Camera" });
  const site = cameras.at(-1) as HTMLSelectElement;
  expect(site.value).toBe("block");
  fireEvent.change(site, { target: { value: "inherit" } });
  await waitFor(() =>
    expect(browserRequests).toContainEqual({
      op: "manage",
      tabId,
      command: {
        kind: "setPermission",
        permission: "camera",
        value: "inherit",
        origin: "https://example.com",
      },
    })
  );
  fireEvent.click(view.getByText("Extensions"));
  fireEvent.click(view.getByLabelText("Remove extension"));
  const action = {
    op: "manage",
    tabId,
    command: { kind: "extension", id: "ext", action: "remove" },
  };
  expect(browserRequests).not.toContainEqual(action);
  fireEvent.click(view.getByText("Cancel"));
  expect(browserRequests).not.toContainEqual(action);
  fireEvent.click(view.getByLabelText("Remove extension"));
  fireEvent.click(view.getByText("Remove"));
  await waitFor(() => expect(browserRequests).toContainEqual(action));
});

it("moves one composer between browser and conversation with explicit safe page context", async ({
  onTestFinished,
}) => {
  const { graph, view } = await browserProfileFixture(
    "https://example.com/account?token=hidden#secret"
  );
  onTestFinished(() => {
    cleanup();
    graph.dispose();
  });
  fireEvent.click(view.getByLabelText("Floating composer"));
  const dock = await view.findByTestId("browser-composer");
  const input = dock.querySelector("textarea")!;
  fireEvent.change(input, { target: { value: "Review this" } });
  fireEvent.click(view.getByText("Add page"));
  await waitFor(() =>
    expect(graph.getState().composerReferences).toMatchObject([
      { kind: "browser", text: "Browser tab: https://example.com/account" },
    ])
  );
  expect(graph.getState().composerDraft).toBe("Review this");
  fireEvent.click(view.getByLabelText("Hide floating composer"));
  await waitFor(() => expect(view.queryByTestId("browser-composer")).toBeNull());
  fireEvent.click(view.getByLabelText("Floating composer"));
  expect((await view.findByTestId("browser-composer")).querySelector("textarea")?.value).toBe(
    "Review this"
  );
  expect(view.queryByText("Add page")).toBeNull();
});
