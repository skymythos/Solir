import { useId, useRef, useState } from "react";
import { PopoverAnchor } from "@radix-ui/react-popover";
import { FolderPlus, GitBranch, MessageSquarePlus, Plus } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { Popover, PopoverContent } from "../ui/popover";
import { Dialog } from "../ui/dialog";
import { WorkspaceDialog } from "./WorkspaceDialog";

export interface WorkspaceActions {
  readonly roots: readonly SessionSummary[];
  readonly current?: SessionSummary;
  readonly start: (target: { branch: string } | { id: string }) => Promise<void>;
  readonly select: (root: SessionSummary) => void;
}

const item =
  "flex w-full cursor-pointer items-center gap-3 rounded-xl p-2.5 text-left text-[13px] hover:bg-foreground/[0.07] disabled:pointer-events-none disabled:opacity-50";
const hint = "mt-0.5 block text-xs text-muted-foreground";

type Panel = "options" | "create" | "existing" | null;

interface MenuProps {
  readonly project: WorkspaceProject;
  readonly actions: WorkspaceActions;
}

export function WorkspaceMenu(props: MenuProps) {
  const view = useSlice((state) => state.sessionViewKey);
  const { project, actions } = props;
  const key = JSON.stringify([view, project.dir, project.mainSessionId, actions.current?.id]);
  return <ProjectActions key={key} {...props} />;
}

function ProjectActions({ project, actions }: MenuProps) {
  const { t } = useI18n();
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const expanded = panel === "options" || panel === "existing";
  const close = () => {
    setPanel(null);
    trigger.current?.focus({ preventScroll: true });
  };
  async function create(target: { branch: string } | { id: string }) {
    if (busy) return;
    setBusy(true);
    try {
      await actions.start(target);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Popover open={expanded} onOpenChange={() => setPanel(null)}>
        <PopoverAnchor asChild>
          <button
            ref={trigger}
            type="button"
            data-testid={`project-new-thread-${project.id}`}
            data-workspace-menu={project.id}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
            aria-label={t("workspaceMenu.title")}
            title={t("workspaceMenu.title")}
            aria-expanded={expanded}
            aria-controls={(expanded && id) || undefined}
            onClick={() => {
              if (expanded) return close();
              setPanel("options");
            }}
          >
            <Plus className="size-4" />
          </button>
        </PopoverAnchor>
        <PopoverContent
          asChild
          role={undefined}
          side="right"
          align="start"
          className="w-[252px] min-w-0 max-w-[90vw] p-1.5"
          onEscapeKeyDown={close}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && trigger.current?.contains(event.target))
              event.preventDefault();
          }}
        >
          <fieldset id={id} disabled={busy}>
            <legend className="sr-only">{t("workspaceMenu.title")}</legend>
            {panel === "options" && (
              <WorkspaceChoices
                project={project}
                actions={actions}
                chat={(root) => void create({ id: root })}
                choose={setPanel}
              />
            )}
            {panel === "existing" && (
              <ExistingWorkspaces actions={actions} project={project} close={close} />
            )}
          </fieldset>
        </PopoverContent>
      </Popover>
      <Dialog
        open={panel === "create"}
        onOpenChange={() => {
          if (!busy) close();
        }}
      >
        <WorkspaceDialog
          project={project}
          busy={busy}
          create={(branch) => void create({ branch })}
          cancel={close}
        />
      </Dialog>
    </>
  );
}

function WorkspaceChoices({
  project,
  actions,
  chat,
  choose,
}: MenuProps & {
  readonly chat: (id: string) => void;
  readonly choose: (panel: Panel) => void;
}) {
  const { t } = useI18n();
  const { current } = actions;
  return (
    <>
      <button
        type="button"
        className={item}
        data-testid="ws-chat"
        disabled={!current}
        onClick={() => current && chat(current.id)}
      >
        <MessageSquarePlus className="size-4 shrink-0" />
        <span>
          {t("workspaceMenu.chat")}
          <span className={hint}>{t("workspaceMenu.same")}</span>
        </span>
      </button>
      <button
        type="button"
        className={item}
        data-testid="ws-add"
        disabled={!project.isGitRepo}
        onClick={() => choose("create")}
      >
        <GitBranch className="size-4 shrink-0" />
        <span>
          {t("workspaceMenu.add")}
          <span className={hint}>{t("workspaceMenu.about")}</span>
        </span>
      </button>
      <button
        type="button"
        className={item}
        data-testid="ws-open"
        onClick={() => choose("existing")}
      >
        <FolderPlus className="size-4 shrink-0" />
        {t("workspaceMenu.open")}
      </button>
    </>
  );
}

function focusCurrent(button: HTMLButtonElement | null) {
  button?.focus();
}

function ExistingWorkspaces({
  actions,
  project,
  close,
}: MenuProps & { readonly close: () => void }) {
  const { t } = useI18n();
  const selected = actions.current ?? actions.roots[0];
  return (
    <div className="max-h-64 overflow-y-auto">
      {actions.roots.map((root) => {
        const original = root.id === project.mainSessionId;
        return (
          <button
            type="button"
            className={item}
            key={root.id}
            ref={(root === selected && focusCurrent) || undefined}
            aria-pressed={actions.current?.id === root.id}
            onClick={() => {
              close();
              actions.select(root);
            }}
          >
            <GitBranch className="size-4 shrink-0" />
            <span className="truncate">
              {(original && project.branch) || root.branch || project.name}
            </span>
            <span className="ml-auto shrink-0 text-[10.5px] text-muted-foreground">
              {(original && t("workspaceMenu.original")) || t("workspaceMenu.isolated")}
            </span>
          </button>
        );
      })}
    </div>
  );
}
