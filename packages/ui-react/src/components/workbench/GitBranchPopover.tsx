import { useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, GitBranch, Plus, Trash2 } from "lucide-react";
import type { GitBranchSummary, GitStatusSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

export interface GitBranchPopoverProps {
  readonly projectId: string;
  readonly sessionId?: string;
  readonly status: GitStatusSummary | null;
  readonly branches: readonly GitBranchSummary[];
  readonly busy: boolean;
}

function AheadBehindPill({ ahead, behind }: { readonly ahead: number; readonly behind: number }) {
  if (ahead <= 0 && behind <= 0) return null;
  return (
    <span
      data-testid="solir-git-ahead-behind"
      className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground"
    >
      {ahead > 0 && (
        <span className="inline-flex items-center">
          <ArrowUp className="size-2.5" />
          {ahead}
        </span>
      )}
      {behind > 0 && (
        <span className="inline-flex items-center">
          <ArrowDown className="size-2.5" />
          {behind}
        </span>
      )}
    </span>
  );
}

function BranchTriggerLabel({ status }: { readonly status: GitStatusSummary | null }) {
  const { t } = useI18n();
  const currentBranch = status?.branch || t("git.detachedHead");
  return (
    <>
      <GitBranch className="size-3 shrink-0 text-primary" />
      <span className="truncate">{currentBranch}</span>
      <AheadBehindPill ahead={status?.ahead ?? 0} behind={status?.behind ?? 0} />
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
    </>
  );
}

function BranchListRow({
  branch,
  busy,
  onCheckout,
  onDelete,
}: {
  readonly branch: GitBranchSummary;
  readonly busy: boolean;
  readonly onCheckout: (name: string) => void;
  readonly onDelete: (name: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-testid={`solir-git-branch-row-${branch.name}`}
      className="flex items-center justify-between gap-1.5 rounded-lg px-2 py-1 text-xs hover:bg-secondary/70"
    >
      <button
        type="button"
        disabled={busy || branch.current}
        onClick={() => onCheckout(branch.name)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left disabled:cursor-default"
      >
        {branch.current && <Check className="size-3 shrink-0 text-[var(--ok)]" />}
        {!branch.current && <GitBranch className="size-3 shrink-0 text-muted-foreground" />}
        <span className="truncate font-mono text-[11px] text-foreground">{branch.name}</span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {!branch.merged && branch.unmergedCommits > 0 && (
          <Badge variant="warn" className="px-1.5 py-0 text-[9.5px]">
            {t("git.unmergedCount", { count: branch.unmergedCommits })}
          </Badge>
        )}
        {!branch.current && (
          <button
            type="button"
            disabled={busy}
            data-testid={`solir-git-branch-delete-${branch.name}`}
            aria-label={t("git.deleteBranchAria", { name: branch.name })}
            title={t("git.deleteBranchAria", { name: branch.name })}
            onClick={() => onDelete(branch.name)}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-40"
          >
            <Trash2 className="size-3" />
          </button>
        )}
      </div>
    </div>
  );
}

function CreateBranchInputRow({
  busy,
  onCreate,
}: {
  readonly busy: boolean;
  readonly onCreate: (branchName: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onCreate(trimmed);
    setName("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex items-center gap-1 border-t border-border pt-2">
      <input
        type="text"
        value={name}
        data-testid="solir-git-new-branch-input"
        placeholder={t("git.newBranchPlaceholder")}
        aria-label={t("git.newBranchPlaceholder")}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={handleKeyDown}
        className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-2 font-mono text-[11px] text-foreground outline-none focus:border-ring"
      />
      <Button
        type="button"
        size="sm"
        disabled={busy || !name.trim()}
        data-testid="solir-git-create-branch-btn"
        onClick={submit}
        className="h-6 gap-1 px-2 text-[11px]"
      >
        <Plus className="size-3" />
        <span>{t("git.createBranch")}</span>
      </Button>
    </div>
  );
}

export function GitBranchPopover({
  projectId,
  sessionId,
  status,
  branches,
  busy,
}: GitBranchPopoverProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      void dispatch({ kind: "git.branches", projectId, sessionId, action: "list" });
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="solir-git-branch-trigger"
          className="inline-flex h-6 max-w-[180px] cursor-pointer items-center gap-1 rounded-md border border-border bg-background/80 px-2 font-mono text-[11px] font-medium text-foreground hover:bg-secondary"
        >
          <BranchTriggerLabel status={status} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-2 p-2.5">
        <div className="text-[11px] font-semibold text-foreground">{t("git.branchesTitle")}</div>
        <div className="solir-thin-scroll max-h-44 space-y-0.5 overflow-y-auto">
          {branches.length === 0 && (
            <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
              {t("git.noBranches")}
            </div>
          )}
          {branches.map((branch) => (
            <BranchListRow
              key={branch.name}
              branch={branch}
              busy={busy}
              onCheckout={(branchName) => {
                void dispatch({
                  kind: "git.branches",
                  projectId,
                  sessionId,
                  action: "checkout",
                  branchName,
                });
                setOpen(false);
              }}
              onDelete={(branchName) =>
                void dispatch({
                  kind: "git.branches",
                  projectId,
                  sessionId,
                  action: "delete",
                  branchName,
                  force: false,
                })
              }
            />
          ))}
        </div>
        <CreateBranchInputRow
          busy={busy}
          onCreate={(branchName) => {
            void dispatch({
              kind: "git.branches",
              projectId,
              sessionId,
              action: "create",
              branchName,
            });
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
