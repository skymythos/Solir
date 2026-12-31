import type { MaasConnectorType, MaasDecisionRoute, MaasRepairGrant } from "@solir/protocol";
import type { JsonObject } from "./json";

export type ConnectDecisionProvider = {
  readonly kind: "maas.connectDecisionProvider";
  readonly providerId: string;
  readonly service: string;
  readonly reconnect: boolean;
  readonly value: string;
} & JsonObject;

export type DecisionIntent =
  | ConnectDecisionProvider
  | ({ readonly kind: "maas.refreshDecisions" } & JsonObject)
  | ({
      readonly kind: "maas.setDecisionPolicy";
      readonly expectedRevision: number;
      readonly projectId: string;
      readonly routes: readonly Readonly<MaasDecisionRoute>[];
      readonly repair?: Readonly<MaasRepairGrant>;
    } & JsonObject);

export type MaasAppIntent =
  | ({
      readonly kind: "maas.upsertProvider";
      readonly id?: string;
      readonly name: string;
      readonly baseUrl: string;
      readonly connectorType?: MaasConnectorType;
      readonly gatewayKind?: "auto" | "apigo" | "generic";
      readonly enabled?: boolean;
      readonly autoSync?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "maas.syncProvider";
      readonly providerId: string;
      readonly resetAssignments?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "maas.updateAssignments";
      readonly providerId: string;
      readonly cliAssignments: Readonly<Record<string, readonly string[]>>;
      readonly modelProtocols?: Readonly<Record<string, string>>;
    } & JsonObject)
  | ({
      readonly kind: "maas.setProviderEnabled";
      readonly providerId: string;
      readonly enabled: boolean;
    } & JsonObject)
  | ({
      readonly kind: "maas.deleteProvider";
      readonly providerId: string;
    } & JsonObject)
  | ({
      readonly kind: "maas.setCliRouting";
      readonly cli: string;
      readonly mode: "native" | "maas";
      readonly providerId?: string;
      readonly defaultModel?: string;
    } & JsonObject);

export function maasSecretKey(providerId: string): string {
  return `maas:${providerId}`;
}

export const decisionServices = [
  {
    id: "typesafe",
    name: "TypeSafe",
    origin: "https://api.typesafe.ai",
    version: "/v1",
    models: ["jev-latest"],
  },
  {
    id: "google",
    name: "Google",
    origin: "https://generativelanguage.googleapis.com",
    version: "/v1beta",
    models: ["gemini-decision-2", "gemini-decision-1"],
  },
  {
    id: "openai",
    name: "OpenAI",
    origin: "https://api.openai.com",
    version: "/v1",
    models: ["gpt-6-luna"],
  },
];

export function dedicatedDecision(id: string) {
  return id.startsWith("decision-");
}
