import type { IntentDispatcher } from "@solir/stave";
import type { MessageKey } from "../i18n";

export type BuiltinSlashCommandId =
  | "ide"
  | "memories"
  | "image"
  | "goal"
  | "plan"
  | "verify"
  | "compact"
  | "init"
  | "status"
  | "approve"
  | "fork"
  | "side";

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
  { id: "ide", name: "/ide", descKey: "ide.include" },
  { id: "memories", name: "/memories", descKey: "chatNotes.slash" },
  { id: "image", name: "/image", descKey: "media.generate" },
  { id: "goal", name: "/goal", descKey: "goal.slash" },
  { id: "plan", name: "/plan", descKey: "composer.slashPlanDesc" },
  { id: "verify", name: "/verify", descKey: "composer.slashVerifyDesc" },
  { id: "side", name: "/side", descKey: "sidechat.slash" },
  { id: "fork", name: "/fork", descKey: "history.slash" },
  { id: "compact", name: "/compact", descKey: "composer.slashCompactDesc" },
  { id: "init", name: "/init", descKey: "composer.slashInitDesc" },
  { id: "status", name: "/status", descKey: "composer.slashStatusDesc" },
  { id: "approve", name: "/approve", descKey: "composer.slashApproveDesc" },
];

const INIT_DRAFT_SEED =
  "Inspect this repository and generate a clean solir.yaml workspace configuration.";

function runCompactCommand(ctx: BuiltinSlashCommandContext): void {
  if (!ctx.activeSessionId) return;
  void ctx.dispatch({
    kind: "session.compact",
    sessionId: ctx.activeSessionId,
  });
}

const COMMAND_HANDLERS: Readonly<
  Record<BuiltinSlashCommandId, (ctx: BuiltinSlashCommandContext) => void>
> = {
  ide: (ctx) => void ctx.dispatch({ kind: "composer.ide" }),
  memories: (ctx) => void ctx.dispatch({ kind: "session.notes", action: "memory" }),
  image: (ctx) => void ctx.dispatch({ kind: "composer.seedDraft", text: "Create an image of " }),
  goal: (ctx) => void ctx.dispatch({ kind: "session.goal", action: "show", sheet: "set" }),
  plan: (ctx) => {
    void ctx.dispatch({ kind: "composer.setCollaborationMode", mode: "plan" });
  },
  verify: (ctx) => {
    if (!ctx.activeProjectId) return;
    void ctx.dispatch({ kind: "composer.seedDraft", text: "/verify " });
  },
  side: (ctx) => void ctx.dispatch({ kind: "sidechat.open" }),
  fork: (ctx) => void ctx.dispatch({ kind: "history.action", action: "fork" }),
  compact: runCompactCommand,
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
