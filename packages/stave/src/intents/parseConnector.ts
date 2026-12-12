import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

function parseConnectorPair(intent: IntentByKind<"connector.pair">): ParsedIntentResult {
  const endpointUrl = parseNonEmptyTrimmed(intent.endpointUrl);
  const pairingCode = parseNonEmptyTrimmed(intent.pairingCode);
  if (!endpointUrl || !pairingCode) {
    return { ok: false, toast: "Cluster URL and pairing code are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "connector.pair",
      endpointUrl,
      label: parseOptionalNonEmptyTrimmed(intent.label),
      pairingCode,
      deviceName: parseOptionalNonEmptyTrimmed(intent.deviceName),
    },
  };
}

function parseConnectorSwitchCluster(
  intent: IntentByKind<"connector.switchCluster">
): ParsedIntentResult {
  const clusterId = parseNonEmptyTrimmed(intent.clusterId);
  if (!clusterId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "connector.switchCluster", clusterId },
  };
}

function parseRemoteProjectCreate(
  intent: IntentByKind<"remote.projectCreate">
): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  if (!name) return { ok: false, toast: "Project name is required" };
  return {
    ok: true,
    intent: {
      kind: "remote.projectCreate",
      clusterId: parseOptionalNonEmptyTrimmed(intent.clusterId),
      name,
      instructions: parseOptionalNonEmptyTrimmed(intent.instructions),
      localDirectoryIds: intent.localDirectoryIds,
    },
  };
}

function parseRemoteThreadCreate(intent: IntentByKind<"remote.threadCreate">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const parentSessionId = parseNonEmptyTrimmed(intent.parentSessionId);
  const title = parseNonEmptyTrimmed(intent.title);
  const objective = parseNonEmptyTrimmed(intent.objective);
  if (!projectId || !parentSessionId || !title || !objective) {
    return { ok: false, toast: "Thread title and objective are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "remote.threadCreate",
      clusterId: parseOptionalNonEmptyTrimmed(intent.clusterId),
      projectId,
      parentSessionId,
      title,
      objective,
    },
  };
}

export const CONNECTOR_INTENT_PARSERS = {
  "connector.pair": parseConnectorPair,
  "connector.switchCluster": parseConnectorSwitchCluster,
  "remote.projectCreate": parseRemoteProjectCreate,
  "remote.threadCreate": parseRemoteThreadCreate,
} as const;
