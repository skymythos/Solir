import { useState, type FormEvent } from "react";
import { GitBranch, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { WorkspaceProject, WorktreeSummary } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Input, Separator } from "./ui/primitives";

const EMPTY_WORKTREES: readonly WorktreeSummary[] = Object.freeze([]);

function rowClass(isSelected: boolean): string {
  if (isSelected) {
    return "bg-accent text-foreground";
  }
  return "hover:bg-secondary/70 text-foreground";
}

function WorktreeListItems({
  projectId,
  worktrees,
  activePath,
}: {
  projectId: string;
  worktrees: readonly WorktreeSummary[];
  activePath: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (worktrees.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
        {t("worktree.empty")}
      </p>
    );
  }

  return (
    <div className="max-h-44 space-y-1 overflow-y-auto">
      {worktrees.map((wt) => (
        <div
          key={wt.id}
          className={cn(
            "flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-colors",
            rowClass(wt.path === activePath)
          )}
        >
          <button
            type="button"
            aria-label={t("worktree.selectAria")}
            onClick={() => void dispatch({ kind: "worktree.select", projectId, path: wt.path })}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
          >
            <GitBranch className="size-3 shrink-0 text-primary" />
            <span className="truncate font-mono text-[11px]">{wt.branch || wt.id}</span>
            {wt.isMain && <Badge variant="outline">{t("worktree.mainBadge")}</Badge>}
            {wt.dirty && <Badge variant="warn">{t("worktree.dirtyBadge")}</Badge>}
          </button>
          {!wt.isMain && (
            <button
              type="button"
              aria-label={t("worktree.deleteAria")}
              onClick={() =>
                void dispatch({
                  kind: "worktree.delete",
                  projectId,
                  worktreeId: wt.id,
                  path: wt.path,
                })
              }
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
            >
              <Trash2 className="size-3" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function SidebarWorktreePopover({ proj }: { proj: WorkspaceProject }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const worktrees = useSlice((s) => s.worktreesByProjectId[proj.id] ?? EMPTY_WORKTREES);
  const activePath = useSlice((s) => s.activeWorktreePathByProjectId[proj.id] ?? proj.dir);
  const worktreeBusy = useSlice((s) => s.worktreeBusy);
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");

  const handleOpenChange = (open: boolean) => {
    if (open) {
      void dispatch({ kind: "worktree.list", projectId: proj.id });
    }
  };

  const handleCreate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName || worktreeBusy) return;
    void dispatch({
      kind: "worktree.create",
      projectId: proj.id,
      name: cleanName,
      branch: branch.trim() || undefined,
    });
    setName("");
    setBranch("");
  };

  return (
    <Popover onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("worktree.triggerAria")}
          data-testid={`solir-worktree-chip-${proj.id}`}
          className="inline-flex h-5 max-w-[92px] shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background/70 px-1.5 font-mono text-[10px] text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
        >
          <GitBranch className="size-2.5 shrink-0" />
          <span className="truncate">{proj.branch}</span>
          {worktrees.length > 1 && <span>·{worktrees.length}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-2.5 p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-foreground">{t("worktree.title")}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("worktree.refreshAria")}
            onClick={() => void dispatch({ kind: "worktree.list", projectId: proj.id })}
          >
            <RefreshCw className="size-3" />
          </Button>
        </div>
        <WorktreeListItems projectId={proj.id} worktrees={worktrees} activePath={activePath} />
        <Separator />
        <form onSubmit={handleCreate} className="space-y-1.5">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("worktree.namePlaceholder")}
            className="h-7 text-xs"
          />
          <Input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder={t("worktree.branchPlaceholder")}
            className="h-7 text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={!name.trim() || worktreeBusy}
            className="h-7 w-full gap-1 text-xs"
          >
            <Plus className="size-3" />
            <span>{t("worktree.createButton")}</span>
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
