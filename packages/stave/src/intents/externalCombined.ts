import {
  EXTERNAL_ACCOUNT_UPDATER_PARSERS,
  type AccountUpdaterIntentKind,
} from "./externalAccountUpdater";
import { EXTERNAL_CONNECTOR_PARSERS, type ConnectorIntentKind } from "./externalConnector";
import {
  EXTERNAL_EXTENSIBILITY_PARSERS,
  type ExtensibilityIntentKind,
} from "./externalExtensibility";
import { EXTERNAL_EXTRA_PARSERS, type ExtraIntentKind } from "./externalExtras";
import {
  EXTERNAL_ORCHESTRATION_PARSERS,
  type OrchestrationIntentKind,
} from "./externalOrchestration";
import { EXTERNAL_REMOTE_PARSERS, type RemoteIntentKind } from "./externalRemote";
import {
  EXTERNAL_SESSION_REVERT_PARSERS,
  type SessionRevertIntentKind,
} from "./externalSessionRevert";
import { EXTERNAL_STORAGE_HOST_PARSERS, type StorageHostIntentKind } from "./externalStorageHost";
import {
  EXTERNAL_WORKSPACE_OPS_PARSERS,
  type WorkspaceOpsIntentKind,
} from "./externalWorkspaceOps";
import type { AppIntent } from "./types";

export type CombinedExtraIntentKind =
  | ExtraIntentKind
  | ConnectorIntentKind
  | OrchestrationIntentKind
  | ExtensibilityIntentKind
  | RemoteIntentKind
  | SessionRevertIntentKind
  | AccountUpdaterIntentKind
  | StorageHostIntentKind
  | WorkspaceOpsIntentKind;

export const COMBINED_EXTRA_PARSERS: Readonly<
  Record<CombinedExtraIntentKind, (o: Record<string, unknown>) => AppIntent>
> = {
  ...EXTERNAL_EXTRA_PARSERS,
  ...EXTERNAL_CONNECTOR_PARSERS,
  ...EXTERNAL_ORCHESTRATION_PARSERS,
  ...EXTERNAL_EXTENSIBILITY_PARSERS,
  ...EXTERNAL_REMOTE_PARSERS,
  ...EXTERNAL_SESSION_REVERT_PARSERS,
  ...EXTERNAL_ACCOUNT_UPDATER_PARSERS,
  ...EXTERNAL_STORAGE_HOST_PARSERS,
  ...EXTERNAL_WORKSPACE_OPS_PARSERS,
};
