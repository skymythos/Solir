import {
  ClefOp,
  SandboxGetRequestSchema,
  SandboxProfileDeleteRequestSchema,
  SandboxProfileDeleteResponseSchema,
  SandboxProfileListResponseSchema,
  SandboxProfileSetActiveRequestSchema,
  SandboxProfileSetFailoverRequestSchema,
  SandboxProfileUpsertRequestSchema,
  SandboxSettingsSchema,
  type RateLimitHitSummary,
} from "@solir/protocol";
import { mapSandboxProfileListPatch, mapSandboxSettings } from "../clef/mappers";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { StaveState } from "../state/types";
import { runWithErrorToast, type ControllerContext } from "./types";

type SandboxProfileHandlers = Pick<
  ParsedIntentRegistry,
  | "sandbox.profileList"
  | "sandbox.profileUpsert"
  | "sandbox.profileDelete"
  | "sandbox.profileSetActive"
  | "sandbox.profileSetFailover"
  | "rateLimit.dismiss"
>;

function omitRateLimitSession(
  map: StaveState["rateLimitHitBySession"],
  sessionId: string | undefined
): StaveState["rateLimitHitBySession"] {
  if (!sessionId || !map[sessionId]) return map;
  const next = { ...map };
  delete next[sessionId];
  return next;
}

function removeDeletedProfile(state: StaveState, profileId: string): Partial<StaveState> {
  if (!state.sandbox) return {};
  const remaining = state.sandbox.profiles.filter((p) => p.id !== profileId);
  let activeProfileId = state.sandbox.activeProfileId;
  if (activeProfileId === profileId) {
    activeProfileId = remaining[0]?.id ?? "default";
  }
  return {
    sandbox: {
      ...state.sandbox,
      activeProfileId,
      profiles: remaining,
    },
  };
}

function syncRateLimitAutoSwitch(
  map: StaveState["rateLimitHitBySession"],
  toolId: string,
  autoSwitch: boolean
): StaveState["rateLimitHitBySession"] {
  let changed = false;
  const next: Record<string, RateLimitHitSummary> = { ...map };
  for (const [sid, hit] of Object.entries(map)) {
    if (hit.toolId === toolId && hit.autoSwitchEnabled !== autoSwitch) {
      next[sid] = { ...hit, autoSwitchEnabled: autoSwitch };
      changed = true;
    }
  }
  if (!changed) return map;
  return next;
}

export function createSandboxProfileHandlers(ctx: ControllerContext): SandboxProfileHandlers {
  return {
    "sandbox.profileList": () =>
      runWithErrorToast(ctx, "Failed to load account profiles", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_PROFILE_LIST,
          reqSchema: SandboxGetRequestSchema,
          reqInit: {},
          resSchema: SandboxProfileListResponseSchema,
        });
        ctx.store.setState((s) => ({
          sandbox: mapSandboxProfileListPatch(s.sandbox, res),
        }));
      }),
    "sandbox.profileUpsert": (intent) =>
      runWithErrorToast(ctx, "Failed to save account profile", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_PROFILE_UPSERT,
          reqSchema: SandboxProfileUpsertRequestSchema,
          reqInit: {
            id: intent.id ?? "",
            name: intent.name,
            priority: intent.priority,
            emailHint: intent.emailHint ?? "",
          },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState({ sandbox: mapSandboxSettings(res) });
        ctx.showToast(`Saved profile ${intent.name}`);
      }),
    "sandbox.profileDelete": (intent) =>
      runWithErrorToast(ctx, "Failed to delete account profile", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_PROFILE_DELETE,
          reqSchema: SandboxProfileDeleteRequestSchema,
          reqInit: { id: intent.id },
          resSchema: SandboxProfileDeleteResponseSchema,
        });
        if (!res.deleted) return;
        ctx.store.setState((s) => removeDeletedProfile(s, res.id || intent.id));
        ctx.showToast("Removed account profile");
      }),
    "sandbox.profileSetActive": (intent) =>
      runWithErrorToast(ctx, "Failed to switch active profile", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_PROFILE_SET_ACTIVE,
          reqSchema: SandboxProfileSetActiveRequestSchema,
          reqInit: {
            profileId: intent.profileId,
            sessionId: intent.sessionId ?? "",
            resumeAfterSwitch: intent.resumeAfterSwitch,
          },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState((s) => ({
          sandbox: mapSandboxSettings(res),
          rateLimitHitBySession: omitRateLimitSession(s.rateLimitHitBySession, intent.sessionId),
        }));
      }),
    "sandbox.profileSetFailover": (intent) =>
      runWithErrorToast(ctx, "Failed to update failover policy", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_PROFILE_SET_FAILOVER,
          reqSchema: SandboxProfileSetFailoverRequestSchema,
          reqInit: {
            toolId: intent.toolId,
            autoSwitch: intent.autoSwitch,
            failoverProfileIds: [...(intent.failoverProfileIds ?? [])],
            defaultCooldownSeconds: intent.defaultCooldownSeconds ?? 0,
          },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState((s) => ({
          sandbox: mapSandboxSettings(res),
          rateLimitHitBySession: syncRateLimitAutoSwitch(
            s.rateLimitHitBySession,
            intent.toolId,
            intent.autoSwitch
          ),
        }));
      }),
    "rateLimit.dismiss": (intent) => {
      ctx.store.setState((s) => ({
        rateLimitHitBySession: omitRateLimitSession(s.rateLimitHitBySession, intent.sessionId),
      }));
    },
  };
}
