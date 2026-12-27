import { useState } from "react";
import { ChevronDown, Loader2, RefreshCw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ToolButton } from "../ui/ToolChrome";
import { GitBranchPopover } from "./GitBranchPopover";
import { type Review } from "./useReview";

function BranchOptions({ m }: { m: Review }) {
  const { t } = useI18n();
  const branches = useSlice((s) => s.gitBranches);
  const [branch, change] = useState("");
  const [show, setShow] = useState(false);
  const [create, setCreate] = useState(false);
  function toggle() {
    if (!show && m.projectId)
      void m.dispatch({ kind: "git.branches", projectId: m.projectId, action: "list" });
    setShow(!show);
  }
  function run(action: "create" | "checkout", branchName: string) {
    if (!m.projectId || m.busy || !branchName.trim()) return;
    void m.dispatch({ kind: "git.branches", projectId: m.projectId, action, branchName });
  }
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <button
        type="button"
        className="flex w-full cursor-pointer items-center justify-between text-xs font-medium"
        onClick={toggle}
        aria-expanded={show}
      >
        {t("review.switchBranch")}
        <ChevronDown className="size-3.5" />
      </button>
      {show && !!m.status?.files.length && (
        <p className="text-xs text-muted-foreground">{t("review.commitFirst")}</p>
      )}
      {show && !m.status?.files.length && (
        <>
          <button
            className="cursor-pointer py-1 text-xs"
            type="button"
            onClick={() => setCreate(!create)}
          >
            {t("review.newBranch")}
          </button>
          {create && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                run("create", branch);
              }}
              className="flex gap-1"
            >
              <input
                data-testid="solir-git-new-branch-input"
                aria-label={t("review.branchName")}
                placeholder={t("review.branchName")}
                value={branch}
                onChange={(e) => change(e.target.value)}
                className="min-w-0 flex-1 rounded-md bg-secondary px-2 text-xs"
              />
              <Button size="sm" type="submit" disabled={m.busy || !branch.trim()}>
                {t("files.createAction")}
              </Button>
            </form>
          )}
          {branches.map((item) => (
            <button
              key={item.name}
              className="block w-full cursor-pointer truncate rounded-md p-1 text-start text-xs hover:bg-accent disabled:text-muted-foreground"
              type="button"
              disabled={item.current || m.busy}
              onClick={() => run("checkout", item.name)}
            >
              {item.name}
            </button>
          ))}
        </>
      )}
    </div>
  );
}

export function GitControlBar({ m }: { m: Review }) {
  const { t } = useI18n();
  if (!m.status?.isGitRepo) return null;
  return (
    <div data-testid="solir-git-control-bar" className="flex min-w-0 items-center gap-0.5">
      <GitBranchPopover status={m.status} m={m} compact={!!m.path}>
        {m.writable && <BranchOptions m={m} />}
      </GitBranchPopover>
      <ToolButton
        label={t("git.refreshStatusAria")}
        className="@max-[720px]:hidden"
        onClick={m.refresh}
        disabled={m.busy}
        data-testid="solir-git-refresh-btn"
      >
        {m.busy && <Loader2 className="animate-spin" />}
        {!m.busy && <RefreshCw />}
      </ToolButton>
    </div>
  );
}
