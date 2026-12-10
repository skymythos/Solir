import type { MaasConnectorType } from "@solir/protocol";
import type { JsonObject } from "../types/json";

export function maasSecretKey(providerId: string): string {
  return `maas:${providerId}`;
}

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
