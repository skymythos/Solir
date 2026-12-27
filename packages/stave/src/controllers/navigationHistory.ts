import type { CodePoint } from "../types/navigation";
import {
  navigationTrail,
  type NavigationTrail,
  type NavigationQuery,
  type CodeNavigationState,
} from "../state/codeNavigation";
import { canonicalFilePath } from "../types/workspace";
import { completeText, selectedFile } from "../types/fileDocument";
import { openDocument } from "../state/fileDocuments";
import { parseNonEmptyTrimmed } from "../types/values";
import { readProjectFile } from "./workspaceDocuments";
import type { StaveState } from "../state/types";
import type { ControllerContext } from "./types";

const historyCapacity = 64;

export function updateNavigation(ctx: ControllerContext, patch: Partial<CodeNavigationState>) {
  ctx.store.setState((s) => ({ codeNavigation: { ...s.codeNavigation, ...patch } }));
}

type Direction = "back" | "forward";
type Step = Direction | "choose";

function advance(
  trail: NavigationTrail | undefined,
  origin: CodePoint,
  step: Step
): NavigationTrail {
  const back = trail?.back ?? [];
  const forward = trail?.forward ?? [];
  if (step === "back")
    return { back: back.slice(0, -1), forward: [...forward.slice(-(historyCapacity - 1)), origin] };
  const next = [...back.slice(-(historyCapacity - 1)), origin];
  if (step === "forward") return { back: next, forward: forward.slice(0, -1) };
  return { back: next, forward: [] };
}

function referenceRange(row: NonNullable<NavigationQuery["reply"]>["locations"][number]) {
  const { path, line, character, endLine, endCharacter } = row;
  return { path, line, character, endLine, endCharacter };
}

function stale(ctx: ControllerContext) {
  const { query } = ctx.store.getState().codeNavigation;
  if (query) updateNavigation(ctx, { query: { ...query, error: "stale" } });
}

async function openPoint(
  ctx: ControllerContext,
  point: CodePoint,
  origin: CodePoint,
  { step, reference }: { step: Step; reference?: NavigationTrail["reference"] }
) {
  const before = ctx.store.getState();
  const path = parseNonEmptyTrimmed(canonicalFilePath(point.path));
  if (!path || path !== point.path) return;
  const viewKey = before.sessionViewKey;
  const open = [...before.documents.values()].find((doc) => doc.path === path);
  if (open?.draft !== undefined && path !== origin.path && step === "choose") return stale(ctx);
  const trail = { ...advance(navigationTrail(before), origin, step), reference };
  updateNavigation(ctx, { query: undefined });
  if (path !== origin.path) await readProjectFile(ctx, { kind: "project.readFile", path });
  revealPoint(ctx, point, step, { trail, viewKey });
}

function revealPoint(
  ctx: ControllerContext,
  point: CodePoint,
  step: Step,
  { trail, viewKey }: { trail: NavigationTrail; viewKey: string }
) {
  const state = ctx.store.getState();
  const doc = selectedFile(state);
  if (
    state.sessionViewKey !== viewKey ||
    doc.path !== point.path ||
    !completeText(doc) ||
    doc.error
  )
    return;
  const tab = state.workspaceTabs.find((t) => t.id === state.activeWorkspaceTabId);
  if (!tab) return;
  const trails = new Map(state.codeNavigation.trails).set(viewKey, trail);
  if (step === "choose" && doc.revision !== point.revision) {
    updateNavigation(ctx, {
      trails,
      query: { action: "status", id: crypto.randomUUID(), origin: point, error: "stale" },
    });
    return;
  }
  ctx.store.setState({
    ...openDocument(state, tab, {
      ...doc,
      highlightLine: point.line + 1,
      reveal: point,
      viewer: undefined,
    }),
    codeNavigation: { ...state.codeNavigation, trails },
  });
}

export function currentPoint(state: StaveState, line: number, character: number): CodePoint {
  const doc = selectedFile(state);
  return { path: doc.path, revision: doc.revision ?? "", line, character };
}

export function chooseLocation(ctx: ControllerContext, query: NavigationQuery, index: number) {
  if (ctx.store.getState().codeNavigation.query?.id !== query.id) return;
  if (!query.reply || query.error) return;
  const locations = query.reply.locations;
  const target = locations[index];
  if (!target) return;
  const next = locations[index + 1] ?? locations[0];
  if (query.action !== "references" || !next)
    return openPoint(ctx, target, query.origin, { step: "choose" });
  return openPoint(ctx, target, query.origin, {
    step: "choose",
    reference: {
      current: referenceRange(target),
      next: referenceRange(next),
    },
  });
}

export function moveHistory(ctx: ControllerContext, step: Direction, origin: CodePoint) {
  const target = navigationTrail(ctx.store.getState())?.[step].at(-1);
  if (target) return openPoint(ctx, target, origin, { step });
}
