import {
  draftPrompt,
  supportsAgentFeature,
  imageDelivery,
  projectThreads,
  sessionRuntime,
  runtimeModel,
} from "@solir/stave";
import { afterEach, describe, expect, it, vi, onTestFinished as afterTest } from "vite-plus/test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  fromBinary,
  CapabilityMode,
  BootstrapResponseSchema,
  ClefOp,
  ContextUsageSchema,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  ProjectDiffResponseSchema,
  PluginsListResponseSchema,
  ProjectSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionNotesSchema,
  SessionPredictionResponseSchema,
  SendPromptResponseSchema,
  SessionQueueListResponseSchema,
  SessionSchema,
  SessionSteerResponseSchema,
  SetPermissionModeRequestSchema,
  SkillInfoSchema,
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  TurnEventSchema,
  UploadAttachmentResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
  type StreamBlock,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { TooltipProvider } from "../components/ui/tooltip";
import { HistoryDialog } from "../components/dialogs/HistoryDialog";
import { FullModeCompactComposer } from "../components/workbench/FullModeCompactComposer";
import { ComposerDock } from "../components/ComposerDock";
import { ContextUsageBadge } from "../components/ContextUsageBadge";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";
import { ProjectThreadDetail } from "../components/conversation/ProjectThreadDetail";
import { AppearanceSettingsSection } from "../components/settings/general/SettingsGeneralSections";

afterEach(cleanup);

const SESSION_ID = "sess-solir-welcome";

function encodeBootstrapReply(running = false): Uint8Array {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      clis: [
        {
          id: "codex",
          enabled: true,
          found: true,
          capabilities: {
            plan: CapabilityMode.NATIVE,
            steer: CapabilityMode.NATIVE,
            compact: CapabilityMode.NATIVE,
            memory: CapabilityMode.NATIVE,
            imageGeneration: CapabilityMode.NATIVE,
            imageInput: CapabilityMode.NATIVE,
          },
        },
      ],
      projects: [
        create(ProjectSchema, {
          id: "proj-w3",
          name: "Solir",
          dir: "/tmp/solir",
          branch: "main",
          coordinatorTool: "codex",
          mainSessionId: "coordinator",
        }),
      ],
      sessions: [
        create(SessionSchema, {
          id: SESSION_ID,
          title: "Wave 3 Thread",
          compactReady: true,
          revision: "thread-r1",
          ...(running && {
            latestRun: create(TurnEventSchema, {
              sessionId: SESSION_ID,
              runId: "running-turn",
              toolId: "codex",
              status: "running",
              acceptedSeq: 1n,
            }),
          }),
          projectId: "proj-w3",
          toolId: "codex",
        }),
      ],
      profiles: [{ id: "writer", name: "Editor", role: "Writing" }],
      mcpServers: [
        { id: "catalog", name: "Catalog", enabled: true, command: "private-config" },
        { id: "offline", name: "Disconnected", enabled: false },
      ],
      skills: [
        create(SkillInfoSchema, {
          id: "sk-verify",
          name: "verify-solir",
          desc: "Run full end-to-end Solir checks",
          source: "repo",
          enabled: true,
        }),
      ],
    })
  );
}

const REPLY_ENCODERS: Readonly<Record<number, () => Uint8Array>> = {
  [ClefOp.SESSION_BOOTSTRAP]: encodeBootstrapReply,
  [ClefOp.PLUGINS_LIST]: () =>
    toBinary(
      PluginsListResponseSchema,
      create(PluginsListResponseSchema, {
        plugins: [
          { id: "chart", name: "Charts", installed: true, enabled: true },
          { id: "video", name: "Video", installed: true, enabled: false },
          { id: "audio", name: "Audio", installed: false, enabled: true },
        ],
      })
    ),
  [ClefOp.PROJECT_LIST_FILES]: () =>
    toBinary(
      ListFilesResponseSchema,
      create(ListFilesResponseSchema, {
        files: [
          { path: "internal/clef/gateway.go", name: "gateway.go", isDir: false, size: 4200n },
          { path: "packages/ui-react/src/App.tsx", name: "App.tsx", isDir: false, size: 2100n },
        ],
      })
    ),
  [ClefOp.PROJECT_DIFF]: () =>
    toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, { files: [] })),
  [ClefOp.PROJECT_LIST_THREADS]: () =>
    toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, { threads: [] })),
  [ClefOp.SESSION_UPLOAD_ATTACHMENT]: () =>
    toBinary(
      UploadAttachmentResponseSchema,
      create(UploadAttachmentResponseSchema, { path: "/tmp/uploads/drop-spec.png" })
    ),
  [ClefOp.SESSION_STEER]: () =>
    toBinary(SessionSteerResponseSchema, create(SessionSteerResponseSchema, { delivered: true })),
  [ClefOp.SESSION_QUEUE_UPSERT]: () =>
    toBinary(
      SessionQueueListResponseSchema,
      create(SessionQueueListResponseSchema, { sessionId: SESSION_ID, items: [] })
    ),
  [ClefOp.SESSION_SEND]: () =>
    toBinary(SendPromptResponseSchema, create(SendPromptResponseSchema, { userEventSeq: 2n })),
  [ClefOp.SESSION_NOTES]: () =>
    toBinary(
      SessionNotesSchema,
      create(SessionNotesSchema, {
        sessionId: SESSION_ID,
        toolId: "codex",
        started: true,
        version: "v1",
        configured: true,
        useMemories: true,
      })
    ),
  [ClefOp.SESSION_COMPACT]: () =>
    toBinary(
      TurnEventSchema,
      create(TurnEventSchema, {
        sessionId: SESSION_ID,
        toolId: "codex",
        status: "compaction_started",
      })
    ),
  [ClefOp.SETTINGS_SET_PERMISSION_MODE]: () =>
    toBinary(SetPermissionModeRequestSchema, create(SetPermissionModeRequestSchema, {})),
};

function encodeReply(op: number): Uint8Array {
  const fn = REPLY_ENCODERS[op];
  if (fn) return fn();
  return new Uint8Array();
}

function makeWave3Graph(
  seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>,
  running = false,
  desktop: NativeModules["desktop"] = {},
  respond?: (op: number) => Promise<Uint8Array | undefined>
) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const storageMap = new Map<string, string>();
  let seq = 0n;

  const emit = (ab: ArrayBuffer) => {
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        let override: Uint8Array | undefined;
        if (respond) override = await respond(req.op);
        emit(
          toArrayBuffer(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload:
                override ||
                (running && req.op === ClefOp.SESSION_BOOTSTRAP && encodeBootstrapReply(true)) ||
                encodeReply(req.op),
            })
          )
        );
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
    storage: {
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => {
        storageMap.set(k, v);
      },
      remove: (k) => {
        storageMap.delete(k);
      },
    },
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
        return "11".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "11".repeat(32),
          signatureHex: "22".repeat(64),
          actor: "test",
        };
      },
    },
    desktop,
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

  const graph = createObjectGraph({
    native,
    capabilities,
    seedBlocks: seedBlocks ?? { [SESSION_ID]: [] },
  });
  const pushDelta = (op: SyncDeltaOp, payload: Uint8Array, topic = SyncTopic.SESSIONS) => {
    if (op !== SyncDeltaOp.REPLAY_COMPLETE) seq += 1n;
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic,
          epoch: 1n,
          seq,
          op,
          sessionId: SESSION_ID,
          payload,
          timestampUnixMs: BigInt(Date.now()),
        })
      )
    );
  };
  return { graph, sentOps, storageMap, pushDelta };
}

describe("Wave 3 Composer ergonomics, mentions, permissions, drafts, and 12px ring", () => {
  it.each([
    ["Review @", "Add context"],
    ["Run $ver", "Skills"],
    ["/plan", "Mount Skill or MCP"],
  ])("dismisses suggestions for only the current edit of %s", async (value, heading) => {
    const { graph } = makeWave3Graph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const input = view.getByRole("textbox");
    const edit = (text: string) => fireEvent.change(input, { target: { value: text } });
    edit(value);
    expect(view.queryByText(heading)).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(view.queryByText(heading)).toBeNull();
    expect(graph.getState().composerDraft).toBe(value);
    edit(value.slice(0, -1));
    edit(value);
    expect(view.queryByText(heading)).toBeTruthy();
    expect(graph.getState().composerReferences).toEqual([]);
    graph.dispose();
  });

  it("attaches only available agents, servers and apps without activating tools", async () => {
    const { graph, pushDelta, sentOps } = makeWave3Graph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: SESSION_ID });
    expect(graph.getState().activeSessionId).toBe(SESSION_ID);
    const activity = (status: SubagentStatus) => {
      const data = create(SubagentActivitySchema, {
        id: "live-1",
        parentSessionId: graph.getState().activeSessionId,
        childSessionId: "session-child",
        role: "Reviewer",
        toolId: "codex",
        status,
      });
      pushDelta(
        SyncDeltaOp.SUBAGENT_UPDATED,
        toBinary(SubagentActivitySchema, data),
        SyncTopic.ORCHESTRATION
      );
    };
    activity(SubagentStatus.RUNNING);
    pushDelta(SyncDeltaOp.REPLAY_COMPLETE, new Uint8Array(), SyncTopic.ORCHESTRATION);
    expect(graph.getState().subagentsBySession[SESSION_ID]?.[0]?.status).toBe("running");
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const input = view.getByRole("textbox");
    function category(label: string) {
      fireEvent.change(input, { target: { value: "Review @" } });
      fireEvent.click(view.getByText(label));
    }
    category("Live agents");
    fireEvent.click(await view.findByText("Reviewer"));
    act(() => activity(SubagentStatus.COMPLETED));
    category("Agents");
    fireEvent.click(view.getByText("Editor"));
    category("MCP servers");
    expect(view.queryByText("Disconnected")).toBeNull();
    fireEvent.click(view.getByText("Catalog"));
    category("Apps");
    const app = await view.findByText("Charts");
    expect(view.queryByText("Video")).toBeNull();
    expect(view.queryByText("Audio")).toBeNull();
    fireEvent.click(app);
    expect(graph.getState().composerReferences.map((item) => item.text)).toEqual([
      "Live agent: Reviewer (session-child)",
      "Agent: Editor (Writing)",
      "MCP server: Catalog",
      "App: Charts (chart)",
    ]);
    category("Live agents");
    expect(view.getByTestId("solir-composer-mention-menu").textContent).not.toContain("Reviewer");
    expect(graph.getState().composerMountedMcps).toEqual([]);
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
    graph.dispose();
  });

  it("keeps private URL fields out of browser references after reopening the picker", async () => {
    const clean = "https://example.org/guide";
    const url = clean + "?token=private#section";
    const { graph, sentOps } = makeWave3Graph(undefined, false, {
      browser: {
        async invoke(request) {
          if (!("tabId" in request)) return { ok: true };
          const { tabId } = request;
          return {
            ok: true,
            activeTabId: tabId,
            tabs: [
              { tabId, url, title: url, mode: "user" },
              { tabId: "different-session", url: clean, title: "Other window" },
            ],
          };
        },
        onEvent: () => () => undefined,
      },
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "browser.openTab", url, mode: "user" });
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const input = view.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Check @" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.change(input, { target: { value: "Check" } });
    fireEvent.change(input, { target: { value: "Check @" } });
    fireEvent.click(view.getByText("Browser tabs"));
    const menu = view.getByTestId("solir-composer-mention-menu");
    expect(menu.textContent).toContain(clean);
    expect(menu.textContent).not.toContain("private");
    expect(menu.textContent).not.toContain("Other window");
    fireEvent.keyDown(input, { key: "Enter" });
    const expected = "Browser tab: " + clean;
    expect(graph.getState().composerReferences).toMatchObject([
      { kind: "browser", label: clean, text: expected },
    ]);
    fireEvent.click(view.getByRole("button", { name: "Preview " + clean }));
    fireEvent.click(view.getByRole("button", { name: "Insert as text" }));
    expect(graph.getState().composerReferences).toEqual([]);
    expect(graph.getState().composerDraft).toContain(expected);
    expect(graph.getState().composerDraft).not.toContain("private");
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
    graph.dispose();
  });

  it("supports @file fuzzy mention insertion and $skill mounting", async () => {
    const { graph } = makeWave3Graph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-w3" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const textarea = view.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "Review @gate" } });
    expect(view.getByTestId("solir-composer-mention-menu")).toBeTruthy();
    expect(view.getByText("gateway.go")).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("Review ");
    const refs = graph.getState().composerReferences;
    expect(refs).toMatchObject([{ kind: "file", text: "@internal/clef/gateway.go" }]);
    expect(view.getByText("gateway.go")).toBeTruthy();
    expect(draftPrompt(textarea.value, refs)).toBe("Review\n\n@internal/clef/gateway.go");
    fireEvent.click(view.getByRole("button", { name: "Remove gateway.go" }));
    expect(graph.getState().composerReferences).toHaveLength(0);

    fireEvent.change(textarea, { target: { value: "Run $ver" } });
    expect(view.getByText("verify-solir")).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(graph.getState().composerMountedSkills).toContain("verify-solir");

    graph.dispose();
  });

  it("wires real /plan mode and /compact RPC without losing textarea identity on seed", async () => {
    const { graph, sentOps } = makeWave3Graph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const textareaBefore = view.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textareaBefore, { target: { value: "/plan" } });
    fireEvent.keyDown(textareaBefore, { key: "Enter" });
    expect(graph.getState().collaborationMode).toBe("plan");

    fireEvent.change(textareaBefore, { target: { value: "/compact" } });
    fireEvent.keyDown(textareaBefore, { key: "Enter" });
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.SESSION_COMPACT);
    });

    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "composer.seedDraft", text: "Seeded cleanly" });
    });
    const textareaAfter = view.getByRole("textbox") as HTMLTextAreaElement;
    expect(textareaAfter).toBe(textareaBefore);
    expect(graph.getState().toastMessage).toBe("Context compaction started.");
    expect(textareaAfter.value).toBe("Seeded cleanly");

    graph.dispose();
  });

  it("uses one send arrow for follow-ups and keeps stop independent", async () => {
    const { graph, sentOps } = makeWave3Graph(undefined, true);
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const input = view.getByRole("textbox") as HTMLTextAreaElement;
    sentOps.length = 0;
    fireEvent.change(input, { target: { value: "Run the checks" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(sentOps).not.toContain(ClefOp.SESSION_QUEUE_UPSERT);
    const arrow = view.container.querySelector("button[type=submit]");
    expect(arrow?.querySelector("svg.lucide-arrow-up")).toBeTruthy();
    expect(graph.getState().isStreaming).toBe(true);
    expect(view.getByRole("button", { name: "Stop generating" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input.value).toBe(""));
    fireEvent.change(input, { target: { value: "Keep the logs" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    await waitFor(() => expect(input.value).toBe(""));
    expect(
      sentOps.filter(
        (op) =>
          op === ClefOp.SESSION_QUEUE_UPSERT ||
          op === ClefOp.SESSION_STEER ||
          op === ClefOp.SESSION_SEND
      )
    ).toEqual([ClefOp.SESSION_QUEUE_UPSERT, ClefOp.SESSION_STEER]);
    graph.dispose();
  });

  it("keeps a draft when the running turn has no identity", async () => {
    const { graph, sentOps, pushDelta } = makeWave3Graph();
    pushDelta(
      SyncDeltaOp.TURN_STARTED,
      toBinary(TurnEventSchema, create(TurnEventSchema, { sessionId: SESSION_ID }))
    );

    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
        <AppearanceSettingsSection />
      </StaveProvider>
    );
    const textarea = view.getByRole("textbox") as HTMLTextAreaElement;
    sentOps.length = 0;
    fireEvent.change(textarea, { target: { value: "Next draft" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("Next draft");
    expect(sentOps).not.toContain(ClefOp.SESSION_QUEUE_UPSERT);
    expect(sentOps).not.toContain(ClefOp.SESSION_STEER);
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
    graph.dispose();
  });

  it("recalls prompt history on ArrowUp, requires text for attached files, and edits user bubbles", async () => {
    const userBlock: StreamBlock = {
      id: "blk-u1",
      sessionId: SESSION_ID,
      role: "user",
      kind: "text",
      content: "Inspect sandbox rules",
      createdAt: "2026-12-14T00:00:00Z",
    };
    const { graph, sentOps } = makeWave3Graph({ [SESSION_ID]: [userBlock] });

    const view = render(
      <StaveProvider graph={graph}>
        <StreamBlockRow blockId="blk-u1" />
        <ComposerDock />
      </StaveProvider>
    );
    const textarea = view.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("Inspect sandbox rules");

    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("");

    fireEvent.click(view.getByTestId("solir-user-edit-btn"));
    expect(textarea.value).toBe("Inspect sandbox rules");

    fireEvent.change(textarea, { target: { value: "" } });
    await act(async () => {
      await graph.dispatcher.dispatch({
        kind: "composer.addAttachment",
        path: "/tmp/uploads/drop-spec.png",
      });
    });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
    expect(graph.getState().composerAttachments).toContain("/tmp/uploads/drop-spec.png");

    graph.dispose();
  });

  it("renders the 12x12 Codex Context Ring and switches between used/left and full summary", async () => {
    const { graph, pushDelta } = makeWave3Graph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "codex" });
    });
    pushDelta(
      SyncDeltaOp.USAGE_UPDATED,
      toBinary(
        ContextUsageSchema,
        create(ContextUsageSchema, {
          cli: "codex",
          model: "gpt-5.4",
          inputTokens: 240_000n,
          cachedTokens: 0n,
          outputTokens: 20_000n,
          totalTokens: 260_000n,
          contextWindow: 400_000n,
        })
      )
    );
    const view = render(
      <StaveProvider graph={graph}>
        <ContextUsageBadge />
      </StaveProvider>
    );
    const svg = view.container.querySelector('svg[viewBox="0 0 12 12"]');
    expect(svg).not.toBeNull();
    const btn = view.container.querySelector('button[data-context-usage="codex"]');
    expect(btn).not.toBeNull();
    if (btn) fireEvent.click(btn);
    expect(document.body.textContent).toContain("65% full");
    expect(document.body.textContent).toContain("260k / 400k tokens used");

    graph.dispose();
  });
});

function renderVersionedChat(responseCount = 0) {
  const first: StreamBlock = {
    id: "message",
    role: "user",
    kind: "text",
    sessionId: SESSION_ID,
    content: "Inspect the table",
    createdAt: "2026-12-14T00:00:00Z",
    meta: {
      eventSeq: 3,
      responseCount,
      responseIndex: Math.max(0, responseCount - 1),
      turnId: "step",
      attachments: ["solir://attachments/test/digest"],
      attachmentNames: ["table.csv"],
    },
  };
  const answer: StreamBlock = {
    ...first,
    id: "answer",
    role: "assistant",
    content: "Saved [table.csv](/tmp/private/table.csv)",
    meta: { eventSeq: 4, turnId: "step" },
  };
  const host = makeWave3Graph({ [SESSION_ID]: [first, answer] });
  const version = (revision: string) =>
    host.pushDelta(
      SyncDeltaOp.SESSION_UPDATED,
      toBinary(
        SessionSchema,
        create(SessionSchema, {
          id: SESSION_ID,
          toolId: "codex",
          projectId: "proj-w3",
          title: "Review",
          lastSeq: 6n,
          revision,
          epoch: BigInt(
            host.graph.getState().sessions.find((s) => s.id === SESSION_ID)?.epoch ?? 0
          ),
        })
      )
    );
  version("reviewed");
  const view = render(
    <StaveProvider graph={host.graph}>
      <TooltipProvider>
        <StreamBlockRow blockId={first.id} />
        <StreamBlockRow blockId={answer.id} />
        <ComposerDock />
        <HistoryDialog />
      </TooltipProvider>
    </StaveProvider>
  );
  const edit = () => fireEvent.click(view.getByTestId("solir-user-edit-btn"));
  return { ...host, version, view, edit };
}

it("keeps an unsent draft separate from editing and ignores IME, repeat and multiline submits", async ({
  onTestFinished,
}) => {
  const { view, edit, graph, sentOps } = renderVersionedChat();
  onTestFinished(() => graph.dispose());
  const draft = view.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "My next idea" } });
  edit();
  const input = await view.findByRole("textbox", { name: "Edit" });
  expect(input).toBe(document.activeElement);
  expect(view.getByText("table.csv", { selector: "bdi" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "Revised" } });
  for (const keys of [
    { shiftKey: true },
    { altKey: true },
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
  ]) {
    fireEvent.keyDown(input, { key: "Enter", ...keys });
  }
  fireEvent.keyDown(input, { key: "Escape" });
  expect(view.queryByTestId("solir-sent-editor")).toBeNull();
  expect(draft.value).toBe("My next idea");
  edit();
  fireEvent.click(await view.findByRole("button", { name: "Copy as new follow-up" }));
  expect(draft.value).toBe("My next idea\n\nInspect the table");
  expect(sentOps).not.toContain(ClefOp.SESSION_REVISE);
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
});

it("requires a second review when newer history arrives and cancels without sending", async ({
  onTestFinished,
}) => {
  const { view, edit, graph, sentOps, version } = renderVersionedChat();
  onTestFinished(() => graph.dispose());
  edit();
  const input = await view.findByRole("textbox", { name: "Edit" });
  fireEvent.change(input, { target: { value: "Update this instead" } });
  act(() => version("newer"));
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(await view.findByRole("button", { name: "Review new messages" }));
  expect(await view.findByRole("button", { name: "Send and remove later messages" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  expect(graph.getState().blocksById["message"]?.content).toBe("Inspect the table");
  expect(sentOps).not.toContain(ClefOp.SESSION_REVISE);
});

it("shows retry consequences and branch destinations without changing the original chat", async ({
  onTestFinished,
}) => {
  const { view, graph, sentOps } = renderVersionedChat();
  onTestFinished(() => graph.dispose());
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  expect((await view.findByRole("dialog")).textContent).toContain("Your files will stay");
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  const branch = view.getAllByRole("button", { name: "Branch chat from here" }).at(-1);
  if (!branch) throw new Error("Missing branch action");
  fireEvent.click(branch);
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Use this workspace");
  expect(dialog.textContent).toContain("Create a new worktree");
  expect(dialog.textContent).not.toContain("/tmp/private/");
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(sentOps).not.toContain(ClefOp.SESSION_FORK);
  expect(sentOps).not.toContain(ClefOp.SESSION_REVISE);
});

it("keeps response controls on the prompt and disables the last arrow", ({ onTestFinished }) => {
  const { graph, view } = renderVersionedChat(3);
  onTestFinished(() => graph.dispose());
  expect(view.getByText("3/3")).toBeTruthy();
  expect(view.getByRole("button", { name: "Previous response" }).hasAttribute("disabled")).toBe(
    false
  );
  expect(view.getByRole("button", { name: "Next response" }).hasAttribute("disabled")).toBe(true);
});

it("locks memory use for existing chats and keeps answer feedback separate from the composer", async ({
  onTestFinished,
}) => {
  const { graph, view, sentOps } = renderVersionedChat();
  onTestFinished(() => graph.dispose());
  fireEvent.click(view.getByRole("button", { name: "Bad response" }));
  const comment = await view.findByPlaceholderText("Add a comment (optional)");
  fireEvent.change(comment, { target: { value: "Missing a step" } });
  fireEvent.click(view.getByRole("button", { name: "Save feedback" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await act(() => graph.dispatcher.dispatch({ kind: "session.bootstrap" }));
  await act(() => graph.dispatcher.dispatch({ kind: "session.notes", action: "memory" }));
  const read = await view.findByRole("switch", { name: "Use memories" });
  expect(read.hasAttribute("disabled")).toBe(true);
  expect(read.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(view.getByRole("switch", { name: "Generate memories" }));
  fireEvent.click(view.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
});

it("keeps unsupported typed commands in the draft and never submits them to an old runtime", async ({
  onTestFinished,
}) => {
  const { graph, sentOps } = makeWave3Graph();
  onTestFinished(() => graph.dispose());
  const view = render(
    <StaveProvider graph={graph}>
      <ComposerDock />
    </StaveProvider>
  );
  const input = view.getByRole("textbox") as HTMLTextAreaElement;
  for (const command of ["/compact", "/image a landscape", "/plan make a list", "/memories"]) {
    fireEvent.change(input, { target: { value: command } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe(command);
    expect(view.queryByText("Mount Skill or MCP")).toBeNull();
    expect(
      view.getByText("This command is unavailable for the current agent or conversation.")
    ).toBeTruthy();
  }
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
  expect(sentOps).not.toContain(ClefOp.SESSION_COMPACT);
  fireEvent.change(input, { target: { value: "plain text" } });
  expect(
    view.queryByText("This command is unavailable for the current agent or conversation.")
  ).toBeNull();
});

const proposalMcpHint = "Project suggestions can use skills. MCP references are text only.";

async function renderProposalComposer() {
  const boot = fromBinary(BootstrapResponseSchema, encodeBootstrapReply());
  const project = boot.projects[0];
  if (!project) throw new Error("Missing project");
  project.mainSessionId = SESSION_ID;
  const { graph, sentOps } = makeWave3Graph(undefined, false, {}, async (op) => {
    if (op === ClefOp.SESSION_BOOTSTRAP) return toBinary(BootstrapResponseSchema, boot);
  });
  afterTest(() => graph.dispose());
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "session.bootstrap" });
  await dispatch({ kind: "composer.setMode", mode: "propose" });
  expect(graph.getState().composerMode).toBe("propose");
  const view = render(
    <StaveProvider graph={graph}>
      <ComposerDock />
    </StaveProvider>
  );
  const input = view.getByRole("textbox");
  const edit = (value: string) => fireEvent.change(input, { target: { value } });
  return { view, input, edit, dispatch, state: graph.getState, sentOps };
}

it("keeps project suggestions limited to commands and skills in the slash picker", async () => {
  const { view, input, edit, dispatch, state, sentOps } = await renderProposalComposer();
  edit("/catalog");
  expect(view.getByText("Commands and skills")).toBeTruthy();
  expect(view.getByText("No matching commands or skills")).toBeTruthy();
  expect(view.getByText(proposalMcpHint)).toBeTruthy();
  expect(view.queryByText("Catalog")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state().composerDraft).toBe("/catalog");
  expect(state().composerMountedMcps).toEqual([]);
  edit("/verify-solir");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state().composerMountedSkills).toEqual(["verify-solir"]);
  expect(view.getByRole("button", { name: "Remove verify-solir" })).toBeTruthy();
  await act(() => dispatch({ kind: "composer.toggleMcp", name: "Catalog" }));
  expect(state().toastMessage).toBe(proposalMcpHint);
  expect(state().composerMountedMcps).toEqual([]);
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
});

it("keeps MCP mentions as insertable text in project suggestions", async () => {
  const { view, edit, state, sentOps } = await renderProposalComposer();
  edit("Review @");
  fireEvent.click(view.getByText("MCP servers"));
  fireEvent.click(view.getByText("Catalog"));
  fireEvent.click(view.getByRole("button", { name: "Preview Catalog" }));
  expect(view.getByText(proposalMcpHint)).toBeTruthy();
  expect(view.queryByRole("button", { name: "Mount MCP server" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Insert as text" }));
  expect(state().composerDraft).toContain("MCP server: Catalog");
  expect(state().composerDraft).not.toContain("private-config");
  expect(state().composerMountedMcps).toEqual([]);
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
});

it("supports ordinary mounts and never presents inactive MCPs as running in suggestions", async () => {
  const { view, input, edit, dispatch, state, sentOps } = await renderProposalComposer();
  const mode = (value: "read" | "propose") =>
    act(() => dispatch({ kind: "composer.setMode", mode: value }));
  await mode("read");
  edit("/catalog");
  expect(view.getByText("Mount Skill or MCP")).toBeTruthy();
  expect(view.getByText("Catalog")).toBeTruthy();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state().composerMountedMcps).toEqual(["Catalog"]);
  const pill = () => view.queryByRole("button", { name: "Remove Catalog" });
  expect(pill()).toBeTruthy();
  await mode("propose");
  expect(pill()).toBeNull();
  await mode("read");
  expect(pill()).toBeTruthy();
  await mode("propose");
  await act(() => dispatch({ kind: "composer.toggleMcp", name: "Catalog" }));
  expect(state().composerMountedMcps).toEqual([]);
  await mode("read");
  edit("Check @");
  fireEvent.click(view.getByText("MCP servers"));
  fireEvent.click(view.getByText("Catalog"));
  fireEvent.click(view.getByRole("button", { name: "Preview Catalog" }));
  fireEvent.click(view.getByRole("button", { name: "Mount MCP server" }));
  expect(state().composerMountedMcps).toEqual(["Catalog"]);
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
});

async function renderEmbeddedThread(pendingFork = false) {
  const id = "project-worker";
  const boot = fromBinary(BootstrapResponseSchema, encodeBootstrapReply());
  boot.projects[0]!.mainSessionId = SESSION_ID;
  boot.sessions.push(
    create(SessionSchema, {
      ...boot.sessions[0]!,
      id,
      parentSessionId: SESSION_ID,
      title: "Inspect parser",
      lastSeq: 2n,
    })
  );
  const message: StreamBlock = {
    id: "child-answer",
    sessionId: id,
    role: "assistant",
    kind: "text",
    content: "Found the parser.",
    createdAt: "2026-12-14T00:00:00Z",
    meta: { eventSeq: 2, turnId: "worker-turn" },
  };
  const blocks = { [SESSION_ID]: [], [id]: [message] };
  const { graph, sentOps } = makeWave3Graph(blocks, false, {}, async (op) => {
    if (op === ClefOp.SESSION_BOOTSTRAP) return toBinary(BootstrapResponseSchema, boot);
    if (op === ClefOp.SESSION_QUEUE_LIST)
      return toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, {
          sessionId: id,
          items: [{ sessionId: id, id: "queued", prompt: "Check errors" }],
        })
      );
  });
  afterTest(() => graph.dispose());
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "session.bootstrap" });
  if (pendingFork) {
    await dispatch({ kind: "session.select", sessionId: id });
    await dispatch({ kind: "history.action", action: "fork" });
    await dispatch({ kind: "session.select", sessionId: SESSION_ID });
  }
  const viewKey = graph.getState().sessionViewKey;
  await dispatch({ kind: "project.threads", viewKey, id, pane: "threads" });
  const row = projectThreads(graph.getState()).find((r) => r.id === id);
  if (!row) throw new Error("Missing project thread");
  const view = render(
    <StaveProvider graph={graph}>
      <TooltipProvider>
        <ProjectThreadDetail row={row} compact={false} />
      </TooltipProvider>
    </StaveProvider>
  );
  return { view, graph, id, sentOps };
}

it("keeps a pending full-chat branch dialog out of the embedded project thread", async () => {
  const { view, sentOps, graph, id } = await renderEmbeddedThread(true);
  expect(await view.findByTestId("solir-composer-queue-tray")).toBeTruthy();
  expect(graph.getState().historyActions[id]?.mode).toBe("fork");
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByRole("button", { name: "Open Chat" })).toBeTruthy();
  await act(() => graph.dispatcher.dispatch({ kind: "ui.toggleSummary", open: false }));
  expect(view.queryByRole("button", { name: "Open Chat" })).toBeNull();
  expect(graph.getState().historyActions[id]?.mode).toBe("fork");
  expect(sentOps).not.toContain(ClefOp.SESSION_FORK);
});

it("keeps branch commands out of the embedded project thread and opens the same draft in full", async () => {
  const { view, sentOps, graph, id } = await renderEmbeddedThread();
  expect(await view.findByText("Found the parser.")).toBeTruthy();
  expect(await view.findByTestId("solir-composer-queue-tray")).toBeTruthy();
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Edit" })).toBeTruthy();
  for (const name of [
    "Branch chat from here",
    "Side Chat",
    "Open in side chat",
    "Add to main chat",
  ])
    expect(view.queryByRole("button", { name })).toBeNull();
  const input = view.getByRole("textbox", { name: "Side Chat input" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "/" } });
  expect(view.getByText("/plan")).toBeTruthy();
  expect(view.queryByText("/fork")).toBeNull();
  expect(view.queryByText("/side")).toBeNull();
  for (const command of [
    "/side",
    "/side inspect parser",
    "/fork",
    "/fork inspect parser",
    "/Fork",
  ]) {
    fireEvent.change(input, { target: { value: command } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe(command);
    expect(view.getByText(/This command is unavailable/)).toBeTruthy();
    expect(view.queryByRole("dialog")).toBeNull();
  }
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
  expect(sentOps).not.toContain(ClefOp.SESSION_FORK);
  fireEvent.change(input, { target: { value: "Review the parser" } });
  fireEvent.click(view.getByRole("button", { name: "Open Chat" }));
  await waitFor(() => expect(graph.getState().activeSessionId).toBe(id));
  expect(graph.getState().composerDraft).toBe("Review the parser");
  expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
});

it("honors an alternative adapter and queues the alternate shortcut without native steer", async ({
  onTestFinished,
}) => {
  const boot = fromBinary(BootstrapResponseSchema, encodeBootstrapReply(true));
  const runtime = boot.clis[0]!;
  runtime.id = "other";
  runtime.capabilities!.steer = CapabilityMode.FALLBACK;
  runtime.capabilities!.imageInput = CapabilityMode.FALLBACK;
  runtime.capabilities!.negotiatesImageInput = true;
  boot.sessions[0]!.toolId = "other";
  boot.sessions[0]!.latestRun!.toolId = "other";
  const { graph, sentOps } = makeWave3Graph(undefined, true, {}, async (op) => {
    if (op === ClefOp.SESSION_BOOTSTRAP) return toBinary(BootstrapResponseSchema, boot);
  });
  onTestFinished(() => graph.dispose());
  await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
  const view = render(
    <StaveProvider graph={graph}>
      <ComposerDock />
    </StaveProvider>
  );
  const input = view.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "a follow-up" } });
  fireEvent.keyDown(input, { key: "Enter", metaKey: true });
  await waitFor(() => expect(sentOps).toContain(ClefOp.SESSION_QUEUE_UPSERT));
  expect(sentOps).not.toContain(ClefOp.SESSION_STEER);
});

it("ignores a late compaction receipt after the session revision changes", async ({
  onTestFinished,
}) => {
  let complete: (bytes: Uint8Array) => void;
  const pending = new Promise<Uint8Array>((resolve) => {
    complete = resolve;
  });
  const { graph, sentOps, pushDelta } = makeWave3Graph(undefined, false, {}, async (op) => {
    if (op === ClefOp.SESSION_COMPACT) return pending;
  });
  onTestFinished(() => graph.dispose());
  await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
  const cmd = { kind: "session.compact", sessionId: SESSION_ID } as const;
  const first = graph.dispatcher.dispatch(cmd);
  await waitFor(() => expect(sentOps).toContain(ClefOp.SESSION_COMPACT));
  await graph.dispatcher.dispatch(cmd);
  pushDelta(
    SyncDeltaOp.SESSION_UPDATED,
    toBinary(
      SessionSchema,
      create(SessionSchema, { id: SESSION_ID, toolId: "claude", revision: "replaced", epoch: 2n })
    )
  );
  pushDelta(SyncDeltaOp.REPLAY_COMPLETE, new Uint8Array());
  const revision = graph.getState().sessions.find((s) => s.id === SESSION_ID)?.revision;
  complete!(encodeReply(ClefOp.SESSION_COMPACT));
  expect(revision).toBe("replaced");
  await first;
  expect(sentOps.filter((op) => op === ClefOp.SESSION_COMPACT)).toHaveLength(1);
  expect(graph.getState().toastMessage).not.toBe("Context compaction started.");
});

it.each([
  [CapabilityMode.FALLBACK, false, "One or more images will be sent as paths only."],
  [CapabilityMode.FALLBACK, true, "Image support is checked when sending."],
  [CapabilityMode.UNSPECIFIED, false, "Image support is unknown."],
  [CapabilityMode.NATIVE, false, ""],
] as const)(
  "projects image delivery from the wire %s negotiated %s",
  async (mode, negotiated, hint) => {
    const boot = fromBinary(BootstrapResponseSchema, encodeBootstrapReply());
    const caps = boot.clis[0]!.capabilities!;
    caps.imageInput = mode;
    caps.localImageInput = CapabilityMode.FALLBACK;
    caps.negotiatesImageInput = negotiated;
    const { graph } = makeWave3Graph(undefined, false, {}, async (op) => {
      if (op === ClefOp.SESSION_BOOTSTRAP) return toBinary(BootstrapResponseSchema, boot);
    });
    try {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({
        kind: "composer.uploadAttachment",
        filename: "diagram.png",
        contentBase64: "iVBORw0KGgo=",
        mediaType: "image/png",
      });
      const view = render(
        <StaveProvider graph={graph}>
          <ComposerDock />
        </StaveProvider>
      );
      const notice = view.container.querySelector("output");
      if (hint) expect(notice?.textContent).toContain(hint);
      else expect(notice).toBeNull();
      await act(() =>
        graph.dispatcher.dispatch({
          kind: "composer.addAttachment",
          path: "/tmp/uploads/local.jpg",
        })
      );
      expect(view.getByText(/One or more images will be sent as paths only/)).toBeTruthy();
    } finally {
      graph.dispose();
    }
  }
);

it.for(["opencode", "qwen", "grok", "dsh"])(
  "uses only the current %s negotiation and resets it on replacement",
  async (tool, { onTestFinished }) => {
    const boot = fromBinary(BootstrapResponseSchema, encodeBootstrapReply());
    const cli = boot.clis[0]!;
    cli.id = tool;
    const caps = cli.capabilities!;
    caps.imageInput = CapabilityMode.FALLBACK;
    caps.negotiatesImageInput = true;
    const session = boot.sessions[0]!;
    session.toolId = cli.id;
    session.model = "auto";
    if (tool === "opencode") session.model = "first";
    cli.models = ["static-model"];
    session.agentCapabilities = {
      ...caps,
      models: ["first", "second"],
      currentModel: "first",
      currentEffort: "low",
      effortLevels: ["low", "medium"],
      plan: CapabilityMode.UNSUPPORTED,
      negotiatesImageInput: false,
    };
    const { graph, pushDelta } = makeWave3Graph(undefined, false, {}, async (op) => {
      if (op === ClefOp.SESSION_BOOTSTRAP) return toBinary(BootstrapResponseSchema, boot);
    });
    onTestFinished(() => graph.dispose());
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const state = graph.getState();
    expect(state.selectedModel).toBe(session.model);
    const active = state.sessions.find((row) => row.id === SESSION_ID);
    expect(runtimeModel(sessionRuntime(state.clis[0], active), state.selectedModel)).toBe("first");
    expect(sessionRuntime(state.clis[0], active)?.models).toEqual(["first", "second"]);
    expect(sessionRuntime(state.clis[0], active)?.effortLevels).toEqual(["low", "medium"]);
    expect(sessionRuntime(state.clis[0], active, "second")?.effortLevels).toEqual([]);
    expect(state.clis[0]?.models).toEqual(["static-model"]);
    expect(supportsAgentFeature(state, "plan")).toBe(false);
    expect(imageDelivery(state)).toBe("path");
    expect(imageDelivery({ ...state, selectedModel: "second" })).toBe("negotiated");
    expect(imageDelivery({ ...state, selectedCli: "other" })).toBe("unknown");
    session.epoch = 2n;
    session.agentCapabilities.imageInput = CapabilityMode.NATIVE;
    pushDelta(SyncDeltaOp.SESSION_UPDATED, toBinary(SessionSchema, session));
    pushDelta(SyncDeltaOp.REPLAY_COMPLETE, new Uint8Array());
    expect(imageDelivery(graph.getState())).toBe("native");
    session.epoch = 1n;
    session.agentCapabilities = undefined;
    pushDelta(SyncDeltaOp.SESSION_UPDATED, toBinary(SessionSchema, session));
    pushDelta(SyncDeltaOp.REPLAY_COMPLETE, new Uint8Array());
    expect(imageDelivery(graph.getState())).toBe("native");
    session.epoch = 3n;
    pushDelta(SyncDeltaOp.SESSION_UPDATED, toBinary(SessionSchema, session));
    pushDelta(SyncDeltaOp.REPLAY_COMPLETE, new Uint8Array());
    expect(imageDelivery(graph.getState())).toBe("negotiated");
  }
);

const nextMessage = "Check this in both layouts.";
async function predictionComposer(compact = false) {
  const { graph, sentOps, storageMap } = makeWave3Graph(undefined, false, {}, async (op) => {
    if (op === ClefOp.SESSION_BOOTSTRAP) {
      const boot = fromBinary(BootstrapResponseSchema, encodeBootstrapReply(true));
      const features = boot.clis[0]?.capabilities;
      const run = boot.sessions[0]?.latestRun;
      if (!features || !run) throw new Error("No current runtime");
      features.promptPrediction = CapabilityMode.NATIVE;
      run.status = "done";
      return toBinary(BootstrapResponseSchema, boot);
    }
    if (op === ClefOp.SESSION_PREDICTION)
      return toBinary(
        SessionPredictionResponseSchema,
        create(SessionPredictionResponseSchema, {
          runId: "running-turn",
          text: nextMessage,
          expiresAtUnixMs: BigInt(Date.now() + 600000),
        })
      );
    return;
  });
  afterTest(() => graph.dispose());
  await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
  await graph.dispatcher.dispatch({ kind: "ui.showPredictions", enabled: true });
  if (compact)
    await graph.dispatcher.dispatch({
      kind: "workspace.setFullComposerCollapsed",
      collapsed: false,
    });
  const view = render(
    <StaveProvider graph={graph}>
      {compact && <FullModeCompactComposer />}
      {!compact && <ComposerDock />}
    </StaveProvider>
  );
  const box = view.getByRole("textbox");
  await view.findByText(nextMessage);
  return { graph, view, box, sentOps, storageMap };
}

describe("editable composer predictions", () => {
  it.each(["Tab", "ArrowRight", "Enter"])("accepts once with %s without sending", async (key) => {
    const { graph, view, box, sentOps, storageMap } = await predictionComposer();
    expect(view.queryByText("Press Tab to accept")).toBeTruthy();
    expect(graph.getState().composerDraft).toBe("");
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(graph.getState().composerDraft).toBe("");
    fireEvent.keyDown(box, { key });
    fireEvent.keyDown(box, { key, repeat: true });
    expect(view.queryByText("Press Tab to accept")).toBeNull();
    expect(graph.getState().composerDraft).toBe(nextMessage);
    expect(storageMap.get("accepted-prediction")).toBe("true");
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
    fireEvent.change(box, { target: { value: "" } });
    expect(view.queryByText(nextMessage)).toBeNull();
    expect(sentOps.filter((op) => op === ClefOp.SESSION_PREDICTION)).toHaveLength(1);
  });

  it("defers to an IME and dismisses with Escape", async () => {
    const { graph, view, box } = await predictionComposer();
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(view.queryByText(nextMessage)).toBeNull();
    fireEvent.compositionEnd(box);
    expect(view.queryByText(nextMessage)).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(view.queryByText(nextMessage)).toBeNull();
    expect(graph.getState().composerDraft).toBe("");
  });

  it("uses the shared draft in compact mode", async () => {
    const { graph, view, box, sentOps } = await predictionComposer(true);
    expect(view.queryByText("Press Tab to accept")).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(graph.getState().composerDraft).toBe(nextMessage);
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
  });

  it("accepts mobile spaces through native beforeinput", async () => {
    const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
    afterTest(() => agent.mockRestore());
    const { graph, view, box, sentOps } = await predictionComposer();
    expect(view.queryByText("Space to accept")).toBeTruthy();
    fireEvent(
      box,
      new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "\u3000",
        cancelable: true,
        bubbles: true,
      })
    );
    expect(graph.getState().composerDraft).toBe(nextMessage);
    expect(sentOps).not.toContain(ClefOp.SESSION_SEND);
  });
});
