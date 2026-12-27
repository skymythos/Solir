import {
  ClefOp,
  ListFilesRequestSchema,
  ListFilesResponseSchema,
  type WorkspaceFileNode,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import type { TreeCatalog, TreePage } from "../state/toolViews";
import { canonicalFilePath } from "../types/workspace";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";
import type { ControllerContext } from "./types";

type Browse = ParsedIntentByKind<"files.browse">;
function fileKind(directory: boolean): WorkspaceFileNode["kind"] {
  if (directory) return "directory";
  return "file";
}

async function request(ctx: ControllerContext, projectId: string, page?: Browse) {
  const sessionId = resolveWorkspaceSessionId(ctx.store.getState(), projectId, undefined);
  const result = await ctx.clef.call({
    op: ClefOp.PROJECT_LIST_FILES,
    reqSchema: ListFilesRequestSchema,
    reqInit: {
      projectId,
      sessionId,
      relPath: page?.directory ?? "",
      filter: page?.filter,
      directChildren: page?.directory !== undefined,
    },
    resSchema: ListFilesResponseSchema,
  });
  const files = result.files
    .filter((f) => f.path && f.path === canonicalFilePath(f.path))
    .map((f) => ({
      path: f.path,
      name: f.name,
      kind: fileKind(f.isDir),
      size: Number(f.size),
      language: f.language || undefined,
    }));
  return { files, scoped: result.scoped, truncated: result.truncated };
}

export async function refreshProjectFilesQuiet(ctx: ControllerContext, projectId: string) {
  const { sessionViewKey, fileCatalog, activeProjectId } = ctx.store.getState();
  if (projectId !== activeProjectId) return;
  const id = globalThis.crypto.randomUUID();
  const current = () => {
    const state = ctx.store.getState();
    return state.sessionViewKey === sessionViewKey && state.fileCatalog?.id === id;
  };
  const previous = { truncated: false, folders: new Map<string, TreePage>(), ...fileCatalog, id };
  ctx.store.setState({ fileCatalog: { ...previous, status: "loading" } });
  try {
    const { files, truncated } = await request(ctx, projectId);
    if (!current()) return;
    ctx.store.setState({
      files,
      fileCatalog: { id, truncated, folders: new Map(), status: "ready" },
    });
  } catch {
    if (current()) ctx.store.setState({ fileCatalog: { ...previous, status: "failed" } });
  }
}

function getPage(catalog: TreeCatalog, page: Browse) {
  if (page.target === "mention" && page.filter) return catalog.mention;
  if (page.filter) return catalog.search;
  return catalog.folders.get(page.directory ?? "");
}
function withPage(catalog: TreeCatalog, page: Browse, data: TreePage): TreeCatalog {
  if (page.target === "mention" && page.filter) return { ...catalog, mention: data };
  if (page.filter) return { ...catalog, search: data };
  const folders = new Map(catalog.folders);
  folders.set(page.directory ?? "", data);
  return { ...catalog, folders };
}

function inCatalog(catalog: TreeCatalog, page: Browse) {
  const last = getPage(catalog, page);
  return Boolean(last && last.filter === page.filter && last.status !== "failed");
}

export async function browseFiles(ctx: ControllerContext, page: Browse) {
  const { activeProjectId, sessionViewKey, fileCatalog } = ctx.store.getState();
  if (!activeProjectId) return;
  if (page.directory === undefined && !page.filter)
    return refreshProjectFilesQuiet(ctx, activeProjectId);
  if (!fileCatalog?.truncated || fileCatalog.status !== "ready") return;
  if (inCatalog(fileCatalog, page)) return;
  const id = globalThis.crypto.randomUUID();
  const loading: TreePage = {
    id,
    status: "loading",
    filter: page.filter,
    files: [],
    truncated: false,
  };
  ctx.store.setState({ fileCatalog: withPage(fileCatalog, page, loading) });
  function finish(result: TreePage) {
    ctx.store.setState((s) => {
      const catalog = s.fileCatalog;
      if (s.sessionViewKey !== sessionViewKey || !catalog || getPage(catalog, page)?.id !== id)
        return s;
      return { fileCatalog: withPage(catalog, page, result) };
    });
  }
  try {
    const { files, truncated, scoped } = await request(ctx, activeProjectId, page);
    if (!scoped) return finish({ ...loading, status: "unsupported" });
    finish({ ...loading, files, truncated, status: "ready" });
  } catch {
    finish({ ...loading, status: "failed" });
  }
}
