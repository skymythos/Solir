import {
  ClefOp,
  InputAction,
  ProjectInputsRequestSchema,
  ProjectInputsResponseSchema,
  type MessageInitShape,
  type ProjectInput,
} from "@solir/protocol";
import type { ReadContext } from "../controllers/types";
import { localProjectMain } from "../types/threadPanel";

type InputRecord = Pick<ProjectInput, "path" | "revision" | "size">;
type Request = MessageInitShape<typeof ProjectInputsRequestSchema>;
type Selection = { readonly file: File; readonly item: InputRecord };
export type ProjectImport = {
  readonly files: readonly Selection[];
  readonly replacements: readonly string[];
};
type Update = (progress: {
  readonly completed: number;
  readonly total: number;
  readonly publishing: boolean;
}) => void;

const chunkBytes = 2 * 1024 * 1024;
const fileLimit = 1000;
const singleLimit = 480 * 1024 * 1024;
const totalLimit = 2 * 1024 * 1024 * 1024;
const folderLimit = 10;

function includePath(path: string) {
  return path.split("/").every((part) => part && !part.startsWith(".") && part !== "node_modules");
}

function checkSelection(files: readonly Selection[], prior: readonly InputRecord[]) {
  if (!files.length) return "empty" as const;
  if (files.length > fileLimit) return "limit" as const;
  if (files.some(({ file }) => file.size > singleLimit)) return "limit" as const;
  if (files.reduce((total, row) => total + row.file.size, 0) > totalLimit) return "limit" as const;
  const paths = files.map(({ item }) => item.path.toLowerCase());
  if (new Set(paths).size !== paths.length) return "duplicate" as const;
  const names = paths.concat(prior.map((row) => row.path.toLowerCase()));
  const folders = names.filter((path) => path.includes("/")).map((path) => path.split("/")[0]);
  if (new Set(folders).size > folderLimit) return "folders" as const;
}

export function planProjectImport(
  chosen: readonly File[],
  prior: readonly InputRecord[]
): ProjectImport | { readonly issue: NonNullable<ReturnType<typeof checkSelection>> } {
  const byName = new Map(prior.map((item) => [item.path.toLowerCase(), item]));
  const files: Selection[] = [];
  const replacements: string[] = [];
  for (const file of chosen) {
    const path = file.webkitRelativePath || file.name;
    if (!includePath(path)) continue;
    const current = byName.get(path.toLowerCase());
    if (current) replacements.push(current.path);
    files.push({
      file,
      item: { path, size: BigInt(file.size), revision: current?.revision || "" },
    });
  }
  const issue = checkSelection(files, prior);
  if (issue) return { issue } as const;
  return { files, replacements } satisfies ProjectImport;
}

function readChunk(chunk: Blob, signal: AbortSignal) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    signal.addEventListener("abort", stop, { once: true });
    reader.addEventListener("loadend", () => {
      signal.removeEventListener("abort", stop);
      const data = reader.result;
      if (!data || typeof data === "string")
        return reject(reader.error ?? new Error("Project file unreadable"));
      resolve(new Uint8Array(data));
    });
    reader.readAsArrayBuffer(chunk);
  });
}

export function projectInputLibrary(graph: ReadContext) {
  const state = graph.getState();
  const projectId = state.activeProjectId || "";
  const { sessionViewKey, activeWorkspaceTabId } = state;
  function current() {
    const now = graph.getState();
    return (
      !!projectId &&
      now.activeProjectId === projectId &&
      now.connected &&
      now.sessionViewKey === sessionViewKey &&
      now.activeWorkspaceTabId === activeWorkspaceTabId &&
      now.activeTab === "chat" &&
      now.summaryOpen &&
      now.projectThreads.pane === "files" &&
      !!localProjectMain(now)
    );
  }
  function check(signal?: AbortSignal) {
    if (signal?.aborted || !current()) throw new Error("Project context closed");
  }
  async function call(input: Request) {
    const result = await graph.clef.call({
      op: ClefOp.PROJECT_INPUTS,
      reqSchema: ProjectInputsRequestSchema,
      reqInit: { ...input, projectId },
      resSchema: ProjectInputsResponseSchema,
    });
    if (result.projectId !== projectId) throw new Error("Unexpected project response");
    return result;
  }
  async function load(input: Request) {
    check();
    const result = await call(input);
    check();
    return result;
  }
  async function preview(item: InputRecord) {
    const result = await load({ action: InputAction.READ, files: [item] });
    const [first] = result.files;
    if (first?.path !== item.path || first.revision !== item.revision || result.files.length !== 1)
      throw new Error("Project file changed");
    return result;
  }
  async function append(batch: string, file: File, index: number, signal: AbortSignal) {
    for (let offset = 0; offset < file.size; offset += chunkBytes) {
      check(signal);
      const content = await readChunk(file.slice(offset, offset + chunkBytes), signal);
      check(signal);
      const part = await call({
        action: InputAction.APPEND,
        batch,
        index,
        offset: BigInt(offset),
        content,
      });
      if (part.batch !== batch) throw new Error("Project upload changed");
    }
  }
  async function upload(plan: ProjectImport, signal: AbortSignal, update: Update) {
    check(signal);
    const files = plan.files.map(({ item }) => item);
    const { batch } = await call({ action: InputAction.PREPARE, files });
    if (!batch) throw new Error("Missing project upload");
    const total = files.length;
    try {
      for (const [index, { file }] of plan.files.entries()) {
        await append(batch, file, index, signal);
        update({ completed: index + 1, total, publishing: false });
      }
      check(signal);
      update({ completed: total, total, publishing: true });
      return await load({ action: InputAction.PUBLISH, batch });
    } catch (error) {
      await call({ action: InputAction.CANCEL, batch });
      throw error;
    }
  }
  return {
    list: () => load({ action: InputAction.LIST }),
    remove: (files: readonly InputRecord[]) =>
      load({ action: InputAction.REMOVE, files: [...files] }),
    preview,
    upload,
  };
}
