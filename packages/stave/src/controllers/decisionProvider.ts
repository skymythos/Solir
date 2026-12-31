import {
  ClefOp,
  MaasStateSchema,
  UpsertMaasProviderRequestSchema,
  SetMaasDecisionPolicyRequestSchema,
  type PbMaasState,
} from "@solir/protocol";
import { mapMaasState } from "../clef/catalogMappers";
import { decisionServices, maasSecretKey, type ConnectDecisionProvider } from "../types/maas";
import { saveSecret } from "./secretsController";
import type { ControllerContext } from "./types";

type Service = (typeof decisionServices)[number];
const labelSize = 6;

function publish(ctx: ControllerContext, state: PbMaasState) {
  if (state.decisionRevision < (ctx.store.getState().maas.decisionRevision ?? 0)) return;
  ctx.store.setState({ maas: mapMaasState(state) });
}

async function refresh(ctx: ControllerContext) {
  const next = await ctx.clef.call({
    op: ClefOp.MAAS_SET_DECISION_POLICY,
    reqSchema: SetMaasDecisionPolicyRequestSchema,
    reqInit: { readOnly: true },
    resSchema: MaasStateSchema,
  });
  publish(ctx, next);
  return next;
}

async function available(ctx: ControllerContext, input: ConnectDecisionProvider, service: Service) {
  const id = input.providerId;
  if (!id.startsWith("decision-" + service.id + "-") || !/^[a-z0-9-]+$/i.test(id)) return false;
  if (await ctx.native.secureStorage.hasKey(maasSecretKey(id))) return false;
  if (!input.reconnect) return !ctx.store.getState().maas.providers.some((p) => p.id === id);
  const state = await refresh(ctx);
  const provider = state.providers.find((p) => p.id === id);
  if (!provider?.enabled || provider.connectorType !== "decision" || provider.hasApiKey)
    return false;
  const url = provider.baseUrl.replace(/\/$/, "");
  return url === service.origin || url === service.origin + service.version;
}

async function register(ctx: ControllerContext, id: string, service: Service) {
  const state = await ctx.clef.call({
    op: ClefOp.MAAS_UPSERT_PROVIDER,
    reqSchema: UpsertMaasProviderRequestSchema,
    reqInit: {
      id,
      name: service.name + " · " + id.slice(-labelSize),
      baseUrl: service.origin + service.version,
      connectorType: "decision",
      gatewayKind: "generic",
      enabled: true,
      autoSync: false,
    },
    resSchema: MaasStateSchema,
  });
  publish(ctx, state);
}

async function reconcile(ctx: ControllerContext, id: string) {
  const state = await refresh(ctx);
  if (state.providers.some((p) => p.id === id)) return;
  await deleteMaasProviderSecret(ctx, id);
}

export async function deleteMaasProviderSecret(ctx: ControllerContext, id: string) {
  const key = maasSecretKey(id);
  await ctx.native.secureStorage.deleteSecret(key);
  ctx.store.setState((s) => ({ configuredSecrets: { ...s.configuredSecrets, [key]: false } }));
}

async function storeProvider(
  ctx: ControllerContext,
  input: ConnectDecisionProvider,
  service: Service
) {
  if (!(await available(ctx, input, service))) return;
  const id = input.providerId;
  await saveSecret(ctx, maasSecretKey(id), input.value);
  if (!input.reconnect) {
    try {
      await register(ctx, id, service);
    } catch {
      await reconcile(ctx, id);
      return;
    }
  }
  if (!ctx.store.getState().maas.providers.some((p) => p.id === id && p.hasApiKey))
    await reconcile(ctx, id);
}

export async function connectDecisionProvider(
  ctx: ControllerContext,
  input: ConnectDecisionProvider
) {
  if (ctx.store.getState().maasBusyAction) return;
  const service = decisionServices.find((s) => s.id === input.service);
  if (!service || !input.value || /[\r\n\0]/.test(input.value)) return;
  ctx.store.setState({ maasBusyAction: "decisions" });
  try {
    await storeProvider(ctx, input, service);
  } catch {
    ctx.showToast(ctx.i18n.t("web:decision.connectFailed"));
  } finally {
    ctx.store.setState({ maasBusyAction: null });
  }
}
