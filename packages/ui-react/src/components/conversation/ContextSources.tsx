import {
  ChevronDown,
  ChevronRight,
  FileText,
  MessagesSquare,
  SquareArrowOutUpRight,
} from "lucide-react";
import { useCallback, useState } from "react";
import type { ProjectThread } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useRepository, useWorkspaceRead } from "../../primitives/useWorkspaceRead";
import { splitKnowledge } from "../ui/projectMemoryContent";
import { threadListRows, useProjectThreads } from "../ui/useProjectActivity";
import { sessionReferencesFile } from "./useConversationResources";
import { useOpenThread } from "./useProjectThreads";

const previewLimit = 600;
const visibleFiles = 5;

export function ContextInstructions({ projectId }: { readonly projectId: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const entry = useSlice((s) => s.projectMemoryByProjectId[projectId]);
  if (!entry) return null;
  const { goal, instructions } = splitKnowledge(entry.content);
  if (!(goal || instructions || entry.error || entry.loading)) return null;
  return (
    <section className="border-b border-border/60 px-4 py-4">
      {goal && (
        <div className="mb-2">
          <h3 className="text-sm font-semibold">{t("projectKnowledge.goal")}</h3>
          <p className="mt-1 max-h-32 overflow-y-auto text-[13px] leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {goal}
          </p>
        </div>
      )}
      {instructions && (
        <>
          <h3 className="text-sm font-semibold">{t("projectKnowledge.memoryTitle")}</h3>
          <p className="mt-2 max-h-48 overflow-y-auto text-[13px] leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {instructions}
          </p>
        </>
      )}
      {entry.loading && (
        <output className="text-xs text-muted-foreground">{t("activity.loading")}</output>
      )}
      {entry.error && (
        <button
          type="button"
          className="mt-2 cursor-pointer text-xs hover:underline"
          onClick={() => void dispatch({ kind: "project.loadMemory", projectId })}
        >
          {t("projectKnowledge.reloadMemory")}
        </button>
      )}
    </section>
  );
}

function FileReference({ row, path }: { readonly row: ProjectThread; readonly path: string }) {
  const { t } = useI18n();
  const open = useOpenThread();
  const id = row.child?.id;
  const used = useSlice((s) => id && sessionReferencesFile(s, id, path));
  if (!used) return null;
  return (
    <button
      type="button"
      data-testid={"using-" + id}
      className="mt-3 flex w-full cursor-pointer items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
      onClick={() => open(id)}
    >
      <MessagesSquare className="size-3.5 shrink-0" />
      <span className="truncate">{t("threads.referencedIn", { title: row.title })}</span>
      <ChevronRight className="size-3 shrink-0" />
    </button>
  );
}

interface SourceFile {
  readonly content: string | null;
  readonly redacted?: boolean;
  readonly isBinary: boolean;
  readonly truncated: boolean;
}

function PreviewText({ data }: { readonly data: SourceFile }) {
  const { t } = useI18n();
  if (data.redacted) return <p>{t("threads.protectedFile")}</p>;
  if (data.isBinary) return <p>{t("files.binaryUnsupported")}</p>;
  const text = data.content ?? "";
  return (
    <p className="max-h-48 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
      {text.slice(0, previewLimit)}
      {(data.truncated || text.length > previewLimit) && "…"}
    </p>
  );
}

function SourcePreview({ path, onOpen }: { readonly path: string; readonly onOpen: () => void }) {
  const { t } = useI18n();
  const { reader, key } = useRepository("");
  const read = useCallback(() => reader.previewSource(path), [reader, path]);
  const { data, failed, mount, retry } = useWorkspaceRead(JSON.stringify([key, path]), read);
  const rows = threadListRows(useProjectThreads());
  return (
    <div ref={mount} className="mb-2 rounded-lg bg-foreground/[0.035] p-3 text-[13px] leading-5">
      {!data && !failed && <output>{t("files.loading")}</output>}
      {failed && (
        <button type="button" className="cursor-pointer hover:underline" onClick={retry}>
          {t("files.readError")} · {t("tool.retry")}
        </button>
      )}
      {data && <PreviewText data={data} />}
      {rows.map((row) => (
        <FileReference key={row.id} row={row} path={path} />
      ))}
      <button
        type="button"
        onClick={onOpen}
        className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <SquareArrowOutUpRight className="size-3.5" />
        {t("review.openFile")}
      </button>
    </div>
  );
}

export function ContextSources({ onOpen }: { readonly onOpen: (path: string) => void }) {
  const { t } = useI18n();
  const [selected, select] = useState("");
  const files = useSlice((s) => s.files);
  const top = files.filter((file) => file.kind === "file").slice(0, visibleFiles);
  return (
    <section className="px-4 pt-4">
      <h3 className="mb-2 text-sm font-semibold">{t("threads.projectSources")}</h3>
      {top.map(({ path }) => (
        <div key={path}>
          <button
            data-testid={"source-" + path}
            type="button"
            aria-expanded={selected === path}
            onClick={() => select((selected !== path && path) || "")}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2.5 text-left text-[13px] hover:bg-secondary"
          >
            <FileText className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{path}</span>
            {selected === path && <ChevronDown className="ml-auto size-3.5 shrink-0" />}
            {selected !== path && <ChevronRight className="ml-auto size-3.5 shrink-0" />}
          </button>
          {selected === path && <SourcePreview path={path} onOpen={() => onOpen(path)} />}
        </div>
      ))}
    </section>
  );
}
