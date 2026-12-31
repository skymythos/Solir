import type {
  AgentPermission,
  GuardianPolicyState,
  SessionSummary,
  WorkspaceProject,
} from "@solir/protocol";
import { isLocalSession, projectWorkspaceRoot, type ProjectLocation } from "./threadPanel";

export const permissionRuntimeIds = ["codex", "claude", "agy"] as const;
export type PermissionRuntime = (typeof permissionRuntimeIds)[number];

export type AgentPermissionChange = {
  readonly toolId: PermissionRuntime;
  readonly sessionId: string;
  readonly mode: AgentPermission | "inherit";
  readonly confirmFull: boolean;
  readonly revision: number;
};

export function isPermissionRuntime(tool: string): tool is PermissionRuntime {
  return permissionRuntimeIds.some((id) => id === tool);
}

export function agentWorkspace(
  state: ProjectLocation,
  session = state.sessions.find((s) => s.id === state.activeSessionId)
) {
  if (session && isPermissionRuntime(session.cli)) return projectWorkspaceRoot(state, session);
}

export function sameWorkspace(start: ProjectLocation, current: ProjectLocation) {
  const before = agentWorkspace(start);
  const after = agentWorkspace(current);
  if (!before || !after) return before === after;
  return (
    before.id === after.id &&
    before.branch === after.branch &&
    before.worktreePath === after.worktreePath &&
    before.baselineRevision === after.baselineRevision
  );
}

export function conversationPermission(
  policy: GuardianPolicyState,
  tool: PermissionRuntime,
  session: string
) {
  const modes = policy.agentModes;
  return modes?.[tool + ":" + session] ?? modes?.[tool];
}

export type ConversationAccess =
  | {
      readonly context: "draft";
      readonly binding?: never;
      readonly value: "discuss" | "read" | "write";
    }
  | {
      readonly context: "project" | "chat" | "workspace";
      readonly binding: {
        readonly toolId: PermissionRuntime;
        readonly sessionId: string;
        readonly scope: string;
        readonly revision: number;
      };
      readonly value: AgentPermission | "discuss" | "read";
    };

interface AccessInput {
  readonly policy: GuardianPolicyState;
  readonly cli: string;
  readonly mode: string;
  readonly session: SessionSummary | undefined;
  readonly project: WorkspaceProject | undefined;
  readonly workspace?: SessionSummary;
  readonly localDraft: boolean;
}

function draftAccess(input: AccessInput): ConversationAccess | undefined {
  if (!input.localDraft || !input.project) return;
  const { mode } = input;
  if (mode === "read" || mode === "write" || mode === "discuss")
    return { context: "draft", value: mode };
}

function sessionBinding(session: SessionSummary, toolId: PermissionRuntime, input: AccessInput) {
  const scope =
    input.workspace?.worktreePath ||
    session.worktreePath ||
    input.project?.dir ||
    input.project?.name ||
    session.title;
  return { toolId, sessionId: session.id, scope, revision: input.policy.revision ?? 0 };
}

function workspacePermission(
  session: SessionSummary,
  toolId: PermissionRuntime,
  input: AccessInput
) {
  const permission = conversationPermission(input.policy, toolId, session.id);
  if (input.workspace) return permission ?? "ask";
  if (session.workspaceId && !session.parentSessionId) return;
  return permission;
}

function boundAccess(
  session: SessionSummary,
  toolId: PermissionRuntime,
  input: AccessInput
): ConversationAccess | undefined {
  const { project, mode } = input;
  const value = workspacePermission(session, toolId, input);
  if (!value) return;
  const binding = sessionBinding(session, toolId, input);
  if (!project) return { context: "chat", binding, value };
  const context = (input.workspace && "workspace") || "project";
  if (mode === "read" || mode === "discuss") return { context, binding, value: mode };
  return { context, binding, value };
}

export function conversationAccess(input: AccessInput): ConversationAccess | undefined {
  const { session, project, cli } = input;
  if (!isPermissionRuntime(cli) || (project && !isLocalSession(project))) return;
  if (!session) return draftAccess(input);
  if (
    session.sideChat ||
    session.permissionMode === "strict" ||
    !isLocalSession(session) ||
    session.cli !== cli
  )
    return;
  return boundAccess(session, cli, input);
}
