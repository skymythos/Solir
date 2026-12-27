import {
  ClefOp,
  UpdaterCheckRequestSchema,
  UpdaterStageRequestSchema,
  UpdaterStageResponseSchema,
  UpdaterStatusResponseSchema,
  type UpdaterStatusSummary,
} from "@solir/protocol";
import { mapUpdaterStatus } from "../clef/extensibilityMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

const updaterStatus = { idle: "idle", error: "error", staged: "staged" } as const;

type ExtensibilityUpdaterHandlers = Pick<ParsedIntentRegistry, "updater.check" | "updater.stage">;

async function runWithUpdaterBusy(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ updaterBusy: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ updaterBusy: false });
  }
}

async function handleUpdaterCheck(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"updater.check">
): Promise<void> {
  await runWithUpdaterBusy(ctx, "Failed to check signed updates", async () => {
    const status = mapUpdaterStatus(
      await ctx.clef.call({
        op: ClefOp.UPDATER_CHECK,
        reqSchema: UpdaterCheckRequestSchema,
        reqInit: {
          manifestJson: intent.manifestJson ?? "",
          channel: intent.channel ?? "",
        },
        resSchema: UpdaterStatusResponseSchema,
      })
    );
    ctx.store.setState({ updaterStatus: status });
    if (status.updateAvailable) {
      ctx.showToast(`Signed update ${status.latestVersion} available`);
      return;
    }
    ctx.showToast("Solir is up to date");
  });
}

const EMPTY_UPDATER_STATUS: UpdaterStatusSummary = {
  currentVersion: "",
  latestVersion: "",
  updateAvailable: false,
  verifiedDualPqc: false,
  status: updaterStatus.idle,
};

function mergeStagedUpdaterStatus(
  prev: UpdaterStatusSummary | null,
  res: {
    readonly staged: boolean;
    readonly version: string;
    readonly stageDir: string;
    readonly detail: string;
  }
): UpdaterStatusSummary {
  const base = prev ?? EMPTY_UPDATER_STATUS;
  const detail = res.detail || base.detail;
  if (!res.staged) {
    return { ...base, status: updaterStatus.error, detail };
  }
  const version = res.version || base.stagedVersion || base.latestVersion;
  return {
    ...base,
    latestVersion: base.latestVersion || version,
    updateAvailable: true,
    verifiedDualPqc: true,
    stagedVersion: version || undefined,
    stageDir: res.stageDir || undefined,
    status: updaterStatus.staged,
    detail,
  };
}

async function handleUpdaterStage(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"updater.stage">
): Promise<void> {
  await runWithUpdaterBusy(ctx, "Failed to stage signed update", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.UPDATER_STAGE,
      reqSchema: UpdaterStageRequestSchema,
      reqInit: {
        manifestJson: intent.manifestJson,
        bundlePath: intent.bundlePath,
        ed25519SigHex: intent.ed25519SigHex ?? "",
        mlDsa87SigHex: intent.mlDsa87SigHex ?? "",
        ed25519PubHex: intent.ed25519PubHex ?? "",
        mlDsa87PubHex: intent.mlDsa87PubHex ?? "",
      },
      resSchema: UpdaterStageResponseSchema,
    });
    ctx.store.setState((s) => ({
      updaterStatus: mergeStagedUpdaterStatus(s.updaterStatus, res),
    }));
    if (res.staged) {
      ctx.showToast(`Staged signed update ${res.version}`);
      return;
    }
    ctx.showToast(res.detail || "Failed to stage signed update");
  });
}

export function createExtensibilityUpdaterHandlers(
  ctx: ControllerContext
): ExtensibilityUpdaterHandlers {
  return {
    "updater.check": (intent) => handleUpdaterCheck(ctx, intent),
    "updater.stage": (intent) => handleUpdaterStage(ctx, intent),
  };
}
