import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  ContextUsageSchema,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  ProjectDiffResponseSchema,
  ProjectSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptResponseSchema,
  SessionQueueListResponseSchema,
  SessionSchema,
  SessionSteerResponseSchema,
  SetPermissionModeRequestSchema,
  SkillInfoSchema,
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
import { ComposerDock } from "../components/ComposerDock";
import { ContextUsageBadge } from "../components/ContextUsageBadge";
import { StreamBlockRow } from "../components/StreamBlockRow";
import { AppearanceSettingsSection } from "../components/settings/SettingsGeneralSections";

afterEach(cleanup);

const SESSION_ID = "sess-solir-welcome";

function encodeBootstrapReply(): Uint8Array {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      projects: [
        create(ProjectSchema, {
          id: "proj-w3",
          name: "Solir",
          dir: "/tmp/solir",
          branch: "main",
          coordinatorTool: "codex",
          mainSessionId: SESSION_ID,
        }),
      ],
      sessions: [
        create(SessionSchema, {
          id: SESSION_ID,
          title: "Wave 3 Thread",
          projectId: "proj-w3",
          toolId: "codex",
        }),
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
  [ClefOp.SESSION_COMPACT]: () =>
    toBinary(TurnEventSchema, create(TurnEventSchema, { sessionId: SESSION_ID })),
  [ClefOp.SETTINGS_SET_PERMISSION_MODE]: () =>
    toBinary(SetPermissionModeRequestSchema, create(SetPermissionModeRequestSchema, {})),
};

function encodeReply(op: number): Uint8Array {
  const fn = REPLY_ENCODERS[op];
  if (fn) return fn();
  return new Uint8Array();
}

function makeWave3Graph(seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>) {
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
        emit(
          toArrayBuffer(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: encodeReply(req.op),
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

  const graph = createObjectGraph({ native, capabilities, seedBlocks });
  const pushDelta = (op: SyncDeltaOp, payload: Uint8Array) => {
    seq += 1n;
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.SESSIONS,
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

describe("Wave 3 Composer ergonomics, mentions, permissions, steer/queue, and 12px ring", () => {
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
    expect(textarea.value).toBe("Review @internal/clef/gateway.go ");

    fireEvent.change(textarea, { target: { value: "Run $ver" } });
    expect(view.getByText("verify-solir")).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(graph.getState().composerMountedSkills).toContain("verify-solir");

    graph.dispose();
  });

  it("wires real /plan mode and /compact RPC without losing textarea identity on seed", async () => {
    const { graph, sentOps } = makeWave3Graph();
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
    expect(textareaAfter.value).toBe("Seeded cleanly");

    graph.dispose();
  });

  it("steers on Enter and inverts to queue on Tab while streaming, respecting Settings preference", async () => {
    const { graph, sentOps, storageMap, pushDelta } = makeWave3Graph();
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

    fireEvent.change(textarea, { target: { value: "Focus on auth tests first" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.SESSION_STEER);
    });

    fireEvent.change(textarea, { target: { value: "Then update docs" } });
    fireEvent.keyDown(textarea, { key: "Tab" });
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.SESSION_QUEUE_UPSERT);
    });

    fireEvent.click(view.getByText("Queue for next turn"));
    expect(graph.getState().followUpQueueMode).toBe("queue");
    expect(storageMap.get("follow-up-queue-mode")).toBe("queue");

    sentOps.length = 0;
    fireEvent.change(textarea, { target: { value: "Queued by Enter now" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.SESSION_QUEUE_UPSERT);
    });

    graph.dispose();
  });

  it("recalls prompt history on ArrowUp, supports attachment-only send, and edits user bubbles", async () => {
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
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.SESSION_SEND);
    });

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
