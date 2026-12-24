import { ClefOp, ReadFileRequestSchema, ReadFileResponseSchema } from "@solir/protocol";
import { completeFile } from "../state/fileDocuments";
import type { StaveState } from "../state/store";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";
import type { ControllerContext } from "./types";

type CopySource = {
  readonly content: string | null;
  readonly draft?: string;
  readonly isBinary: boolean;
  readonly rawBytes: Uint8Array | null;
  readonly truncated: boolean;
  readonly redacted?: boolean;
};

export function fileSnapshot(source: CopySource) {
  if (!completeFile(source)) return;
  if (source.isBinary) return source.rawBytes ?? undefined;
  const text = source.draft ?? source.content;
  if (text === null) return;
  return new TextEncoder().encode(text);
}

async function snapshot(
  ctx: ControllerContext,
  state: StaveState,
  projectId: string,
  path: string
) {
  const existing = Array.from(state.documents.values()).find(
    (file) => file.path === path && file.projectId === projectId
  );
  if (unsavedDocument(existing)) return;
  if (existing && !existing.document && !existing.loading && !existing.error)
    return fileSnapshot(existing);
  const sessionId = resolveWorkspaceSessionId(state, projectId, undefined);
  const result = await ctx.clef.call({
    op: ClefOp.PROJECT_READ_FILE,
    reqSchema: ReadFileRequestSchema,
    reqInit: { projectId, sessionId, relPath: path },
    resSchema: ReadFileResponseSchema,
  });
  if (result.relPath !== path) throw new Error("File target changed");
  if (existing?.document && existing.revision !== result.revision) return;
  return fileSnapshot(result);
}

function sameViewer(current: StaveState, state: StaveState) {
  return (
    current.workbenchOpen &&
    current.sessionViewKey === state.sessionViewKey &&
    current.activeWorkspaceTabId === state.activeWorkspaceTabId
  );
}

function copyTarget(ctx: ControllerContext, state: StaveState) {
  const projectId = state.activeProjectId;
  const host = ctx.native.desktop.file;
  if (!host?.saveCopy || !projectId || state.exportingFile || !state.workbenchOpen) return;
  return { projectId, save: host.saveCopy.bind(host) };
}

export async function saveFileCopy(ctx: ControllerContext, path: string) {
  const state = ctx.store.getState();
  const target = copyTarget(ctx, state);
  if (!target) return;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const active = () => sameViewer(ctx.store.getState(), state);
  ctx.store.setState({ exportingFile: path });
  try {
    const bytes = await snapshot(ctx, state, target.projectId, path);
    if (!active()) return;
    if (!bytes) return ctx.showToast(ctx.i18n.t("web:tree.partial"));
    const saved = await target.save(name, bytes);
    if (saved && active()) ctx.showToast(ctx.i18n.t("web:tree.saved", { name }));
  } catch {
    if (active()) ctx.showToast(ctx.i18n.t("web:tree.saveFailed"));
  } finally {
    ctx.store.setState({ exportingFile: undefined });
  }
}
function unsavedDocument(file: import("../state/viewTypes").FileDocument | undefined) {
  return file?.document && (file.draft !== undefined || file.redacted);
}
