import {
  currentCoordination,
  localProjectMain,
  isSessionCliLocked,
  sessionRuntime,
  threadChoice,
} from "@solir/stave";
import type { SubagentActivityItem } from "@solir/protocol";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { ConversationModel } from "./ConversationModel";
import { ModelPicker } from "./ModelPicker";

export function ProjectModels({ locked }: { readonly locked: boolean }) {
  const { t } = useI18n();
  const main = useSlice(localProjectMain);
  if (!main) return null;
  return (
    <div className="grid gap-2">
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-xs"
        data-testid="project-coordinator-model"
      >
        <span className="shrink-0 text-muted-foreground">{t("thread.coordinator")}</span>
        <ConversationModel />
      </div>
      <ThreadModel disabled={locked} />
    </div>
  );
}

function useThreadSelection(task: SubagentActivityItem | undefined) {
  const toolId = useSlice((s) => task?.toolId || s.selectedCli);
  const view = useSlice((s) => s.projectThreads);
  const settings = useSlice(currentCoordination);
  const defaults = settings?.newThreads;
  const session = useSlice((s) =>
    s.sessions.find((item) => item.id === (task?.proposal?.targetSessionId || s.activeSessionId))
  );
  const cli = useSlice((s) => s.clis.find((item) => item.id === toolId));
  const locked = useSlice(isSessionCliLocked) || (!task && !settings?.revision);
  let choice = { model: "", effort: "" };
  if (defaults?.toolId === toolId) choice = defaults;
  if (task) choice = threadChoice(view, task, defaults);
  const runtime = sessionRuntime(cli, session, choice.model);
  return { toolId, defaults, locked, choice, runtime, revision: settings?.revision };
}

export function ThreadModel({
  task,
  disabled,
}: {
  readonly task?: SubagentActivityItem;
  readonly disabled?: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const { toolId, defaults, locked, choice, runtime, revision } = useThreadSelection(task);
  if (!runtime) return null;
  let label = t("threads.defaults");
  if (task) label = t("threads.model");
  const apply = (model: string, effort: string) =>
    void dispatch({
      kind: "project.threadOptions",
      viewKey,
      id: task?.id,
      model,
      effort,
      toolId,
      expectedRevision: revision,
    });
  let inherit;
  if (!task)
    inherit = {
      label: t("threads.followSuggestion"),
      active: defaults?.toolId !== toolId,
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
        disabled={locked || disabled}
        inherit={inherit}
        onChange={(model, effort) => apply(model || "auto", effort)}
      />
    </div>
  );
}
