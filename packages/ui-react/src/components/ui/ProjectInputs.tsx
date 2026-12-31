import { IssueLabel, Picker, useProjectFiles, type Issue } from "./ProjectStarter";
import { useCallback, useMemo, useRef, useState } from "react";
import { projectInputLibrary, planProjectImport, type ProjectImport } from "@solir/stave";
import type { ProjectInput } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { useWorkspaceRead } from "../../primitives/useWorkspaceRead";
import { Button } from "./button";
import { ProjectInputList } from "./ProjectInputList";

type Step =
  | { state: "idle" | "saved" | "publishing" }
  | { state: "confirm"; plan: ProjectImport }
  | { state: "remove"; item: ProjectInput }
  | { state: "upload"; completed: number; total: number }
  | { state: "issue"; issue: Issue };

function ImportFeedback({
  step,
  cancel,
  proceed,
  retry,
}: {
  step: Step;
  cancel: () => void;
  proceed: () => void;
  retry: () => void;
}) {
  const { t } = useI18n();
  if (step.state === "idle") return null;
  if (step.state === "saved")
    return (
      <output className="my-1 block text-xs text-muted-foreground">
        {t("contextInputs.saved")}
      </output>
    );
  if (step.state === "publishing")
    return <output className="my-1 text-xs">{t("contextInputs.publishing")}</output>;
  if (step.state === "issue")
    return (
      <div role="alert" className="mt-1 text-xs text-muted-foreground">
        <IssueLabel issue={step.issue} />
        <Button type="button" size="sm" variant="ghost" onClick={retry}>
          {t("projectKnowledge.reloadMemory")}
        </Button>
      </div>
    );
  return (
    <div aria-live="polite" className="mt-1 rounded-lg bg-muted/45 p-2.5 text-xs leading-5">
      {step.state === "upload" &&
        t("contextInputs.uploading", { completed: step.completed, total: step.total })}
      {step.state === "confirm" && (
        <>
          <p className="font-medium">{t("contextInputs.replaceAsk")}</p>
          <ul className="max-h-28 overflow-auto wrap-anywhere">
            {step.plan.replacements.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </>
      )}
      {step.state === "remove" && (
        <p className="wrap-anywhere">{t("contextInputs.removeAsk", { name: step.item.path })}</p>
      )}
      <div className="mt-1 flex justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={cancel}>
          {t("contextInputs.cancel")}
        </Button>
        {step.state === "confirm" && (
          <Button size="sm" onClick={proceed}>
            {t("contextInputs.replace")}
          </Button>
        )}
        {step.state === "remove" && (
          <Button size="sm" onClick={proceed}>
            {t("contextInputs.remove")}
          </Button>
        )}
      </div>
    </div>
  );
}

function useInputLibrary(projectId: string) {
  const graph = useStaveGraph();
  const library = useMemo(() => projectInputLibrary(graph), [graph]);
  const project = useSlice((s) => s.projects.find((p) => p.id === projectId));
  const list = useCallback(async () => {
    if (!project || project.archived) throw new Error("Project unavailable");
    return library.list();
  }, [library, project]);
  return { library, ...useWorkspaceRead(projectId, list) };
}

export function ProjectInputs({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [step, set] = useState<Step>({ state: "idle" });
  const active = useRef<AbortController | null>(null);
  const { library, data, failed, mount, retry } = useInputLibrary(projectId);
  const { take } = useProjectFiles();
  const disabled = !data || !["idle", "saved", "issue"].includes(step.state);
  const lifetime = useCallback((node: HTMLElement | null) => {
    if (node) return () => active.current?.abort();
  }, []);
  function refresh() {
    set({ state: "idle" });
    retry();
  }
  async function run(choice: Extract<Step, { state: "confirm" | "remove" }>) {
    if (active.current) return;
    const control = new AbortController();
    active.current = control;

    try {
      if (choice.state === "remove") {
        set({ state: "publishing" });
        await library.remove([choice.item]);
      } else {
        set({ state: "upload", completed: 0, total: choice.plan.files.length });
        await library.upload(choice.plan, control.signal, (event) => {
          if (event.publishing) return set({ state: "publishing" });
          set({ state: "upload", completed: event.completed, total: event.total });
        });
      }
      set({ state: "saved" });
      retry();
    } catch {
      if (control.signal.aborted) set({ state: "idle" });
      else set({ state: "issue", issue: "error" });
    } finally {
      active.current = null;
    }
  }
  function select(files: File[]) {
    if (!data || disabled) return;
    const plan = planProjectImport(files, data.files);
    if ("issue" in plan) return set({ state: "issue", issue: plan.issue });
    if (plan.replacements.length) return set({ state: "confirm", plan });
    void run({ state: "confirm", plan });
  }
  function acceptInitial(element: HTMLElement | null) {
    if (!element || disabled) return;
    const files = take?.(projectId);
    if (files) select(files);
  }
  function cancel() {
    if (active.current) return active.current.abort();
    set({ state: "idle" });
  }
  function proceed() {
    if (step.state === "confirm" || step.state === "remove") void run(step);
  }
  return (
    <section
      ref={lifetime}
      className="border-b border-border/60 px-4 py-3"
      data-testid="context-inputs"
    >
      <div ref={mount} className="flex items-center gap-0.5">
        <h3 ref={acceptInitial} className="mr-auto text-sm font-semibold">
          {t("contextInputs.title")}
        </h3>
        <Picker disabled={disabled} select={select} />
        <Picker folder disabled={disabled} select={select} />
      </div>
      {failed && (
        <Button type="button" size="sm" variant="ghost" onClick={refresh}>
          {t("files.readError")} · {t("tool.retry")}
        </Button>
      )}
      {data && !data.files.length && (
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {t("contextInputs.copyHint")}
        </p>
      )}
      <ImportFeedback step={step} cancel={cancel} proceed={proceed} retry={refresh} />
      {data && (
        <ProjectInputList
          files={data.files}
          library={library}
          disabled={disabled}
          remove={(item) => set({ state: "remove", item })}
          reload={refresh}
        />
      )}
    </section>
  );
}
