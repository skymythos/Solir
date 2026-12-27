import { isWebScheme } from "./browser";

const connectorScheme = "skymythos-connector:";
const connectorAction = { pair: "pair", packConfig: "pack-config" } as const;

export type ParsedConnectorDeepLinkUrl =
  | {
      readonly kind: "pair";
      readonly endpointUrl: string;
      readonly pairingCode: string;
      readonly label: string;
    }
  | {
      readonly kind: "pack-config";
      readonly serverUrl: string;
      readonly workspaceId: string;
    };

export function normalizeConnectorEndpointUrl(raw: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (!isWebScheme(parsed.protocol)) return "";
    if (parsed.username || parsed.password) return "";
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function parseConnectorDeepLinkUrl(rawUrl: string): ParsedConnectorDeepLinkUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== connectorScheme) return null;
  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, "")).toLowerCase();
  if (action === connectorAction.pair) return parsePair(parsed.searchParams);
  if (action === connectorAction.packConfig) return parsePackConfig(parsed.searchParams);
  return null;
}

function parsePair(params: URLSearchParams): ParsedConnectorDeepLinkUrl | null {
  const endpointUrl = normalizeConnectorEndpointUrl(params.get("endpoint") ?? params.get("server"));
  if (!endpointUrl) return null;
  return {
    kind: "pair",
    endpointUrl,
    pairingCode: params.get("code")?.trim() ?? "",
    label: params.get("label")?.trim() ?? "",
  };
}

function parsePackConfig(params: URLSearchParams): ParsedConnectorDeepLinkUrl | null {
  const serverUrl = normalizeConnectorEndpointUrl(params.get("server") ?? params.get("endpoint"));
  if (!serverUrl) return null;
  return {
    kind: "pack-config",
    serverUrl,
    workspaceId: params.get("workspace")?.trim() ?? "",
  };
}
