import {
  ClefOp,
  DeleteMaasProviderRequestSchema,
  MaasStateSchema,
  SetMaasCliRoutingRequestSchema,
  SetMaasDecisionPolicyRequestSchema,
  SetMaasProviderEnabledRequestSchema,
  SyncMaasProviderRequestSchema,
  UpdateMaasAssignmentsRequestSchema,
  UpsertMaasProviderRequestSchema,
  type CLIRuntimeInfo,
  type PbMaasState,
  type DescMessage,
  type MessageInitShape,
} from "@solir/protocol";
import type { DecisionIntent, MaasAppIntent } from "../types/maas";
import { mapMaasState } from "./catalogMappers";
import type { ClefClient } from "./client";

type Input<K extends string> = Extract<MaasAppIntent | DecisionIntent, { kind: K }>;

function toPbAssignments(src: Readonly<Record<string, readonly string[]>>) {
  const out: Record<string, { levels: string[] }> = {};
  for (const [k, v] of Object.entries(src)) out[k] = { levels: [...v] };
  return out;
}

export function maasClient(client: ClefClient) {
  function send<Req extends DescMessage>(
    op: ClefOp,
    reqSchema: Req,
    reqInit: MessageInitShape<Req>
  ) {
    return client.call({ op, reqSchema, reqInit, resSchema: MaasStateSchema });
  }
  return {
    refresh: () =>
      send(ClefOp.MAAS_SET_DECISION_POLICY, SetMaasDecisionPolicyRequestSchema, { readOnly: true }),
    policy: ({ expectedRevision, projectId, routes, repair }: Input<"maas.setDecisionPolicy">) =>
      send(ClefOp.MAAS_SET_DECISION_POLICY, SetMaasDecisionPolicyRequestSchema, {
        expectedRevision,
        policy: { projectId, routes: [...routes] },
        repair,
      }),
    upsert: (intent: Input<"maas.upsertProvider">) =>
      send(ClefOp.MAAS_UPSERT_PROVIDER, UpsertMaasProviderRequestSchema, {
        id: intent.id ?? "",
        name: intent.name,
        baseUrl: intent.baseUrl,
        connectorType: intent.connectorType,
        gatewayKind: intent.gatewayKind,
        enabled: intent.enabled,
        autoSync: intent.autoSync,
      }),
    sync: ({ providerId, resetAssignments }: Input<"maas.syncProvider">) =>
      send(ClefOp.MAAS_SYNC_PROVIDER, SyncMaasProviderRequestSchema, {
        providerId,
        resetAssignments: resetAssignments ?? false,
      }),
    assign: ({ providerId, cliAssignments, modelProtocols }: Input<"maas.updateAssignments">) =>
      send(ClefOp.MAAS_UPDATE_ASSIGNMENTS, UpdateMaasAssignmentsRequestSchema, {
        providerId,
        cliAssignments: toPbAssignments(cliAssignments),
        modelProtocols: { ...modelProtocols },
      }),
    enable: ({ providerId, enabled }: Input<"maas.setProviderEnabled">) =>
      send(ClefOp.MAAS_SET_PROVIDER_ENABLED, SetMaasProviderEnabledRequestSchema, {
        providerId,
        enabled,
      }),
    remove: (providerId: string) =>
      send(ClefOp.MAAS_DELETE_PROVIDER, DeleteMaasProviderRequestSchema, { providerId }),
    route: ({ cli, mode, providerId, defaultModel }: Input<"maas.setCliRouting">) =>
      send(ClefOp.MAAS_SET_CLI_ROUTING, SetMaasCliRoutingRequestSchema, {
        cli,
        mode,
        providerId: providerId ?? "",
        defaultModel: defaultModel ?? "",
      }),
  };
}

export function maasProjection(pb: PbMaasState, clis?: readonly CLIRuntimeInfo[]) {
  const maas = mapMaasState(pb);
  if (!clis) return { maas };
  const nextClis = clis.map((cli) => {
    const route = maas.cliRouting[cli.id];
    const provider =
      route?.mode === "maas" && maas.providers.find((p) => p.id === route.providerId && p.enabled);
    if (!provider)
      return { ...cli, mode: "native", providerId: undefined, providerName: undefined };
    const assigned = provider.cliAssignments[cli.id] ?? cli.models;
    return {
      ...cli,
      mode: "maas",
      providerId: provider.id,
      providerName: provider.name,
      models: assigned,
      defaultModel: route.defaultModel || assigned[0] || cli.defaultModel,
    };
  });
  return { maas, clis: nextClis };
}
