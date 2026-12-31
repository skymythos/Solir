// @solir/stave Intents — L0 Validating IntentDispatcher (INV-04, INV-05, INV-09)
import { assertJsonSerializable } from "../types/json";
import { parseIntentAtBoundary, type ParsedAppIntent, type ParsedIntentRegistry } from "./parse";
import type { AppIntent } from "./types";

export interface IntentDispatcher {
  dispatch<I extends AppIntent>(intent: I): Promise<void>;
}

export function createIntentDispatcher(
  registry: ParsedIntentRegistry,
  onRejectedToast?: (message: string) => void
): IntentDispatcher {
  return {
    async dispatch<I extends AppIntent>(intent: I): Promise<void> {
      assertJsonSerializable(intent, `AppIntent(${intent.kind})`);
      const parsed = parseIntentAtBoundary(intent);
      if (!parsed.ok) {
        if (parsed.toast) onRejectedToast?.(parsed.toast);
        return;
      }
      const handler = registry[parsed.intent.kind] as (i: ParsedAppIntent) => Promise<void> | void;
      await handler(parsed.intent);
    },
  };
}

export * from "./types";
export * from "./accountUpdaterTypes";
export * from "./a2uiTypes";
export * from "../types/connectorDeepLink";
export * from "./connectorTypes";
export * from "./extensibilityTypes";
export {
  decisionServices,
  maasSecretKey,
  type MaasAppIntent,
  type DecisionIntent,
  type ConnectDecisionProvider,
} from "../types/maas";
export * from "./orchestrationTypes";
export * from "./remoteTypes";
export * from "./sessionRevertTypes";
export * from "./storageHostTypes";
export * from "./workspaceCatalogTypes";
export * from "./workspaceOpsTypes";
export * from "./parse";
export * from "./external";
