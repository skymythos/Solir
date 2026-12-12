import type { IntentDispatcher } from "@solir/stave";
import type { MessageKey } from "../i18n";

export type BuiltinSlashCommandId =
  | "plan"
  | "review"
  | "fork"
  | "compact"
  | "worktree"
  | "init"
  | "status"
  | "approve";

export interface BuiltinSlashCommand {
  readonly id: BuiltinSlashCommandId;
  readonly name: string;
  readonly descKey: MessageKey;
}

export interface BuiltinSlashCommandContext {
  readonly dispatch: IntentDispatcher["dispatch"];
  readonly activeSessionId: string;
  readonly activeProjectId: string | null;
  readonly selectedCli: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
  readonly isStreaming?: boolean;
}

export const BUILTIN_SLASH_COMMANDS: readonly BuiltinSlashCommand[] = [
  { id: "plan", name: "/plan", descKey: "composer.slashPlanDesc" },
  { id: "review", name: "/review", descKey: "composer.slashReviewDesc" },
  { id: "fork", name: "/fork", descKey: "composer.slashForkDesc" },
  { id: "compact", name: "/compact", descKey: "composer.slashCompactDesc" },
  { id: "worktree", name: "/worktree", descKey: "composer.slashWorktreeDesc" },
  { id: "init", name: "/init", descKey: "composer.slashInitDesc" },
  { id: "status", name: "/status", descKey: "composer.slashStatusDesc" },
  { id: "approve", name: "/approve", descKey: "composer.slashApproveDesc" },
];

const PLAN_DRAFT_SEED = "Draft a step-by-step plan before making any edits: ";
const INIT_DRAFT_SEED =
  "Inspect this repository and generate a clean solir.yaml workspace configuration.";
const COMPACT_PROMPT =
  "Summarize the conversation so far, key decisions, modified files, and remaining steps into a compact handoff summary.";

function makeCommandIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function runCompactCommand(ctx: BuiltinSlashCommandContext): void {
  const idempotencyKey = makeCommandIdempotencyKey("compact");
  if (ctx.isStreaming) {
    if (!ctx.activeSessionId) return;
    void ctx.dispatch({
      kind: "session.steer",
      sessionId: ctx.activeSessionId,
      prompt: COMPACT_PROMPT,
      idempotencyKey,
    });
    return;
  }
  void ctx.dispatch({
    kind: "chat.send",
    sessionId: ctx.activeSessionId,
    prompt: COMPACT_PROMPT,
    cli: ctx.selectedCli,
    model: ctx.selectedModel,
    effort: ctx.selectedEffort,
    idempotencyKey,
  });
}

const COMMAND_HANDLERS: Readonly<
  Record<BuiltinSlashCommandId, (ctx: BuiltinSlashCommandContext) => void>
> = {
  plan: (ctx) => {
    void ctx.dispatch({ kind: "composer.seedDraft", text: PLAN_DRAFT_SEED });
  },
  review: (ctx) => {
    void ctx.dispatch({ kind: "ade.selectDestination", destination: "review" });
    if (ctx.activeProjectId) {
      void ctx.dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    }
  },
  fork: (ctx) => {
    if (!ctx.activeSessionId) return;
    void ctx.dispatch({
      kind: "session.forkAtTurn",
      sessionId: ctx.activeSessionId,
      worktreeMode: "current",
    });
  },
  compact: runCompactCommand,
  worktree: (ctx) => {
    void ctx.dispatch({
      kind: "session.create",
      projectId: ctx.activeProjectId ?? undefined,
      useWorktree: true,
    });
  },
  init: (ctx) => {
    void ctx.dispatch({ kind: "composer.seedDraft", text: INIT_DRAFT_SEED });
  },
  status: (ctx) => {
    void ctx.dispatch({ kind: "nav.setTab", tab: "settings" });
    void ctx.dispatch({ kind: "nav.setSettingsSection", section: "isolation" });
  },
  approve: (ctx) => {
    void ctx.dispatch({ kind: "nav.setTab", tab: "settings" });
    void ctx.dispatch({ kind: "nav.setSettingsSection", section: "audit" });
  },
};

export function filterBuiltinSlashCommands(query: string): readonly BuiltinSlashCommand[] {
  const q = query.trim().toLowerCase().replace(/^\/+/, "");
  if (!q) return BUILTIN_SLASH_COMMANDS;
  return BUILTIN_SLASH_COMMANDS.filter(
    (cmd) => cmd.id.includes(q) || cmd.name.toLowerCase().includes(q)
  );
}

export function executeBuiltinSlashCommand(
  cmdId: string,
  ctx: BuiltinSlashCommandContext
): boolean {
  const normalized = cmdId.trim().toLowerCase().replace(/^\/+/, "");
  const match = BUILTIN_SLASH_COMMANDS.find((cmd) => cmd.id === normalized);
  if (!match) return false;
  COMMAND_HANDLERS[match.id](ctx);
  return true;
}
