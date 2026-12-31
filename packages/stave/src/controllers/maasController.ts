import type { PbMaasState } from "@solir/protocol";
import { connectDecisionProvider, deleteMaasProviderSecret } from "./decisionProvider";
import { maasClient, maasProjection } from "../clef/maas";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { showErrorToast, type ControllerContext } from "./types";

type MaasHandlers = Pick<
  ParsedIntentRegistry,
  Extract<keyof ParsedIntentRegistry, `maas.${string}`>
>;
type Request = () => Promise<PbMaasState>;

async function runMaasRpc(
  ctx: ControllerContext,
  busyKey: string,
  failLabel: string,
  request: Request
): Promise<boolean> {
  if (ctx.store.getState().maasBusyAction) return false;
  ctx.store.setState({ maasBusyAction: busyKey });
  try {
    const next = await request();
    const current = ctx.store.getState();
    if (next.decisionRevision < (current.maas.decisionRevision ?? 0)) return false;
    if (busyKey === "decisions") {
      ctx.store.setState(maasProjection(next));
      return true;
    }
    ctx.store.setState(maasProjection(next, current.clis));
    return true;
  } catch (err) {
    showErrorToast(ctx, err, failLabel);
    return false;
  } finally {
    ctx.store.setState({ maasBusyAction: null });
  }
}

export function createMaasHandlers(ctx: ControllerContext): MaasHandlers {
  const rpc = maasClient(ctx.clef);
  const run = async (busyKey: string, failLabel: string, request: Request) => {
    await runMaasRpc(ctx, busyKey, failLabel, request);
  };
  const decision = (request: Request) =>
    run("decisions", "Failed to update decision settings", request);
  return {
    "maas.connectDecisionProvider": (input) => connectDecisionProvider(ctx, input),
    "maas.refreshDecisions": () => decision(rpc.refresh),
    "maas.setDecisionPolicy": (intent) => decision(() => rpc.policy(intent)),
    "maas.upsertProvider": (intent) =>
      run("upsert", "Failed to save MaaS provider", () => rpc.upsert(intent)),
    "maas.syncProvider": (intent) =>
      run(`sync:${intent.providerId}`, "Failed to sync MaaS models", () => rpc.sync(intent)),
    "maas.updateAssignments": (intent) =>
      run(`assign:${intent.providerId}`, "Failed to update MaaS assignments", () =>
        rpc.assign(intent)
      ),
    "maas.setProviderEnabled": (intent) =>
      run(`toggle:${intent.providerId}`, "Failed to toggle MaaS provider", () =>
        rpc.enable(intent)
      ),
    "maas.deleteProvider": async ({ providerId }) => {
      const deleted = await runMaasRpc(
        ctx,
        `delete:${providerId}`,
        "Failed to delete MaaS provider",
        () => rpc.remove(providerId)
      );
      if (!deleted) return;
      try {
        await deleteMaasProviderSecret(ctx, providerId);
      } catch (err) {
        showErrorToast(ctx, err, "Failed to remove MaaS API key from OS Keychain");
      }
    },
    "maas.setCliRouting": (intent) =>
      run(`route:${intent.cli}`, "Failed to update CLI routing", () => rpc.route(intent)),
  };
}
