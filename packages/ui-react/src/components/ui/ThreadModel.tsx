import { isSessionCliLocked, sessionRuntime, threadChoice } from "@solir/stave";
import type { SubagentActivityItem } from "@solir/protocol";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { ModelPicker } from "./ModelPicker";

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
