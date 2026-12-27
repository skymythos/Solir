import { afterEach, describe, expect, it } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  CheckToolUpdatesRequestSchema,
  ClefOp,
  FRAME_KIND,
  ListToolsResponseSchema,
  RateLimitHitNoticeSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxDriverKind,
  SandboxProfileDeleteRequestSchema,
  SandboxProfileDeleteResponseSchema,
  SandboxProfileSetActiveRequestSchema,
  SandboxProfileSetFailoverRequestSchema,
  SandboxProfileUpsertRequestSchema,
  SandboxSettingsSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  ToolSource,
  UpgradeToolRequestSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerPortalDock } from "../components/portal/ComposerPortalDock";
import { HostCliDiscoveryCard } from "../components/settings/general/HostCliDiscoveryCard";
import { SandboxProfilesCard } from "../components/settings/general/SandboxProfilesCard";

afterEach(cleanup);

function makeWave2AHarness() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sent: RpcRequest[] = [];
  let seq = 0n;

  const futureCooldown = BigInt(Math.floor(Date.now() / 1000) + 1800);
  let activeProfileId = "default";
  let profiles: Array<{
    id: string;
    name: string;
    homePath: string;
    priority: number;
    emailHint: string;
    cooldownUntilUnix: bigint;
    cooldownReason: string;
    authenticatedTools: { [key: string]: boolean };
  }> = [
    {
      id: "default",
      name: "Personal",
      homePath: "/tmp/sb/profiles/default/home",
      priority: 1,
      emailHint: "me@personal.dev",
      cooldownUntilUnix: futureCooldown,
      cooldownReason: "5h window exhausted",
      authenticatedTools: { claude: true, codex: true },
    },
    {
      id: "work-backup",
      name: "Work Backup",
      homePath: "/tmp/sb/profiles/work-backup/home",
      priority: 2,
      emailHint: "me@work.dev",
      cooldownUntilUnix: 0n,
      cooldownReason: "",
      authenticatedTools: { claude: true, codex: false },
    },
  ];
  let autoSwitchByTool: { [key: string]: boolean } = { claude: false, codex: false };
  let claudeUpdateAvailable = true;
  let claudeVersion = "1.2.0";

  const emitFrame = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const respond = (reqId: string, payload: Uint8Array) => {
    emitFrame(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
  };

  const buildSandboxProto = () =>
    create(SandboxSettingsSchema, {
      rootPath: "/tmp/sb",
      driver: SandboxDriverKind.OS_NATIVE,
      activeProfileId,
      profiles,
      discovery: { allowPathScan: true, allowAuthCheck: true, grantedAtUnix: 1n },
      autoSwitchByTool,
      defaultCooldownSeconds: 300,
    });

  const buildToolsProto = () =>
    create(ListToolsResponseSchema, {
      discoveryEnabled: true,
      miseDetected: false,
      tools: [
        {
          id: "claude",
          name: "Claude Code",
          installed: true,
          source: ToolSource.HOST,
          binaryPath: "/opt/homebrew/bin/claude",
          version: claudeVersion,
          authenticated: true,
          loginHint: "claude auth login",
          latestVersion: "1.3.0",
          updateAvailable: claudeUpdateAvailable,
          releaseNotesUrl: "https://example.com/claude/v1.3.0",
          checkedAtUnix: 1700000000n,
          upgradeMethod: "homebrew",
        },
        {
          id: "codex",
          name: "OpenAI Codex",
          installed: true,
          source: ToolSource.DESKTOP_APP,
          binaryPath: "/Applications/ChatGPT.app/Contents/Resources/codex",
          version: "0.9.0",
          authenticated: true,
          loginHint: "codex login",
          latestVersion: "0.10.0",
          updateAvailable: true,
          releaseNotesUrl: "https://example.com/chatgpt-desktop",
          checkedAtUnix: 1700000000n,
          upgradeMethod: "desktop_app",
        },
      ],
    });

  const handleOp = (req: RpcRequest) => {
    if (req.op === ClefOp.SESSION_BOOTSTRAP) {
      respond(
        req.reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            sessions: [{ id: "sess-solir-welcome", title: "Account", toolId: "claude" }],
            daemonEpoch: 1n,
            daemonPublicKeyHex: "aa",
            sandbox: buildSandboxProto(),
            tools: buildToolsProto().tools,
          })
        )
      );
      return;
    }
    if (req.op === ClefOp.SANDBOX_PROFILE_UPSERT) {
      const body = fromBinary(SandboxProfileUpsertRequestSchema, req.payload);
      const id = body.id || "team-alt";
      profiles = [
        ...profiles,
        {
          id,
          name: body.name,
          homePath: `/tmp/sb/profiles/${id}/home`,
          priority: body.priority,
          emailHint: body.emailHint,
          cooldownUntilUnix: 0n,
          cooldownReason: "",
          authenticatedTools: {},
        },
      ];
      respond(req.reqId, toBinary(SandboxSettingsSchema, buildSandboxProto()));
      return;
    }
    if (req.op === ClefOp.SANDBOX_PROFILE_DELETE) {
      const body = fromBinary(SandboxProfileDeleteRequestSchema, req.payload);
      profiles = profiles.filter((p) => p.id !== body.id);
      respond(
        req.reqId,
        toBinary(
          SandboxProfileDeleteResponseSchema,
          create(SandboxProfileDeleteResponseSchema, { id: body.id, deleted: true })
        )
      );
      return;
    }
    if (req.op === ClefOp.SANDBOX_PROFILE_SET_ACTIVE) {
      const body = fromBinary(SandboxProfileSetActiveRequestSchema, req.payload);
      activeProfileId = body.profileId;
      respond(req.reqId, toBinary(SandboxSettingsSchema, buildSandboxProto()));
      return;
    }
    if (req.op === ClefOp.SANDBOX_PROFILE_SET_FAILOVER) {
      const body = fromBinary(SandboxProfileSetFailoverRequestSchema, req.payload);
      autoSwitchByTool = { ...autoSwitchByTool, [body.toolId]: body.autoSwitch };
      respond(req.reqId, toBinary(SandboxSettingsSchema, buildSandboxProto()));
      return;
    }
    if (req.op === ClefOp.TOOLS_CHECK_UPDATES) {
      respond(req.reqId, toBinary(ListToolsResponseSchema, buildToolsProto()));
      return;
    }
    if (req.op === ClefOp.TOOLS_UPGRADE) {
      claudeVersion = "1.3.0";
      claudeUpdateAvailable = false;
      respond(req.reqId, toBinary(ListToolsResponseSchema, buildToolsProto()));
      return;
    }
    respond(req.reqId, new Uint8Array());
  };

  const replyReplayComplete = (helloPayload: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, {
      kind: FRAME_KIND.SYNC_HELLO,
      payload: helloPayload,
    });
    for (const cursor of hello.cursors) {
      emitFrame(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: cursor.topic,
          epoch: cursor.epoch,
          seq: cursor.lastSeq,
          op: SyncDeltaOp.REPLAY_COMPLETE,
          payload: toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: cursor.topic,
              epoch: cursor.epoch,
              lastSeq: cursor.lastSeq,
              replayedCount: 0,
            })
          ),
        })
      );
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          replyReplayComplete(f.payload);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sent.push(req);
        handleOp(req);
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
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const emitRateLimit = (autoSwitched: boolean) => {
    seq += 1n;
    const payload = toBinary(
      RateLimitHitNoticeSchema,
      create(RateLimitHitNoticeSchema, {
        sessionId: "sess-solir-welcome",
        toolId: "claude",
        exhaustedProfileId: "default",
        exhaustedProfileName: "Personal",
        resetAtUnix: BigInt(Math.floor(Date.now() / 1000) + 1200),
        nextCandidateProfileId: "work-backup",
        nextCandidateProfileName: "Work Backup",
        autoSwitchEnabled: autoSwitched,
        autoSwitched,
        message: "Usage cap reached for Personal.",
      })
    );
    emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq,
        op: SyncDeltaOp.RATE_LIMIT_HIT,
        sessionId: "sess-solir-welcome",
        payload,
        timestampUnixMs: BigInt(Date.now()),
      })
    );
  };

  return {
    graph: createObjectGraph({ native, capabilities }),
    sent,
    emitRateLimit,
  };
}

describe("Wave 2A UI: Multi-Account Profiles, Rate-Limit Portal Card, and CLI Updater", () => {
  it("renders SandboxProfilesCard with cooldown badge, profile CRUD, and opt-in failover toggle", async () => {
    const { graph, sent } = makeWave2AHarness();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={graph}>
        <SandboxProfilesCard />
      </StaveProvider>
    );

    expect(screen.getByTestId("solir-profile-active-badge-default")).toBeTruthy();
    expect(screen.getByTestId("solir-profile-cooldown-badge-default")).toBeTruthy();
    expect(screen.getByText("me@personal.dev")).toBeTruthy();
    expect(screen.getByText("me@work.dev")).toBeTruthy();

    const defaultDeleteBtn = screen.getByTestId(
      "solir-profile-delete-default"
    ) as HTMLButtonElement;
    expect(defaultDeleteBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId("solir-profile-activate-work-backup"));
    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.SANDBOX_PROFILE_SET_ACTIVE);
      expect(req).toBeTruthy();
      expect(fromBinary(SandboxProfileSetActiveRequestSchema, req!.payload).profileId).toBe(
        "work-backup"
      );
      expect(screen.getByTestId("solir-profile-active-badge-work-backup")).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId("solir-profile-name-input"), {
      target: { value: "Team Alt" },
    });
    fireEvent.change(screen.getByTestId("solir-profile-email-input"), {
      target: { value: "alt@team.dev" },
    });
    fireEvent.click(screen.getByTestId("solir-profile-add-btn"));

    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.SANDBOX_PROFILE_UPSERT);
      expect(req).toBeTruthy();
      const decoded = fromBinary(SandboxProfileUpsertRequestSchema, req!.payload);
      expect(decoded.name).toBe("Team Alt");
      expect(decoded.emailHint).toBe("alt@team.dev");
      expect(screen.getByTestId("solir-profile-row-team-alt")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("solir-profile-failover-switch-claude"));
    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.SANDBOX_PROFILE_SET_FAILOVER);
      expect(req).toBeTruthy();
      const decoded = fromBinary(SandboxProfileSetFailoverRequestSchema, req!.payload);
      expect(decoded.toolId).toBe("claude");
      expect(decoded.autoSwitch).toBe(true);
    });

    fireEvent.click(screen.getByTestId("solir-profile-delete-team-alt"));
    await waitFor(() => {
      expect(sent.some((r) => r.op === ClefOp.SANDBOX_PROFILE_DELETE)).toBe(true);
      expect(screen.queryByTestId("solir-profile-row-team-alt")).toBeNull();
    });

    graph.dispose();
  });

  it("renders PortalRateLimitCard for manual switch+resume, inline auto-switch toggle, and auto-switched notice", async () => {
    const { graph, sent, emitRateLimit } = makeWave2AHarness();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={graph}>
        <ComposerPortalDock />
      </StaveProvider>
    );

    act(() => {
      emitRateLimit(false);
    });

    await waitFor(() => {
      expect(screen.getByTestId("solir-portal-rate-limit-card")).toBeTruthy();
    });
    expect(screen.getByTestId("solir-rate-limit-profile-badge").textContent).toBe("Personal");
    expect(screen.getByTestId("solir-rate-limit-reset-time")).toBeTruthy();
    expect(screen.getByText("Usage cap reached for Personal.")).toBeTruthy();

    fireEvent.click(screen.getByTestId("solir-rate-limit-autoswitch-toggle"));
    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.SANDBOX_PROFILE_SET_FAILOVER);
      expect(req).toBeTruthy();
      expect(fromBinary(SandboxProfileSetFailoverRequestSchema, req!.payload).autoSwitch).toBe(
        true
      );
    });

    const switchBtn = screen.getByTestId("solir-rate-limit-switch-resume-btn");
    expect(switchBtn.textContent).toContain("Switch to Work Backup & Resume");
    fireEvent.click(switchBtn);

    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.SANDBOX_PROFILE_SET_ACTIVE);
      expect(req).toBeTruthy();
      const decoded = fromBinary(SandboxProfileSetActiveRequestSchema, req!.payload);
      expect(decoded.profileId).toBe("work-backup");
      expect(decoded.sessionId).toBe("sess-solir-welcome");
      expect(decoded.resumeAfterSwitch).toBe(true);
      expect(screen.queryByTestId("solir-portal-rate-limit-card")).toBeNull();
    });

    act(() => {
      emitRateLimit(true);
    });

    await waitFor(() => {
      expect(screen.getByTestId("solir-portal-rate-limit-card")).toBeTruthy();
    });
    expect(
      screen.getByText(
        "Automatically switched from Personal to Work Backup and resumed this session."
      )
    ).toBeTruthy();
    expect(screen.queryByTestId("solir-rate-limit-switch-resume-btn")).toBeNull();

    fireEvent.click(screen.getByTestId("solir-rate-limit-dismiss-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("solir-portal-rate-limit-card")).toBeNull();
    });

    graph.dispose();
  });

  it("renders HostCliDiscoveryCard Check for Updates, update badges, runnable Update button, and Desktop App hint", async () => {
    const { graph, sent } = makeWave2AHarness();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={graph}>
        <HostCliDiscoveryCard />
      </StaveProvider>
    );

    fireEvent.click(screen.getByTestId("solir-tools-check-updates-btn"));
    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.TOOLS_CHECK_UPDATES);
      expect(req).toBeTruthy();
      expect(fromBinary(CheckToolUpdatesRequestSchema, req!.payload).forceRefresh).toBe(true);
    });

    expect(screen.getByTestId("solir-tool-update-badge-claude").textContent).toBe(
      "v1.2.0 -> v1.3.0"
    );
    expect(screen.getByTestId("solir-tool-update-badge-codex").textContent).toBe(
      "v0.9.0 -> v0.10.0"
    );

    const desktopHint = screen.getByTestId("solir-tool-desktop-update-hint-codex");
    expect(desktopHint.textContent).toContain("Update via Desktop App");
    expect(screen.queryByTestId("solir-tool-upgrade-codex")).toBeNull();

    fireEvent.click(screen.getByTestId("solir-tool-upgrade-claude"));
    await waitFor(() => {
      const req = sent.find((r) => r.op === ClefOp.TOOLS_UPGRADE);
      expect(req).toBeTruthy();
      expect(fromBinary(UpgradeToolRequestSchema, req!.payload).toolId).toBe("claude");
      expect(screen.queryByTestId("solir-tool-update-badge-claude")).toBeNull();
    });

    graph.dispose();
  });
});
