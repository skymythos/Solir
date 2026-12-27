export const workspaceLimits = {
  path: 4096,
  requestId: 128,
  query: 256,
  mask: 256,
  filter: 4096,
} as const;
export const workbenchLimits = { tabTitle: 100, turnPrefix: 8 } as const;
const maximumWorkspaceName = 512;

export type WorkspaceLayoutMode = "chat" | "split" | "full";

export type TurnReference = {
  readonly sessionId: string;
  readonly id: string;
  readonly side?: "before" | "after";
  readonly commit?: true;
  readonly rootKey?: string;
  readonly line?: number;
};

export type WorkspaceTabDescriptor = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly targetId?: string;
  readonly turn?: TurnReference;
  readonly lastTurn?: boolean;
  readonly sideStatus?: "opening" | "failed";
  readonly initialUrl?: string;
  readonly customTitle?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly pinned?: boolean;
  readonly order: number;
  readonly isPreview?: boolean;
  readonly openerTabId?: string;
};

export function canonicalFilePath(raw: string): string {
  const normalized = raw.trim().replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-z]:/i.test(normalized) || normalized.includes("\0"))
    return "";
  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (part === "..") return "";
    if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function validIdentity(text: unknown): text is string {
  return typeof text === "string" && text.trim().length > 0 && text.length <= maximumWorkspaceName;
}

function validLine(line: unknown): line is number | undefined {
  return (
    line === undefined || (typeof line === "number" && Number.isSafeInteger(line) && line >= 1)
  );
}

function parseTurn(value: unknown): TurnReference | undefined {
  if (!value || typeof value !== "object") return;
  const { sessionId, id, side, line } = value as Record<string, unknown>;
  if (!validIdentity(sessionId) || !validIdentity(id) || !validLine(line)) return;
  if (side !== undefined && side !== "before" && side !== "after") return;
  return parseVersion(value, { sessionId, id, side, line });
}

function parseVersion(value: object, ref: TurnReference): TurnReference | undefined {
  const { sessionId, id, side, line } = ref;
  const { commit, rootKey } = value as Record<string, unknown>;
  if (commit === undefined && rootKey === undefined) return { sessionId, id, side, line };
  if (commit !== true || !side || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) return;
  if (typeof rootKey !== "string" || !/^(?:[a-f0-9]{64})?$/.test(rootKey)) return;
  return { sessionId, id, side, line, commit, rootKey };
}

type SavedTab = {
  readonly turn?: unknown;
  readonly lastTurn?: unknown;
  readonly targetId?: unknown;
};
type ReviewField = Pick<WorkspaceTabDescriptor, "turn" | "lastTurn">;

function restoredSource(value: unknown, kind?: string): ReviewField | null {
  if (value === undefined || value === false) return {};
  if (value !== true || (kind && kind !== "diff")) return null;
  return { lastTurn: true };
}

export function parseTabReview(raw: SavedTab, kind?: string): ReviewField | null {
  if (raw.turn === undefined) return restoredSource(raw.lastTurn, kind);
  const turn = parseTurn(raw.turn);
  if (!turn || raw.lastTurn) return null;
  let expected = "diff";
  if (turn.side) {
    if (typeof raw.targetId !== "string" || !canonicalFilePath(raw.targetId)) return null;
    expected = "files";
  }
  if (kind && kind !== expected) return null;
  return { turn };
}
