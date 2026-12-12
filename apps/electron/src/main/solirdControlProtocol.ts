export interface SolirdReadyBanner {
  readonly ready: boolean;
  readonly socket: string;
  readonly epoch: number;
  readonly daemonPubKey: string;
}

export interface PersistSecretsMessage {
  readonly setMap: Record<string, string>;
  readonly deleteKeys: string[];
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

export function parseReadyBannerLine(line: string): SolirdReadyBanner | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.ready !== true || typeof parsed.socket !== "string" || !parsed.socket) {
    return null;
  }
  let epoch = 0;
  if (typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch)) {
    epoch = parsed.epoch;
  }
  let daemonPubKey = "";
  if (typeof parsed.daemonPubKey === "string") {
    daemonPubKey = parsed.daemonPubKey;
  }
  return {
    ready: true,
    socket: parsed.socket,
    epoch,
    daemonPubKey,
  };
}

function collectStringRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(raw)) {
    return out;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key.trim() && typeof value === "string" && value.length > 0) {
      out[key] = value;
    }
  }
  return out;
}

function collectStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

export function parsePersistSecretsLine(line: string): PersistSecretsMessage | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.op !== "secrets.persist") {
    return null;
  }
  const setMap = collectStringRecord(parsed.set);
  const deleteKeys = collectStringArray(parsed.delete);
  if (Object.keys(setMap).length === 0 && deleteKeys.length === 0) {
    return null;
  }
  return { setMap, deleteKeys };
}

export function dispatchPersistSecretsLine(
  line: string,
  onPersistSecrets?: (setMap: Record<string, string>, deleteKeys: string[]) => void
): void {
  if (!onPersistSecrets) return;
  const msg = parsePersistSecretsLine(line);
  if (msg !== null) {
    onPersistSecrets(msg.setMap, msg.deleteKeys);
  }
}
