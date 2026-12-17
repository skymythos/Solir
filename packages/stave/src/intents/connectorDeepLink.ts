export type ParsedConnectorDeepLinkUrl =
  | {
      readonly kind: "pair";
      readonly rawUrl: string;
      readonly endpointUrl: string;
      readonly pairingCode: string;
      readonly label: string;
    }
  | {
      readonly kind: "pack-config";
      readonly rawUrl: string;
      readonly serverUrl: string;
      readonly workspaceId: string;
    };

function normalizeSafeHttpEndpoint(raw: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function normalizeConnectorEndpointUrl(raw: string): string {
  return normalizeSafeHttpEndpoint(raw);
}

function buildPairIntent(parsed: URL, rawUrl: string): ParsedConnectorDeepLinkUrl {
  const rawEndpoint = parsed.searchParams.get("endpoint") ?? parsed.searchParams.get("server");
  const code = parsed.searchParams.get("code") ?? "";
  const label = parsed.searchParams.get("label") ?? "";
  return {
    kind: "pair",
    rawUrl,
    endpointUrl: normalizeSafeHttpEndpoint(rawEndpoint),
    pairingCode: code.trim(),
    label: label.trim(),
  };
}

function buildPackConfigIntent(parsed: URL, rawUrl: string): ParsedConnectorDeepLinkUrl {
  const rawServer = parsed.searchParams.get("server") ?? parsed.searchParams.get("endpoint");
  const workspace = parsed.searchParams.get("workspace") ?? "";
  return {
    kind: "pack-config",
    rawUrl,
    serverUrl: normalizeSafeHttpEndpoint(rawServer),
    workspaceId: workspace.trim(),
  };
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
  if (parsed.protocol !== "skymythos-connector:") return null;
  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, "")).toLowerCase();
  if (action === "pair") return buildPairIntent(parsed, trimmed);
  if (action === "pack-config") return buildPackConfigIntent(parsed, trimmed);
  return null;
}
