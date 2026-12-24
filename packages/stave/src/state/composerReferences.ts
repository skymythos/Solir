import type { SessionSummary, StreamBlock, WorkspaceProject } from "@solir/protocol";

const kinds = [
  "file",
  "folder",
  "chat",
  "agent",
  "live",
  "browser",
  "mcp",
  "app",
  "paste",
  "checks",
  "review",
] as const;
export type ReferenceKind = (typeof kinds)[number];
export type ComposerReference = {
  readonly id: string;
  readonly kind: ReferenceKind;
  readonly label: string;
  readonly text: string;
  readonly subtitle?: string;
  readonly guidance?: string;
};

export const PASTE_THRESHOLD = 5000;
export const MAX_REFERENCES = 32;
export const MAX_REFERENCE_LENGTH = 512 * 1024;

function referenceId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 4096;
}

function referenceDetails(kind: ReferenceKind, subtitle: unknown, guidance: unknown) {
  const result: { subtitle?: string; guidance?: string } = {};
  if (kind !== "review" && kind !== "checks") return result;
  if (typeof subtitle === "string" && subtitle.length <= 512) result.subtitle = subtitle;
  if (kind === "review" && typeof guidance === "string" && guidance.length <= 4000)
    result.guidance = guidance;
  return result;
}

export function referenceContent(ref: ComposerReference) {
  if (ref.kind !== "review" || !ref.guidance) return ref.text;
  return [ref.text, "Guidance", ref.guidance].join("\n\n");
}

function readReference(raw: unknown): ComposerReference | undefined {
  if (!raw || typeof raw !== "object") return;
  const { id, kind, label, text, subtitle, guidance } = raw as Record<string, unknown>;
  const known = kinds.find((x) => x === kind);
  if (!known || !referenceId(id)) return;
  if (typeof label !== "string" || label.length > 512) return;
  if (typeof text !== "string" || !text.trim() || text.length > MAX_REFERENCE_LENGTH) return;
  return { id, kind: known, label, text, ...referenceDetails(known, subtitle, guidance) };
}

export function restoreReferences(raw: unknown): readonly ComposerReference[] {
  if (!Array.isArray(raw) || raw.length > MAX_REFERENCES) return [];
  const refs = new Map<string, ComposerReference>();
  for (const value of raw) {
    const ref = readReference(value);
    if (ref) refs.set(ref.id, ref);
  }
  return [...refs.values()];
}

export function draftPrompt(draft: string, refs: readonly ComposerReference[]) {
  const prompt = draft.trim();
  if (!refs.length) return prompt;
  const context = refs.map(referenceContent).join("\n\n");
  if (!prompt && /^\s*\//.test(context)) return "Pasted text\n\n" + context;
  if (!prompt) return context;
  return prompt + "\n\n" + context;
}

interface Scope {
  readonly activeSessionId: string;
  readonly activeProjectId: string | null;
  readonly sessions: readonly SessionSummary[];
  readonly projects: readonly WorkspaceProject[];
}
export function mentionSessions(state: Scope) {
  const project = state.activeProjectId;
  if (!project) return [];
  const current =
    state.sessions.find((x) => x.id === state.activeSessionId) ??
    state.projects.find((x) => x.id === project);
  if (!current) return [];
  return state.sessions.filter(
    (item) =>
      item.id !== state.activeSessionId &&
      !item.archived &&
      item.projectId === project &&
      (item.executionEnv ?? "local") === (current.executionEnv ?? "local") &&
      item.clusterId === current.clusterId &&
      item.remoteWorkspaceId === current.remoteWorkspaceId &&
      item.sshHostId === current.sshHostId
  );
}

export function chatExcerpt(
  chat: SessionSummary,
  ids: readonly string[],
  byId: Readonly<Record<string, StreamBlock>>
) {
  const parts: string[] = [];
  for (const id of ids.slice(-100).toReversed()) {
    const block = byId[id];
    if (!block || block.sessionId !== chat.id || block.kind !== "text") continue;
    if (block.role !== "user" && block.role !== "assistant") continue;
    const text = block.content.trim();
    if (!text) continue;
    parts.unshift(block.role + ": " + text.slice(0, 1200));
    if (parts.length === 4) break;
  }
  if (!parts.length) return "";
  return "Chat excerpt " + JSON.stringify(chat.title) + ":\n" + parts.join("\n\n");
}

export function browserReference(url: string) {
  const target = URL.parse(url);
  if (
    !target ||
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    return "";
  return target.origin + target.pathname;
}
