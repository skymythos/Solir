import { useMemo } from "react";
import { ChevronLeft, CornerUpLeft, Expand, GitBranch, Shield } from "lucide-react";
import {
  isSessionCliLocked,
  sessionRuntime,
  threadResult,
  threadChoice,
  visibleProjectThreadId,
  type ProjectThread,
} from "@solir/stave";
import type { SubagentActivityItem } from "@solir/protocol";
import { StaveProvider, useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { ModelPicker } from "../ui/ModelPicker";
import { Button } from "../ui/button";
import { StartThreads, ThreadStatus } from "./ThreadCards";
import { SideChatBody } from "./SideChatPanel";
import { useOpenThread } from "./useProjectThreads";

export function ThreadModel({ task }: { readonly task?: SubagentActivityItem }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const toolId = useSlice((s) => task?.toolId || s.selectedCli);
  const view = useSlice((s) => s.projectThreads);
  const session = useSlice((s) =>
    s.sessions.find((item) => item.id === (task?.proposal?.targetSessionId || s.activeSessionId))
  );
  const cli = useSlice((s) => s.clis.find((item) => item.id === toolId));
  const locked = useSlice(isSessionCliLocked);
  let choice = { model: "", effort: "" };
  if (view.defaults?.toolId === toolId) choice = view.defaults;
  if (task) choice = threadChoice(view, task);
  const runtime = sessionRuntime(cli, session, choice.model);
  if (!runtime) return null;
  let label = t("threads.defaults");
  if (task) label = t("threads.model");
  const apply = (model: string, effort: string) =>
    void dispatch({ kind: "project.threadOptions", viewKey, id: task?.id, model, effort });
  let inherit;
  if (!task)
    inherit = {
      label: t("threads.followSuggestion"),
      active: view.defaults?.toolId !== toolId,
      reset: () => apply("", ""),
    };
  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-xs"
      data-testid="project-thread-model"
    >
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <ModelPicker
        runtime={runtime}
        model={choice.model}
        effort={choice.effort}
        disabled={locked}
        inherit={inherit}
        onChange={(model, effort) => apply(model || "auto", effort)}
      />
    </div>
  );
}

function Instructions({ task }: { readonly task: SubagentActivityItem }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const view = useSlice((s) => s.projectThreads);
  const sending = useSlice(isSessionCliLocked);
  const choice = threadChoice(view, task);
  return (
    <label className="grid gap-2 text-[13px] font-medium">
      {t("threads.note")}
      <textarea
        className="min-h-20 resize-y rounded-xl border border-border bg-background px-3 py-2 text-sm font-normal placeholder:text-muted-foreground"
        value={choice.note}
        disabled={sending}
        placeholder={t("threads.noteHint")}
        onChange={(e) =>
          void dispatch({
            kind: "project.threadOptions",
            viewKey,
            id: task.id,
            model: choice.model,
            effort: choice.effort,
            note: e.currentTarget.value,
          })
        }
      />
    </label>
  );
}

function AssignmentText({ task }: { readonly task: SubagentActivityItem }) {
  const { t } = useI18n();
  const target = useSlice((s) =>
    s.sessions.find((item) => item.id === task.proposal?.targetSessionId)
  );
  const write = task.proposal?.useWorktree;
  const Icon = (write && GitBranch) || Shield;
  return (
    <section className="space-y-2">
      <h4 className="text-xs font-medium text-muted-foreground">{t("threads.assigned")}</h4>
      <p className="leading-relaxed whitespace-pre-wrap wrap-anywhere select-text">{task.prompt}</p>
      <p className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
        <Icon className="mt-0.5 size-3.5 shrink-0" />
        {write && t("threads.editScope")}
        {!write && t("threads.read")}
      </p>
      {target && (
        <p className="text-xs text-muted-foreground">
          {t("threads.reuse", { title: target.title })}
        </p>
      )}
    </section>
  );
}

function Assignment({
  row,
  task,
}: {
  readonly row: ProjectThread;
  readonly task: SubagentActivityItem;
}) {
  const { t } = useI18n();
  return (
    <div className="solir-thin-scroll flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 text-sm">
      <AssignmentText task={task} />
      {row.status === "pending" && (
        <>
          <Instructions task={task} />
          <div className="mt-auto grid gap-3 border-t border-border pt-3">
            <ThreadModel task={task} />
            <StartThreads rows={[row]} />
          </div>
        </>
      )}
      {row.status === "running" && <output>{t("threads.starting")}</output>}
      {row.status === "unavailable" && <p>{t("threads.archived")}</p>}
      {(row.status === "failed" || row.status === "interrupted") && (
        <p role="alert" className="wrap-anywhere">
          {task.summary || t("threads.problem")}
        </p>
      )}
    </div>
  );
}

function ChildConversation({ id }: { readonly id: string }) {
  const graph = useStaveGraph();
  const { t } = useI18n();
  const binding = useMemo(() => graph.sideChat?.(id), [id, graph]);
  if (!binding) return <p className="p-3 text-sm">{t("threads.archived")}</p>;
  return (
    <div
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden [&_.solir-thread-column]:px-3"
      data-testid="project-thread-conversation"
    >
      <StaveProvider key={id} graph={binding}>
        <SideChatBody project />
      </StaveProvider>
    </div>
  );
}

function OpenFullThread({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const current = useSlice(visibleProjectThreadId);
  if (current !== id) return null;
  const open = () => {
    if (visibleProjectThreadId(graph.getState()) !== id) return;
    void graph.dispatcher.dispatch({ kind: "session.select", sessionId: id });
  };
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="size-7 shrink-0 rounded-lg text-muted-foreground"
      aria-label={t("sidebar.openChat")}
      title={t("sidebar.openChat")}
      onClick={open}
    >
      <Expand className="size-4" />
    </Button>
  );
}

function ReturnThread({
  row,
  compact,
}: {
  readonly row: ProjectThread;
  readonly compact: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const enabled = useSlice(
    (s) => !s.composerSending && !s.composerReview && !!threadResult(s, row)
  );
  if (!enabled) return null;
  const stage = async () => {
    await dispatch({ kind: "project.returnThread", viewKey, id: row.id, closePanel: compact });
    document.getElementById("solir-composer-input")?.focus();
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 shrink-0 gap-1 rounded-lg px-2 text-xs shadow-none"
      title={t("threads.returnHint")}
      data-testid="project-return"
      onClick={() => void stage()}
    >
      <CornerUpLeft className="size-3.5" />
      {t("threads.return")}
    </Button>
  );
}

export function ProjectThreadDetail({
  row,
  compact,
}: {
  readonly row: ProjectThread;
  readonly compact: boolean;
}) {
  const { t } = useI18n();
  const open = useOpenThread();
  return (
    <>
      <header className="flex min-w-0 items-center gap-2 border-b border-border/60 px-2 py-2.5">
        <button
          type="button"
          aria-label={t("threads.back")}
          onClick={() => open()}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
        </button>
        <div className="grid min-w-0 flex-1 gap-1">
          <h3 className="truncate text-[13px] font-semibold" title={row.title}>
            {row.title}
          </h3>
          <ThreadStatus row={row} />
        </div>
        <ReturnThread row={row} compact={compact} />
        {row.child && <OpenFullThread id={row.child.id} />}
      </header>
      {row.child && <ChildConversation id={row.child.id} />}
      {!row.child && row.suggestion && <Assignment task={row.suggestion} row={row} />}
    </>
  );
}
