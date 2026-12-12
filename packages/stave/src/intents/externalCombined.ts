import { EXTERNAL_CONNECTOR_PARSERS, type ConnectorIntentKind } from "./externalConnector";
import { EXTERNAL_EXTRA_PARSERS, type ExtraIntentKind } from "./externalExtras";
import type { AppIntent } from "./types";

export type CombinedExtraIntentKind = ExtraIntentKind | ConnectorIntentKind;

export const COMBINED_EXTRA_PARSERS: Readonly<
  Record<CombinedExtraIntentKind, (o: Record<string, unknown>) => AppIntent>
> = {
  ...EXTERNAL_EXTRA_PARSERS,
  ...EXTERNAL_CONNECTOR_PARSERS,
};
