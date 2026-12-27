import type { ConnectorBrowserModeName, ExecutionEnvironmentName } from "@solir/protocol";
import type { SidebarEnvFilter } from "../types/workbench";
import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type ConnectorDirectoryPayload = {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly branch?: string;
} & JsonObject;

export type ConnectorAppIntent =
  | ({
      readonly kind: "connector.pair";
      readonly endpointUrl: string;
      readonly label?: string;
      readonly pairingCode: string;
      readonly deviceName?: string;
    } & JsonObject)
  | ({ readonly kind: "connector.switchCluster"; readonly clusterId: string } & JsonObject)
  | ({ readonly kind: "connector.unpair"; readonly clusterId?: string } & JsonObject)
  | ({
      readonly kind: "connector.saveDirectories";
      readonly clusterId?: string;
      readonly directories: readonly ConnectorDirectoryPayload[];
    } & JsonObject)
  | ({ readonly kind: "connector.pickDirectory"; readonly clusterId?: string } & JsonObject)
  | ({
      readonly kind: "connector.removeDirectory";
      readonly clusterId?: string;
      readonly directoryId: string;
    } & JsonObject)
  | ({
      readonly kind: "connector.refreshRemote";
      readonly clusterId?: string;
      readonly page?: number;
    } & JsonObject)
  | ({
      readonly kind: "connector.setTargetEnv";
      readonly env: ExecutionEnvironmentName;
      readonly clusterId?: string;
      readonly sshHostId?: string;
    } & JsonObject)
  | ({
      readonly kind: "connector.setSidebarFilter";
      readonly filter: SidebarEnvFilter;
    } & JsonObject)
  | ({ readonly kind: "connector.setQuickPairModal"; readonly open: boolean } & JsonObject)
  | ({ readonly kind: "connector.startOppositeEnvSession" } & JsonObject)
  | ({
      readonly kind: "connector.scanMaterials";
      readonly clusterId?: string;
      readonly includeSessions?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "connector.pushMaterials";
      readonly clusterId?: string;
      readonly selectedIds: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "connector.exportMaterialsZip";
      readonly clusterId?: string;
      readonly selectedIds: readonly string[];
      readonly destinationPath?: string;
    } & JsonObject)
  | ({
      readonly kind: "connector.setBrowserMode";
      readonly clusterId?: string;
      readonly mode: ConnectorBrowserModeName;
    } & JsonObject)
  | ({
      readonly kind: "connector.openDeepLink";
      readonly url: string;
    } & JsonObject)
  | ({ readonly kind: "connector.clearDeepLinkPrefill" } & JsonObject)
  | ({
      readonly kind: "remote.projectCreate";
      readonly clusterId?: string;
      readonly name: string;
      readonly instructions?: string;
      readonly localDirectoryIds?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "remote.threadCreate";
      readonly clusterId?: string;
      readonly projectId: string;
      readonly parentSessionId: string;
      readonly title: string;
      readonly objective: string;
    } & JsonObject);

export type ConnectorParsedOverrides = {
  readonly "connector.pair": {
    readonly kind: "connector.pair";
    readonly endpointUrl: NonEmptyTrimmedString;
    readonly label?: NonEmptyTrimmedString;
    readonly pairingCode: NonEmptyTrimmedString;
    readonly deviceName?: NonEmptyTrimmedString;
  };
  readonly "connector.switchCluster": {
    readonly kind: "connector.switchCluster";
    readonly clusterId: NonEmptyTrimmedString;
  };
  readonly "connector.openDeepLink": {
    readonly kind: "connector.openDeepLink";
    readonly url: NonEmptyTrimmedString;
  };
  readonly "remote.projectCreate": {
    readonly kind: "remote.projectCreate";
    readonly clusterId?: NonEmptyTrimmedString;
    readonly name: NonEmptyTrimmedString;
    readonly instructions?: NonEmptyTrimmedString;
    readonly localDirectoryIds?: readonly string[];
  };
  readonly "remote.threadCreate": {
    readonly kind: "remote.threadCreate";
    readonly clusterId?: NonEmptyTrimmedString;
    readonly projectId: NonEmptyTrimmedString;
    readonly parentSessionId: NonEmptyTrimmedString;
    readonly title: NonEmptyTrimmedString;
    readonly objective: NonEmptyTrimmedString;
  };
};
