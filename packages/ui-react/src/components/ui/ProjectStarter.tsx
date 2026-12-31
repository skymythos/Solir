import { FilePlus2, FolderPlus, X } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { planProjectImport, type StaveState } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { Button } from "./button";

export type Issue = "empty" | "duplicate" | "limit" | "folders" | "error";
interface Delivery {
  stage?: (draft: number, files: File[]) => Promise<void>;
  take?: (projectId: string) => File[] | undefined;
}

const InitialFiles = createContext<Delivery>({});

export function useProjectFiles() {
  return useContext(InitialFiles);
}

function destination(state: StaveState) {
  const created = state.projectCreatedFrom;
  if (!created || !state.connected || state.newProjectDialogOpen || state.activeTab !== "chat")
    return;
  if (
    created.draft + 1 !== state.projectDraftRevision ||
    created.projectId !== state.activeProjectId
  )
    return;
  const project = state.projects.find((p) => p.id === created.projectId && !p.archived);
  if (!project?.mainSessionId || project.mainSessionId !== state.activeSessionId) return;
  return JSON.stringify([
    created.draft,
    created.projectId,
    state.sessionViewKey,
    state.activeWorkspaceTabId,
  ]);
}

function visibleDestination(state: StaveState) {
  if (state.summaryOpen && state.projectThreads.pane === "files") return destination(state);
}

export function ProjectStarter({ children }: { children: ReactNode }) {
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const visible = useSlice(visibleDestination);
  const [pending, set] = useState<{ key: string; claim: () => File[] | undefined }>();
  if (pending && visible !== pending.key) set(undefined);

  async function stage(draft: number, files: File[]) {
    const state = graph.getState();
    const key = destination(state);
    if (!key || !files.length || state.projectCreatedFrom?.draft !== draft) return;
    await dispatch({
      kind: "project.threads",
      pane: "files",
      viewKey: state.sessionViewKey,
      id: "",
    });
    if (visibleDestination(graph.getState()) !== key) return;
    let claimed = false;
    set({
      key,
      claim: () => {
        if (claimed) return;
        claimed = true;
        set(undefined);
        return files;
      },
    });
  }

  function take(projectId: string) {
    const state = graph.getState();
    if (
      !pending ||
      projectId !== state.activeProjectId ||
      pending.key !== visibleDestination(state)
    )
      return;
    return pending.claim();
  }

  return <InitialFiles.Provider value={{ stage, take }}>{children}</InitialFiles.Provider>;
}

export function Picker({
  folder,
  disabled,
  select,
}: {
  folder?: boolean;
  disabled: boolean;
  select: (files: File[]) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  const label = (folder && t("contextInputs.addFolder")) || t("contextInputs.addFiles");
  const Icon = (folder && FolderPlus) || FilePlus2;
  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        title={label}
        aria-label={label}
        disabled={disabled}
        onClick={() => ref.current?.click()}
      >
        <Icon className="size-4" />
      </Button>
      <input
        type="file"
        ref={ref}
        hidden
        multiple
        disabled={disabled}
        data-testid={(folder && "input-folder") || "input-files"}
        {...(folder && { webkitdirectory: "" })}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files || []);
          event.currentTarget.value = "";
          if (files.length) select(files);
        }}
      />
    </>
  );
}

export function IssueLabel({ issue }: { issue: Issue }) {
  const { t } = useI18n();
  const labels: Record<Issue, string> = {
    empty: t("contextInputs.empty"),
    duplicate: t("contextInputs.duplicate"),
    limit: t("contextInputs.limit"),
    folders: t("contextInputs.folders"),
    error: t("contextInputs.error"),
  };
  return labels[issue];
}

export function InitialContext({
  files,
  setFiles,
  disabled,
}: {
  files: File[];
  setFiles: (next: File[]) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const [issue, report] = useState<Issue>();
  function select(items: File[]) {
    const plan = planProjectImport([...files, ...items], []);
    if ("issue" in plan) return report(plan.issue);
    setFiles(plan.files.map(({ file }) => file));
    report(undefined);
  }
  function remove(target: File) {
    setFiles(files.filter((file) => file !== target));
    report(undefined);
  }
  return (
    <section className="grid gap-1.5">
      <div className="flex items-center gap-1">
        <h3 className="mr-auto text-xs font-medium">{t("newProject.context")}</h3>
        <Picker select={select} disabled={disabled} />
        <Picker select={select} disabled={disabled} folder />
      </div>
      {issue && (
        <div role="alert" className="text-xs text-muted-foreground">
          <IssueLabel issue={issue} />
        </div>
      )}
      {files.length > 0 && (
        <ul className="max-h-28 overflow-y-auto rounded-lg border border-border p-1">
          {files.map((file) => (
            <li
              key={file.webkitRelativePath || file.name}
              className="flex items-center gap-2 px-2 text-xs"
            >
              <span className="mr-auto truncate">{file.webkitRelativePath || file.name}</span>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label={t("common.removeItem", { name: file.webkitRelativePath || file.name })}
                onClick={() => remove(file)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
