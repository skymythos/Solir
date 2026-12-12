import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  PurgeArchivedSessionsRequestSchema,
  PurgeArchivedSessionsResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { ArchiveSettingsSection } from "../components/settings/ArchiveSettingsSection";
import { StaveProvider } from "../primitives/StaveContext";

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

type MockUiSession = { title: string; cli: string; archived: boolean };

function purgeMockUiArchivedSessions(
  archivedSessions: Map<string, MockUiSession>,
  sessionIds: readonly string[]
): string[] {
  let targets: Set<string> | null = null;
  if (sessionIds.length > 0) {
    targets = new Set(sessionIds);
  }
  const deletedSessionIds: string[] = [];
  for (const [sid, item] of archivedSessions.entries()) {
    if (!item.archived) continue;
    if (targets && !targets.has(sid)) continue;
    deletedSessionIds.push(sid);
    archivedSessions.delete(sid);
  }
  return deletedSessionIds;
}

function makeArchiveUiGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const purgeCalls: (readonly string[])[] = [];
  const archivedSessions = new Map<string, MockUiSession>([
    ["sess-active", { title: "Active Chat", cli: "claude", archived: false }],
    ["sess-arch-1", { title: "Archived One", cli: "codex", archived: true }],
    ["sess-arch-2", { title: "Archived Two", cli: "claude", archived: true }],
    ["sess-arch-3", { title: "Archived Three", cli: "agy", archived: true }],
  ]);

  const rpcHandlers: Readonly<Record<number, (reqId: string, payload: Uint8Array) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (reqId) => {
      emitResponse(
        listeners,
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            daemonPublicKeyHex: "aa",
            projects: [
              {
                id: "proj-arch",
                name: "Archived Repo",
                dir: "/tmp/archived-repo",
                branch: "main",
                coordinatorTool: "claude",
                archived: true,
              },
            ],
            sessions: Array.from(archivedSessions.entries()).map(([id, item]) => ({
              id,
              title: item.title,
              toolId: item.cli,
              archived: item.archived,
              updatedAt: "2026-12-12T04:05:32Z",
            })),
          })
        )
      );
    },
    [ClefOp.SESSION_PURGE_ARCHIVED]: (reqId, payload) => {
      const parsed = fromBinary(PurgeArchivedSessionsRequestSchema, payload);
      purgeCalls.push(parsed.sessionIds);
      const deletedSessionIds = purgeMockUiArchivedSessions(archivedSessions, parsed.sessionIds);
      emitResponse(
        listeners,
        reqId,
        toBinary(
          PurgeArchivedSessionsResponseSchema,
          create(PurgeArchivedSessionsResponseSchema, { deletedSessionIds })
        )
      );
    },
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        rpcHandlers[req.op]?.(req.reqId, req.payload);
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

  return { graph: createObjectGraph({ native, capabilities }), purgeCalls };
}

describe("ArchiveSettingsSection fast archived session cleanup", () => {
  afterEach(() => {
    cleanup();
  });

  it("clears all archived chats via confirmation dialog while keeping archived projects", async () => {
    const { graph, purgeCalls } = makeArchiveUiGraph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={graph}>
        <ArchiveSettingsSection />
      </StaveProvider>
    );

    expect(screen.getByText("Archived Repo")).toBeTruthy();
    expect(screen.getByText("Archived One")).toBeTruthy();
    expect(screen.getByText("Archived Two")).toBeTruthy();
    expect(screen.getByText("Archived Three")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear All" }));
    expect(screen.getByText("Clear all archived chats?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(purgeCalls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Clear All" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Permanently" }));

    await waitFor(() => {
      expect(purgeCalls).toEqual([[]]);
      expect(screen.getByText("No archived quick chats")).toBeTruthy();
      expect(screen.getByText("Archived Repo")).toBeTruthy();
      expect(graph.getState().sessions.map((s) => s.id)).toEqual(["sess-active"]);
    });

    graph.dispose();
  });

  it("supports select-all toggle and selective batch deletion", async () => {
    const { graph, purgeCalls } = makeArchiveUiGraph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={graph}>
        <ArchiveSettingsSection />
      </StaveProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Select All" }));
    expect(screen.getByRole("button", { name: "Deselect All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Selected (3)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Deselect All" }));
    expect(screen.getByRole("button", { name: "Select All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear All" })).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Select Archived One"));
    fireEvent.click(screen.getByLabelText("Select Archived Three"));
    fireEvent.click(screen.getByRole("button", { name: "Delete Selected (2)" }));

    expect(screen.getByText("Delete 2 archived chats?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Permanently" }));

    await waitFor(() => {
      expect(purgeCalls).toEqual([["sess-arch-1", "sess-arch-3"]]);
      expect(screen.queryByText("Archived One")).toBeNull();
      expect(screen.queryByText("Archived Three")).toBeNull();
      expect(screen.getByText("Archived Two")).toBeTruthy();
      expect(screen.getByText("Archived Repo")).toBeTruthy();
    });

    graph.dispose();
  });
});
