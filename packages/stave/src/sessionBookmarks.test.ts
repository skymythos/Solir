import { describe, expect, it } from "vitest";
import {
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  PurgeArchivedSessionsResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  createObjectGraph,
  parseExternalAppIntent,
  parseSessionBookmarks,
  TIMELINE_BOOKMARKS_STORAGE_KEY,
  toggleSessionBookmark,
} from "./index";

function createStorageBackedGraph(backingStorage: Map<string, string>) {
  const listeners = new Set<(frame: ArrayBuffer) => void>();

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.SESSION_PURGE_ARCHIVED) {
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
                PurgeArchivedSessionsResponseSchema,
                create(PurgeArchivedSessionsResponseSchema, {
                  deletedSessionIds: ["sess-archived"],
                })
              ),
            })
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
    storage: {
      getString: (key) => backingStorage.get(key) ?? null,
      setString: (key, value) => {
        backingStorage.set(key, value);
      },
      remove: (key) => {
        backingStorage.delete(key);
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
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "ab".repeat(64),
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

  return createObjectGraph({ native, capabilities });
}

describe("sessionBookmarks state & persistence", () => {
  it("parses valid JSON, skips malformed payloads, deduplicates ids, and prunes empty entries", () => {
    expect(parseSessionBookmarks(null)).toEqual({});
    expect(parseSessionBookmarks("{not-json")).toEqual({});
    expect(parseSessionBookmarks('["bad"]')).toEqual({});
    expect(
      parseSessionBookmarks(
        JSON.stringify({
          s1: ["blk-1", "blk-1", "  ", 42, "blk-2"],
          s2: [],
          "   ": ["blk-x"],
        })
      )
    ).toEqual({
      s1: ["blk-1", "blk-2"],
    });
  });

  it("toggles bookmarks on and removes session key when last bookmark is removed", () => {
    const added = toggleSessionBookmark({}, "s1", "blk-1");
    expect(added).toEqual({ s1: ["blk-1"] });

    const addedSecond = toggleSessionBookmark(added, "s1", "blk-2");
    expect(addedSecond).toEqual({ s1: ["blk-1", "blk-2"] });

    const removedFirst = toggleSessionBookmark(addedSecond, "s1", "blk-1");
    expect(removedFirst).toEqual({ s1: ["blk-2"] });

    const removedLast = toggleSessionBookmark(removedFirst, "s1", "blk-2");
    expect(removedLast).toEqual({});
  });

  it("hydrates from native.storage, persists block.toggleBookmark, and prunes on purge", async () => {
    const backing = new Map<string, string>([
      [
        TIMELINE_BOOKMARKS_STORAGE_KEY,
        JSON.stringify({
          "sess-1": ["blk-old"],
          "sess-archived": ["blk-dead"],
        }),
      ],
    ]);

    const graphA = createStorageBackedGraph(backing);
    expect(graphA.getState().bookmarkedBlockIdsBySession).toEqual({
      "sess-1": ["blk-old"],
      "sess-archived": ["blk-dead"],
    });

    await graphA.dispatcher.dispatch({
      kind: "block.toggleBookmark",
      sessionId: "sess-1",
      blockId: "blk-new",
    });

    expect(graphA.getState().bookmarkedBlockIdsBySession["sess-1"]).toEqual(["blk-old", "blk-new"]);

    const graphB = createStorageBackedGraph(backing);
    expect(graphB.getState().bookmarkedBlockIdsBySession["sess-1"]).toEqual(["blk-old", "blk-new"]);

    await graphB.dispatcher.dispatch({
      kind: "session.purgeArchived",
      sessionIds: ["sess-archived"],
    });

    expect(graphB.getState().bookmarkedBlockIdsBySession["sess-archived"]).toBeUndefined();
    expect(backing.get(TIMELINE_BOOKMARKS_STORAGE_KEY)).toBe(
      JSON.stringify({ "sess-1": ["blk-old", "blk-new"] })
    );

    await graphB.dispatcher.dispatch({
      kind: "block.toggleBookmark",
      sessionId: "sess-1",
      blockId: "blk-old",
    });
    await graphB.dispatcher.dispatch({
      kind: "block.toggleBookmark",
      sessionId: "sess-1",
      blockId: "blk-new",
    });
    expect(backing.has(TIMELINE_BOOKMARKS_STORAGE_KEY)).toBe(false);

    graphA.dispose();
    graphB.dispose();
  });

  it("validates external block.toggleBookmark intents at L0 boundary", () => {
    expect(
      parseExternalAppIntent({
        kind: "block.toggleBookmark",
        sessionId: "sess-1",
        blockId: "blk-1",
      })
    ).toEqual({
      kind: "block.toggleBookmark",
      sessionId: "sess-1",
      blockId: "blk-1",
    });

    expect(() =>
      parseExternalAppIntent({
        kind: "block.toggleBookmark",
        sessionId: "sess-1",
      })
    ).toThrow(/L0 intent parse error/);
  });
});
