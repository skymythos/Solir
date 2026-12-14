import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  ImChannelDeleteRequestSchema,
  ImChannelDeleteResponseSchema,
  ImChannelEntrySchema,
  ImChannelsListResponseSchema,
  ImChannelToggleRequestSchema,
  ImChannelUpsertRequestSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  UpdaterStatusResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type ImChannelEntry,
  type ImChannelUpsertRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ConnectorSettingsSection } from "../components/settings/ConnectorSettingsSection";
import { SettingsPage } from "../components/settings/SettingsPage";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

function resolveConnectionState(enabled: boolean): string {
  if (enabled) return "connected";
  return "disabled";
}

function buildToggledImEntry(
  prev: ImChannelEntry | undefined,
  id: string,
  enabled: boolean
): ImChannelEntry {
  const connectionState = resolveConnectionState(enabled);
  if (!prev) return create(ImChannelEntrySchema, { id, enabled, connectionState });
  return create(ImChannelEntrySchema, { ...prev, id, enabled, connectionState });
}

function makeImUpdaterGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const rawPayloads: Uint8Array[] = [];
  const upsertRequests: ImChannelUpsertRequest[] = [];
  const savedSecrets: Array<{ readonly key: string; readonly value: string }> = [];
  const deletedSecrets: string[] = [];
  const channelStore = new Map<string, ImChannelEntry>();
  let nextSeq = 1;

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

  const emitSyncDelta = (op: SyncDeltaOp, payload: Uint8Array, seq: bigint) => {
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.EXTENSIBILITY,
          epoch: 1n,
          seq,
          op,
          sessionId: "",
          payload,
        })
      )
    );
  };

  const rpcHandlers: Readonly<Record<number, (payload: Uint8Array) => Uint8Array>> = {
    [ClefOp.IM_CHANNELS_LIST]: () =>
      toBinary(
        ImChannelsListResponseSchema,
        create(ImChannelsListResponseSchema, {
          channels: Array.from(channelStore.values()),
        })
      ),
    [ClefOp.IM_CHANNEL_UPSERT]: (payload) => {
      const req = fromBinary(ImChannelUpsertRequestSchema, payload);
      upsertRequests.push(req);
      const id = req.id || `im-chan-${nextSeq++}`;
      const entry = create(ImChannelEntrySchema, {
        id,
        provider: req.provider,
        displayName: req.displayName,
        appId: req.appId,
        defaultChatId: req.defaultChatId,
        defaultProjectId: req.defaultProjectId,
        locale: req.locale,
        enabled: req.enabled,
        allowNonRedlineApproval: req.allowNonRedlineApproval,
        hasCredentials: Boolean(req.credentialKeyRef),
        connectionState: resolveConnectionState(req.enabled),
        lastError: "",
        updatedAt: "2026-12-14T10:10:00Z",
      });
      channelStore.set(id, entry);
      return toBinary(ImChannelEntrySchema, entry);
    },
    [ClefOp.IM_CHANNEL_TOGGLE]: (payload) => {
      const req = fromBinary(ImChannelToggleRequestSchema, payload);
      const updated = buildToggledImEntry(channelStore.get(req.id), req.id, req.enabled);
      channelStore.set(req.id, updated);
      return toBinary(ImChannelEntrySchema, updated);
    },
    [ClefOp.IM_CHANNEL_DELETE]: (payload) => {
      const req = fromBinary(ImChannelDeleteRequestSchema, payload);
      channelStore.delete(req.id);
      return toBinary(
        ImChannelDeleteResponseSchema,
        create(ImChannelDeleteResponseSchema, { id: req.id, deleted: true })
      );
    },
    [ClefOp.UPDATER_CHECK]: () =>
      toBinary(
        UpdaterStatusResponseSchema,
        create(UpdaterStatusResponseSchema, {
          currentVersion: "1.0.0",
          latestVersion: "1.2.0",
          updateAvailable: true,
          verifiedDualPqc: true,
          stagedVersion: "1.2.0",
          status: "staged",
          detail: "Verified TUF metadata with Ed25519 + ML-DSA-87",
          checkedAt: "2026-12-14T10:12:00Z",
        })
      ),
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        rawPayloads.push(req.payload);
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
      async hasKey(key: string) {
        return savedSecrets.some((entry) => entry.key === key);
      },
      async setSecret(key: string, value: string) {
        savedSecrets.push({ key, value });
      },
      async deleteSecret(key: string) {
        deletedSecrets.push(key);
      },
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
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  return {
    graph,
    sentOps,
    rawPayloads,
    upsertRequests,
    savedSecrets,
    deletedSecrets,
    emitSyncDelta,
  };
}

describe("Stage C IM Channels and PQC Updater settings UI", () => {
  it("creates, edits, toggles, and deletes outbound IM channels while keeping secrets exclusively in OS Keychain", async () => {
    const env = makeImUpdaterGraph();
    const view = render(
      <StaveProvider graph={env.graph}>
        <ConnectorSettingsSection />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-im-channels-card")).toBeTruthy();
    expect(view.getByTestId("solir-im-empty")).toBeTruthy();
    expect(view.getByTestId("solir-pqc-updater-card")).toBeTruthy();

    fireEvent.change(view.getByTestId("solir-im-provider-select"), {
      target: { value: "slack" },
    });
    fireEvent.change(view.getByTestId("solir-im-name-input"), {
      target: { value: "Incident Socket" },
    });
    fireEvent.change(view.getByTestId("solir-im-appid-input"), {
      target: { value: "A0999888" },
    });
    fireEvent.change(view.getByTestId("solir-im-chatid-input"), {
      target: { value: "C0123456" },
    });
    fireEvent.change(view.getByTestId("solir-im-credential-input"), {
      target: { value: "xapp-top-secret-token-999" },
    });
    fireEvent.click(view.getByTestId("solir-im-non-redline-toggle"));
    fireEvent.click(view.getByTestId("solir-im-submit"));

    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.IM_CHANNEL_UPSERT);
      expect(env.savedSecrets).toHaveLength(1);
    });

    const createdId = env.upsertRequests[0]!.id;
    expect(createdId).toBeTruthy();
    expect(env.savedSecrets[0]).toEqual({
      key: `im:${createdId}:secret`,
      value: "xapp-top-secret-token-999",
    });
    expect(env.upsertRequests[0]?.credentialKeyRef).toBe(`im:${createdId}:secret`);
    expect(env.upsertRequests[0]?.provider).toBe("slack");
    expect(env.upsertRequests[0]?.allowNonRedlineApproval).toBe(true);

    const decoder = new TextDecoder();
    for (const wireBytes of env.rawPayloads) {
      expect(decoder.decode(wireBytes)).not.toContain("xapp-top-secret-token-999");
    }

    const row = await view.findByTestId(`solir-im-channel-${createdId}`);
    expect(within(row).getByText("Incident Socket")).toBeTruthy();
    expect(within(row).getByText("Slack Socket Mode")).toBeTruthy();
    expect(within(row).getByTestId(`solir-im-state-${createdId}`).textContent).toBe("Connected");
    expect(within(row).getByTestId(`solir-im-keychain-badge-${createdId}`)).toBeTruthy();
    expect(within(row).getByText("Non-Redline Approvals")).toBeTruthy();

    fireEvent.click(within(row).getByTestId(`solir-im-edit-${createdId}`));
    fireEvent.change(view.getByTestId("solir-im-provider-select"), {
      target: { value: "dingtalk" },
    });
    fireEvent.change(view.getByTestId("solir-im-name-input"), {
      target: { value: "DingTalk Release Stream" },
    });
    fireEvent.click(view.getByTestId("solir-im-submit"));

    await waitFor(() => {
      expect(within(row).getByText("DingTalk Release Stream")).toBeTruthy();
      expect(within(row).getByText("DingTalk Stream")).toBeTruthy();
    });

    fireEvent.click(within(row).getByTestId(`solir-im-toggle-${createdId}`));
    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.IM_CHANNEL_TOGGLE);
      expect(within(row).getByTestId(`solir-im-state-${createdId}`).textContent).toBe("Disabled");
    });

    fireEvent.click(within(row).getByTestId(`solir-im-delete-${createdId}`));
    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.IM_CHANNEL_DELETE);
      expect(view.queryByTestId(`solir-im-channel-${createdId}`)).toBeNull();
      expect(view.getByTestId("solir-im-empty")).toBeTruthy();
      expect(env.deletedSecrets).toContain(`im:${createdId}:secret`);
    });

    env.graph.dispose();
  });

  it("displays dual PQC signature posture, runs updater.check, and reflects live sync deltas", async () => {
    const env = makeImUpdaterGraph();
    const view = render(
      <StaveProvider graph={env.graph}>
        <SettingsPage />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "Cloud Connector" }));
    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.IM_CHANNELS_LIST);
      expect(view.getByTestId("solir-pqc-updater-card")).toBeTruthy();
    });

    const updaterCard = view.getByTestId("solir-pqc-updater-card");
    expect(within(updaterCard).getByTestId("solir-updater-pqc-badge").textContent).toContain(
      "Ed25519 + FIPS 204 ML-DSA-87"
    );
    expect(within(updaterCard).getByTestId("solir-updater-verified-badge").textContent).toBe(
      "Awaiting Verification"
    );

    fireEvent.click(within(updaterCard).getByTestId("solir-updater-check-btn"));

    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.UPDATER_CHECK);
      expect(within(updaterCard).getByTestId("solir-updater-current-version").textContent).toBe(
        "1.0.0"
      );
      expect(within(updaterCard).getByTestId("solir-updater-latest-version").textContent).toBe(
        "1.2.0"
      );
      expect(within(updaterCard).getByTestId("solir-updater-staged-version").textContent).toBe(
        "1.2.0"
      );
      expect(within(updaterCard).getByTestId("solir-updater-verified-badge").textContent).toBe(
        "Dual-Signature Verified"
      );
      expect(within(updaterCard).getByTestId("solir-updater-status-badge").textContent).toBe(
        "Staged for restart"
      );
      expect(within(updaterCard).getByTestId("solir-updater-detail").textContent).toContain(
        "Verified TUF metadata"
      );
    });

    env.emitSyncDelta(
      SyncDeltaOp.IM_UPDATED,
      toBinary(
        ImChannelsListResponseSchema,
        create(ImChannelsListResponseSchema, {
          channels: [
            {
              id: "im-feishu-sync",
              provider: "feishu",
              displayName: "Feishu Live Bot",
              appId: "cli_live",
              enabled: true,
              hasCredentials: true,
              connectionState: "error",
              lastError: "ws handshake timeout",
            },
          ],
        })
      ),
      1n
    );

    await waitFor(() => {
      const syncedRow = view.getByTestId("solir-im-channel-im-feishu-sync");
      expect(within(syncedRow).getByText("Feishu WS")).toBeTruthy();
      expect(within(syncedRow).getByTestId("solir-im-state-im-feishu-sync").textContent).toBe(
        "Error"
      );
      expect(within(syncedRow).getByText("ws handshake timeout")).toBeTruthy();
    });

    env.graph.dispose();
  });
});
