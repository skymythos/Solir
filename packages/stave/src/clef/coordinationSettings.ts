import {
  ClefOp,
  CoordinationResolveRequestSchema,
  CoordinationSettingsRequestSchema,
  CoordinationSettingsResponseSchema,
  type CoordinationSettingsResponse,
} from "@solir/protocol";
import { isClefRpcError } from "./errors";
import type { CoordinationIntent } from "../types/workbenchTools";
import type { StaveState, StaveStoreApi } from "../state/types";
import type { CoordinationRequest } from "../types/projectExecution";
import { isLocalSession, localProjectMain } from "../types/threadPanel";
import {
  coordinationFields,
  coordinationMinimum,
  type CoordinationField,
} from "../types/workbench";
import type { ClefClient } from "./client";

interface CoordinationContext {
  readonly store: StaveStoreApi;
  readonly clef: ClefClient;
}
interface ThreadPreferenceChange {
  readonly kind: "newThreads";
  readonly projectId: string;
  readonly expectedRevision: string;
  readonly newThreads?: Pick<
    NonNullable<CoordinationSettingsResponse["newThreads"]>,
    "toolId" | "model" | "effort"
  >;
}

type Change =
  | Exclude<CoordinationIntent, { kind: "project.coordinationRefresh" }>
  | ThreadPreferenceChange;
type Snapshot = NonNullable<StaveState["coordinationSettings"]>;

function accessible(state: StaveState, projectId: string) {
  if (!state.connected || !state.capabilities.supportsLocalPty) return false;
  if (!projectId) return true;
  if (projectId !== state.activeProjectId) return false;
  return state.projects.some((project) => project.id === projectId && isLocalSession(project));
}

function currentRequest(state: StaveState, projectId: string) {
  if (!projectId) return state.coordinationDefaultsRequest;
  if (state.coordinationRequest?.projectId === projectId) return state.coordinationRequest;
}

function composerChoice(state: StaveState, change: Change) {
  if (change.kind !== "project.coordinationMode" || change.mode === "inherit") return false;
  if (state.activeTab !== "chat" || state.composerSending || state.composerReview) return false;
  return !!change.projectId && localProjectMain(state)?.projectId === change.projectId;
}

function readyToChange(state: StaveState, change: Change) {
  const inSettings = state.activeTab === "settings" && state.settingsSection === "projects";
  if (!inSettings && !composerChoice(state, change)) return false;
  if (currentRequest(state, change.projectId)?.status !== "ready") return false;
  let snapshot = state.coordinationDefaults;
  if (change.projectId) snapshot = state.coordinationSettings;
  if (snapshot?.projectId !== change.projectId) return false;
  return matchesSnapshot(snapshot, change);
}

function matchesSnapshot(snapshot: Snapshot, change: Change) {
  if (change.kind === "project.coordinationResolve") {
    const item = snapshot.inspections.find((row) => row.id === change.inspectionId);
    return !!item && item.stopRequired === change.confirmedStopped;
  }
  if (snapshot.revision !== change.expectedRevision) return false;
  if (change.kind === "newThreads") return !!change.projectId;
  if (change.kind === "project.coordinationMode") return snapshot.inheritedManual !== undefined;
  return coordinationFields.every((field) => {
    const value = change.overrides[field];
    return value === undefined || value <= snapshot.ceiling[field];
  });
}

function checkField(result: CoordinationSettingsResponse, field: CoordinationField) {
  const ceiling = result.ceiling?.[field];
  const effective = result.effective?.[field];
  const inherited = result.inherited?.[field];
  if (ceiling === undefined || effective === undefined || inherited === undefined)
    throw new Error("Missing coordination limit");
  const minimum = coordinationMinimum(field);
  const override = result.overrides?.[field] ?? inherited;
  if ([inherited, effective, override].some((value) => value < minimum || value > ceiling))
    throw new Error("Invalid coordination limit");
}

function checkResponse(
  result: CoordinationSettingsResponse,
  projectId: string
): asserts result is Snapshot {
  if (!result.revision || result.projectId !== projectId)
    throw new Error("Unexpected coordination scope");
  for (const field of coordinationFields) checkField(result, field);
}

function settingsUpdate(change?: Exclude<Change, { kind: "project.coordinationResolve" }>) {
  if (!change) return {};
  const { expectedRevision } = change;
  if (change.kind === "project.coordinationSave")
    return { expectedRevision, overrides: change.overrides };
  if (change.kind === "newThreads")
    return { expectedRevision, newThreads: change.newThreads ?? {} };
  if (change.mode === "inherit") return { expectedRevision, inheritMode: true };
  return { expectedRevision, manual: change.mode === "manual" };
}

function readOrChange(ctx: CoordinationContext, projectId: string, change?: Change) {
  if (change?.kind === "project.coordinationResolve")
    return ctx.clef.call({
      op: ClefOp.COORDINATION_RESOLVE,
      reqSchema: CoordinationResolveRequestSchema,
      reqInit: {
        projectId,
        inspectionId: change.inspectionId,
        confirmedStopped: change.confirmedStopped,
      },
      resSchema: CoordinationSettingsResponseSchema,
    });
  return ctx.clef.call({
    op: ClefOp.COORDINATION_SETTINGS,
    reqSchema: CoordinationSettingsRequestSchema,
    reqInit: { projectId, ...settingsUpdate(change) },
    resSchema: CoordinationSettingsResponseSchema,
  });
}

function update(ctx: CoordinationContext, request: CoordinationRequest, result?: Snapshot) {
  if (request.projectId) {
    ctx.store.setState({
      coordinationRequest: request,
      ...(result && { coordinationSettings: result }),
    });
    return;
  }
  ctx.store.setState({
    coordinationDefaultsRequest: request,
    ...(result && { coordinationDefaults: result }),
  });
}

function action(change?: Change): CoordinationRequest["action"] {
  if (!change) return "refresh";
  if (change.kind === "project.coordinationMode") return "mode";
  if (change.kind === "project.coordinationSave") return "save";
  if (change.kind === "newThreads") return "threads";
  return "resolve";
}

function requirePreferenceReceipt(result: Snapshot, change: ThreadPreferenceChange) {
  const expected = change.newThreads;
  const actual = result.newThreads;
  if (result.revision === change.expectedRevision)
    throw new Error("Thread preference revision did not advance");
  if (!expected && !actual) return;
  if (
    !expected ||
    !actual ||
    expected.toolId !== actual.toolId ||
    expected.model !== actual.model ||
    expected.effort !== actual.effort
  )
    throw new Error("Unexpected new thread preference receipt");
}

function requireReceipt(result: Snapshot, change?: Change) {
  if (change?.kind === "newThreads") {
    requirePreferenceReceipt(result, change);
    return;
  }
  if (change?.kind !== "project.coordinationMode") return;
  const expected = settingsUpdate(change);
  if (
    result.inheritedManual === undefined ||
    result.revision === change.expectedRevision ||
    result.manual !== expected.manual
  )
    throw new Error("Unexpected execution mode receipt");
}

async function collectResponse(
  ctx: CoordinationContext,
  request: CoordinationRequest,
  change?: Change
) {
  const { projectId } = request;
  try {
    const result = await readOrChange(ctx, projectId, change);
    if (currentRequest(ctx.store.getState(), projectId) !== request) return;
    checkResponse(result, projectId);
    requireReceipt(result, change);
    if (!accessible(ctx.store.getState(), projectId)) {
      update(ctx, { ...request, status: "failed" });
      return;
    }
    update(ctx, { ...request, status: "ready" }, result);
  } catch (error) {
    if (currentRequest(ctx.store.getState(), projectId) !== request) return;
    const conflict = isClefRpcError(error) && error.reason === "COORDINATION_REVISION_CHANGED";
    update(ctx, { ...request, status: "failed", conflict });
  }
}

export async function sendCoordination(
  ctx: CoordinationContext,
  projectId: string,
  change?: Change
) {
  const state = ctx.store.getState();
  if (!accessible(state, projectId) || currentRequest(state, projectId)?.status === "pending")
    return;
  if (change && !readyToChange(state, change)) return;
  const request: CoordinationRequest = { projectId, action: action(change), status: "pending" };
  update(ctx, request);
  await collectResponse(ctx, request, change);
  if (!projectId && change) await refreshInheritedSettings(ctx);
}

async function refreshInheritedSettings(ctx: CoordinationContext) {
  if (ctx.store.getState().coordinationDefaultsRequest?.status !== "ready") return;
  const active = ctx.store.getState().activeProjectId;
  ctx.store.setState({ coordinationRequest: undefined, coordinationSettings: undefined });
  if (active) await refreshCoordinationSettings(ctx, active);
}

export function refreshCoordinationSettings(
  ctx: CoordinationContext,
  projectId: string
): Promise<void> {
  return sendCoordination(ctx, projectId);
}
