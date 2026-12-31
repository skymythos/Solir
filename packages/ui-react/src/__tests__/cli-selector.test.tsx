import { SendReview } from "../components/SendReview";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  AgentCapabilitiesSchema,
  BootstrapResponseSchema,
  CapabilityMode,
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
  type CLIRuntimeInfo,
} from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../components/CliBrandIcon";
import { availableRuntimeOptions, ThreadRuntimeControl } from "../components/ThreadControls";
import { AutomationEditorDialog } from "../components/dialogs/AutomationEditorDialog";
import { EmployeeEditorDialog } from "../components/dialogs/EmployeeEditorDialog";
import { NewProjectDialog, resolveProjectCliOptions } from "../components/dialogs/NewProjectDialog";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function makeTestGraph(seedClis: readonly CLIRuntimeInfo[] = []) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const respond = (reqId: string, payload: Uint8Array) => {
    const ab = toArrayBuffer(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
    for (const cb of listeners) cb(ab);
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
    link: {
      async send(frame) {
        if (seedClis.length === 0) return;
        for (const chunk of decodeBinaryFramesChunked(new Uint8Array(frame)).frames) {
          if (chunk.kind !== FRAME_KIND.RPC_REQ) continue;
          const req = decodeProtoFrame(RpcRequestSchema, chunk);
          if (req.op !== ClefOp.SESSION_BOOTSTRAP) continue;
          respond(
            req.reqId,
            toBinary(
              BootstrapResponseSchema,
              create(BootstrapResponseSchema, {
                daemonEpoch: 1n,
                clis: seedClis.map((cli) => ({
                  id: cli.id,
                  name: cli.name,
                  cmd: cli.cmd,
                  mode: cli.mode,
                  enabled: cli.enabled,
                  found: cli.found,
                  capabilities: cli.capabilities,
                })),
              })
            )
          );
        }
      },
      onFrame: (cb) => {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      },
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
          signatureHex: "sig-ok-123",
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
  return createObjectGraph({ native, capabilities, seedBlocks: { "cli-selector": [] } });
}

function makeCli(id: string, name: string, enabled = true): CLIRuntimeInfo {
  return {
    id,
    name,
    cmd: id,
    path: "",
    ver: "",
    auth: "",
    roleHint: "",
    defaultModel: "",
    models: [],
    defaultEffort: "",
    effortLevels: [],
    modelEffortLevels: {},
    mode: "native",
    supportsMaas: false,
    enabled,
    ping: "",
    found: true,
  };
}

describe("CliBrandIcon and CLI selector options", () => {
  it("renders the runtime marks offline, reserving Lucide for unknown runtimes", () => {
    const ids = [
      "claude",
      "codex",
      "agy",
      "gemini",
      "qwen",
      "pi",
      "dsh",
      "grok",
      "opencode",
      "auto",
      "custom-unknown",
      "constructor",
    ];
    const { container } = render(
      <div>
        {ids.map((id) => (
          <CliBrandIcon key={id} monochrome cliId={id} />
        ))}
      </div>
    );
    for (const id of ids) {
      const iconWrap = container.querySelector(`[data-cli-icon="${id}"]`);
      expect(iconWrap).not.toBeNull();
      expect(iconWrap?.querySelector('[aria-hidden="true"]')).not.toBeNull();
    }
    for (const id of ["codex", "agy", "claude"]) {
      expect(container.querySelector(`[data-cli-icon="${id}"] .lucide`)).toBeNull();
    }
    expect(container.querySelector('[data-cli-icon="claude"] path')?.getAttribute("fill")).toBe(
      "currentColor"
    );
    const codex = container.querySelector('[data-cli-icon="codex"] svg');
    expect(codex?.getAttribute("fill")).toBe("currentColor");
    expect(codex?.querySelector("path")?.getAttribute("d")).toBeTruthy();
    expect(
      container.querySelector('[data-cli-icon="agy"] img')?.classList.contains("grayscale")
    ).toBe(true);
    expect(container.querySelector('[data-cli-icon="agy"] img')?.getAttribute("src")).toBe(
      new URL("../components/brands/antigravity.png", import.meta.url).href
    );
    expect(container.querySelector('[data-cli-icon="constructor"] .lucide-cpu')).not.toBeNull();
    cleanup();
  });

  it("includes Antigravity CLI in NewProjectDialog fallback options when clis is empty", () => {
    const options = resolveProjectCliOptions([]);
    expect(options.map((o) => o.id)).toEqual(["claude", "codex", "agy"]);
    expect(options.find((o) => o.id === "agy")?.name).toBe("Antigravity");
    expect(options.some((o) => o.id === "auto")).toBe(false);
  });

  it("keeps the legacy choices when the host has no capability catalog", () => {
    const clis: CLIRuntimeInfo[] = [
      makeCli("claude", "Claude Code", true),
      makeCli("codex", "OpenAI Codex", true),
      makeCli("agy", "Antigravity CLI", true),
      makeCli("dsh", "dsh", true),
      makeCli("grok", "Grok Build", false),
    ];
    const options = resolveProjectCliOptions(clis);
    expect(options).toEqual([
      { id: "claude", name: "Claude Code" },
      { id: "codex", name: "OpenAI Codex" },
      { id: "agy", name: "Antigravity CLI" },
    ]);
    expect(resolveCliDisplayName("agy", "agy")).toBe("Antigravity");
  });

  it("adds structured agents to project choices in host order without exposing fallback tools", () => {
    const capabilities = create(AgentCapabilitiesSchema, { streaming: CapabilityMode.NATIVE });
    const agents = ["qwen", "grok", "dsh", "pi"].map((id) => ({
      ...makeCli(id, id),
      capabilities,
    }));
    const options = resolveProjectCliOptions([...agents, makeCli("other", "Legacy CLI")]);
    expect(options).toEqual([
      { id: "qwen", name: "Qwen Code" },
      { id: "grok", name: "Grok Build" },
      { id: "dsh", name: "DeepSeek Harness" },
      { id: "pi", name: "Pi Runtime" },
    ]);
  });

  it("filters live catalogs to locally found and enabled CLIs only", () => {
    const capabilities = create(AgentCapabilitiesSchema, { streaming: CapabilityMode.NATIVE });
    const catalog = [
      "claude",
      "codex",
      "agy",
      "gemini",
      "pi",
      "dsh",
      "qwen",
      "opencode",
      "grok",
    ].map((id) => ({
      ...makeCli(id, id, id !== "agy"),
      found: id === "claude" || id === "codex" || id === "agy",
      capabilities,
    }));
    expect(availableRuntimeOptions(catalog).map((o) => o.id)).toEqual(["claude", "codex"]);
    expect(resolveProjectCliOptions(catalog)).toEqual([
      { id: "claude", name: "Claude Code" },
      { id: "codex", name: "OpenAI Codex" },
    ]);
    expect(resolveProjectCliOptions(catalog, "grok")).toEqual([
      { id: "claude", name: "Claude Code" },
      { id: "codex", name: "OpenAI Codex" },
      { id: "grok", name: "Grok Build", disabled: true },
    ]);
  });

  it("shows connect-a-tool across all four selectors when live catalog has zero local CLIs", async () => {
    const capabilities = create(AgentCapabilitiesSchema, { streaming: CapabilityMode.NATIVE });
    const emptyLocalCatalog = ["claude", "codex", "agy", "gemini", "grok"].map((id) => ({
      ...makeCli(id, id, true),
      found: false,
      capabilities,
    }));
    const graph = makeTestGraph(emptyLocalCatalog);
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({ kind: "ui.setNewProjectDialog", open: true });
      await graph.dispatcher.dispatch({ kind: "ui.setEmployeeEditor", open: true });
      await graph.dispatcher.dispatch({ kind: "ui.setAutomationEditor", open: true });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <ThreadRuntimeControl />
        <NewProjectDialog />
        <EmployeeEditorDialog />
        <AutomationEditorDialog />
      </StaveProvider>
    );

    expect(view.getByTestId("runtime-connect-tools")).toBeTruthy();
    expect(document.body.querySelector('[data-testid="new-project-connect-tools"]')).toBeTruthy();
    expect(document.body.querySelector('[data-testid="employee-connect-tools"]')).toBeTruthy();
    expect(document.body.querySelector('[data-testid="automation-connect-tools"]')).toBeTruthy();
    expect(document.body.querySelector('[data-testid="runtime-select"]')).toBeNull();

    await act(async () => {
      fireEvent.click(
        document.body.querySelector('[data-testid="new-project-connect-tools"]') as HTMLElement
      );
    });
    expect(graph.getState().newProjectDialogOpen).toBe(false);
    expect(graph.getState().settingsSection).toBe("isolation");

    graph.dispose();
    cleanup();
  });

  it("defaults new employee and automation forms to the first locally available CLI", async () => {
    const capabilities = create(AgentCapabilitiesSchema, { streaming: CapabilityMode.NATIVE });
    const onlyCodex = [
      { ...makeCli("claude", "Claude Code", true), found: false, capabilities },
      { ...makeCli("codex", "OpenAI Codex", true), found: true, capabilities },
    ];
    const graph = makeTestGraph(onlyCodex);
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "claude" });
      await graph.dispatcher.dispatch({ kind: "ui.setEmployeeEditor", open: true });
      await graph.dispatcher.dispatch({ kind: "ui.setAutomationEditor", open: true });
    });

    render(
      <StaveProvider graph={graph}>
        <EmployeeEditorDialog />
        <AutomationEditorDialog />
      </StaveProvider>
    );

    const dialogs = Array.from(document.body.querySelectorAll('[role="dialog"]'));
    expect(dialogs).toHaveLength(2);
    for (const dialog of dialogs) {
      expect(dialog.querySelector('[data-cli-icon="codex"]')).not.toBeNull();
      expect(dialog.querySelector('[data-cli-icon="claude"]')).toBeNull();
    }

    graph.dispose();
    cleanup();
  });

  it("keeps the runtime selector available for the next turn", async () => {
    const graph = makeTestGraph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "ui.setNewProjectDialog", open: true });
    });

    const { container } = render(
      <StaveProvider graph={graph}>
        <NewProjectDialog />
        <ThreadRuntimeControl />
      </StaveProvider>
    );

    const dialogTrigger = document.body.querySelector(
      '[role="dialog"] [data-slot="select-trigger"]'
    );
    expect(dialogTrigger).not.toBeNull();
    expect(dialogTrigger?.querySelector('[data-cli-icon="claude"] svg')).not.toBeNull();

    const composerTrigger = container.querySelector('[data-slot="select-trigger"]');
    expect(composerTrigger).not.toBeNull();
    expect(composerTrigger?.querySelector('[data-cli-icon="claude"] svg')).not.toBeNull();

    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "agy" });
    });
    expect(
      container.querySelector('[data-testid="runtime-select"] [data-cli-icon="agy"]')
    ).toBeTruthy();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "codex" });
    });
    expect(
      container.querySelector('[data-testid="runtime-select"] [data-cli-icon="codex"]')
    ).toBeTruthy();
    graph.dispose();
    cleanup();
  });
});

const radio = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLInputElement>('[data-testid="baseline-' + id + '"]');

function reviewSetup(fromCli = "claude", toCli = "codex", linkedDirectory?: string) {
  const graph = makeTestGraph();
  const dispatch = vi.spyOn(graph.dispatcher, "dispatch");
  const base = {
    path: "src/app.ts",
    stagedCode: "M",
    unstagedCode: "",
    untracked: false,
    conflicted: false,
    additions: 3,
    deletions: 1,
  };
  const review = {
    id: "source-preview",
    sourceDirectory: linkedDirectory,
    linkedSource: Boolean(linkedDirectory),
    fromCli,
    toCli,
    handoff: "Read the failing assertion",
    attachments: ["draft:key:/build.log"],
    baseline: {
      isGitRepo: true,
      branch: "main",
      headSha: "abcde",
      upstream: "",
      ahead: 0,
      behind: 0,
      stashCount: 0,
      files: [
        base,
        { ...base, path: "notes.txt", untracked: true },
        { ...base, path: "private.txt", untracked: true },
      ],
    },
  };
  const view = render(
    <StaveProvider graph={graph}>
      <SendReview review={review} />
    </StaveProvider>
  );
  return { view, dispatch, graph };
}
describe("Thread handoff review", () => {
  it("shows the reviewed directory and keeps independent file choices for two conversations", () => {
    const main = reviewSetup();
    const linked = reviewSetup("codex", "codex", "/work/notes");
    expect(linked.view.getByText("/work/notes")).toBeTruthy();
    expect(radio(main.view.container, "head")?.checked).toBe(true);
    expect(radio(linked.view.container, "current")?.checked).toBe(true);
    expect(radio(linked.view.container, "current")?.name).not.toBe(
      radio(main.view.container, "head")?.name
    );
    expect(linked.dispatch).not.toHaveBeenCalled();
    cleanup();
    main.graph.dispose();
    linked.graph.dispose();
  });
  it("names the same receiver once while still requiring confirmation after recovery", () => {
    const { view, dispatch, graph } = reviewSetup("agy", "agy");
    expect(
      view.getAllByText("Antigravity", { exact: false }).filter((node) => node.querySelector("img"))
    ).toHaveLength(1);
    expect(view.container.querySelector(".lucide-arrow-right")).toBeNull();
    expect(view.getByTestId("confirm-send")).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
    cleanup();
    graph.dispose();
  });
  it("stays local until confirmation and forwards only explicitly included files", () => {
    const { view, dispatch, graph } = reviewSetup();
    expect(view.getByText("build.log")).toBeTruthy();
    expect(view.queryByLabelText("notes.txt")).toBeNull();
    expect(view.getByTestId("baseline-head").matches(":checked")).toBe(true);
    fireEvent.click(view.getByTestId("baseline-current"));
    fireEvent.click(view.getByLabelText("notes.txt"));
    fireEvent.change(view.getByRole("textbox"), { target: { value: "Use only src/app.ts" } });
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("confirm-send"));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "composer.confirmSend",
      id: "source-preview",
      handoff: "Use only src/app.ts",
      baseline: "current",
      untracked: ["notes.txt"],
    });
    cleanup();
    graph.dispose();
  });
  it("removes untracked files when the user returns to the clean commit", () => {
    const { view, dispatch, graph } = reviewSetup();
    fireEvent.click(view.getByTestId("baseline-current"));
    fireEvent.click(view.getByLabelText("notes.txt"));
    fireEvent.click(view.getByTestId("baseline-head"));
    fireEvent.click(view.getByTestId("confirm-send"));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "composer.confirmSend",
      id: "source-preview",
      handoff: "Read the failing assertion",
      baseline: "head",
      untracked: [],
    });
    cleanup();
    graph.dispose();
  });
  it("cancels without initiating a new turn", () => {
    const { view, dispatch, graph } = reviewSetup();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "composer.cancelSend",
      id: "source-preview",
    });
    cleanup();
    graph.dispose();
  });
});
