import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  UserInputQuestionSchema,
  UserInputOptionSchema,
  UserInputReplySchema,
  UserInputRequestSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type StreamBlock,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerPortalDock } from "../components/portal/ComposerPortalDock";

afterEach(cleanup);

function makePortalGraph(seedBlocks: readonly StreamBlock[] = []) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentFrames: Uint8Array[] = [];

  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const bytes = new Uint8Array(frame);
      sentFrames.push(bytes);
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
          signatureHex: "cd".repeat(64),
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

  const graph = createObjectGraph({
    native,
    capabilities,
    seedBlocks: { "sess-solir-welcome": seedBlocks },
  });
  return { graph, emitToClient, sentFrames };
}

describe("ComposerPortalDock priority, reverse userInput RPC, approvals, and plan CTA", () => {
  it("keeps a diff with no line counts accessible", async () => {
    const { graph } = makePortalGraph([
      {
        id: "rename",
        sessionId: "sess-solir-welcome",
        role: "assistant",
        kind: "diff",
        content: "",
        meta: { filePath: "icon.png", added: 0, deleted: 0 },
        createdAt: "2026-12-13T12:00:00Z",
      },
    ]);
    render(
      <StaveProvider graph={graph}>
        <ComposerPortalDock />
      </StaveProvider>
    );
    fireEvent.click(screen.getByTestId("solir-portal-diff-pill"));
    await waitFor(() => expect(graph.getState().workbenchTab).toBe("diff"));
    graph.dispose();
  });

  it("handles reverse USER_INPUT_REQUEST RPC end-to-end and hides non-blocking pills while active", async () => {
    const diffBlock: StreamBlock = {
      id: "blk-diff-1",
      sessionId: "sess-solir-welcome",
      role: "assistant",
      kind: "diff",
      content: "+ok\n",
      meta: { filePath: "app.ts", added: 4, deleted: 1 },
      createdAt: "2026-12-13T12:00:00Z",
    };
    const { graph, emitToClient, sentFrames } = makePortalGraph([diffBlock]);

    render(
      <StaveProvider graph={graph}>
        <ComposerPortalDock />
      </StaveProvider>
    );

    expect(screen.getByTestId("solir-portal-diff-pill")).toBeTruthy();

    const uiReqPayload = toBinary(
      UserInputRequestSchema,
      create(UserInputRequestSchema, {
        requestId: "req-ui-1",
        sessionId: "sess-solir-welcome",
        runId: "run-1",
        questions: [
          create(UserInputQuestionSchema, {
            id: "q-auth",
            header: "Auth Mode",
            question: "Which auth provider should we wire?",
            allowOther: true,
            maskInput: false,
            options: [
              create(UserInputOptionSchema, { label: "OAuth", description: "Recommended" }),
              create(UserInputOptionSchema, { label: "API Key", description: "Manual key" }),
            ],
          }),
        ],
      })
    );
    emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
        reqId: "kreq-ui-1",
        op: ClefOp.USER_INPUT_REQUEST,
        payload: uiReqPayload,
      })
    );

    await waitFor(() => {
      expect(screen.getByTestId("solir-portal-user-input-card")).toBeTruthy();
    });
    expect(screen.queryByTestId("solir-portal-diff-pill")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /OAuth/i }));
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    await waitFor(() => {
      expect(screen.queryByTestId("solir-portal-user-input-card")).toBeNull();
    });

    const lastSent = sentFrames[sentFrames.length - 1];
    expect(lastSent).toBeDefined();
    if (!lastSent) return;
    const { frames } = decodeBinaryFramesChunked(lastSent);
    const rpcRes = decodeProtoFrame(RpcResponseSchema, frames[0]!);
    expect(rpcRes.reqId).toBe("kreq-ui-1");
    expect(rpcRes.ok).toBe(true);
    const reply = fromBinary(UserInputReplySchema, rpcRes.payload);
    expect(reply.dismissed).toBe(false);
    expect(reply.answers["q-auth"]?.answers).toEqual(["OAuth"]);
    graph.dispose();
  });

  it("preserves multi-select answers and clears them on dismissal or replacement", async ({
    onTestFinished,
  }) => {
    const { graph, emitToClient, sentFrames } = makePortalGraph();
    onTestFinished(() => graph.dispose());
    render(
      <StaveProvider graph={graph}>
        <ComposerPortalDock />
      </StaveProvider>
    );
    const ask = (requestId: string) =>
      emitToClient(
        encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
          reqId: requestId,
          op: ClefOp.USER_INPUT_REQUEST,
          payload: toBinary(
            UserInputRequestSchema,
            create(UserInputRequestSchema, {
              requestId,
              sessionId: "sess-solir-welcome",
              runId: "run-1",
              questions: [
                {
                  id: "files",
                  question: "What should we check?",
                  multiSelect: true,
                  allowOther: true,
                  options: [{ label: "Code" }, { label: "Tests" }, { label: "Docs" }],
                },
              ],
            })
          ),
        })
      );
    const reply = async () => {
      await waitFor(() => expect(screen.queryByTestId("solir-portal-user-input-card")).toBeNull());
      const bytes = sentFrames.at(-1);
      if (!bytes) throw new Error("missing reply");
      const { frames } = decodeBinaryFramesChunked(bytes);
      const res = decodeProtoFrame(RpcResponseSchema, frames[0]!);
      return fromBinary(UserInputReplySchema, res.payload);
    };
    ask("pick");
    await screen.findByText("Select all that apply");
    for (const label of ["Tests", "Code", "Docs", "Code"]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
    }
    expect(screen.getByRole("button", { name: "Code" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Builds  " } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect((await reply()).answers["files"]?.answers).toEqual(["Tests", "Docs", "Builds"]);
    ask("again");
    const tests = await screen.findByRole("button", { name: "Tests" });
    expect(tests.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(tests);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    const dismissed = await reply();
    expect(dismissed.dismissed).toBe(true);
    expect(Object.keys(dismissed.answers)).toHaveLength(0);
  });

  it("renders Implement this plan CTA when a proposed_plan block completes and dispatches build mode", async () => {
    const planBlock: StreamBlock = {
      id: "blk-plan-1",
      sessionId: "sess-solir-welcome",
      role: "assistant",
      kind: "text",
      content: "1. Update schema\n2. Add UI",
      meta: { phase: "proposed_plan" },
      createdAt: "2026-12-13T12:00:00Z",
    };
    const { graph } = makePortalGraph([planBlock]);
    await graph.dispatcher.dispatch({ kind: "composer.setCollaborationMode", mode: "plan" });

    render(
      <StaveProvider graph={graph}>
        <ComposerPortalDock />
      </StaveProvider>
    );

    const cta = screen.getByTestId("solir-portal-plan-cta-card");
    expect(cta).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Implement this plan/i }));

    await waitFor(() => {
      expect(graph.getState().collaborationMode).toBe("default");
      expect(graph.getState().dismissedPlanBlockIds["blk-plan-1"]).toBe(true);
    });
    graph.dispose();
  });
});
