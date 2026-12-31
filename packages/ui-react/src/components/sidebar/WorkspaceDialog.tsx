import { useState } from "react";
import { FolderOpen, GitBranch } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";

export function WorkspaceDialog({
  project,
  busy,
  create,
  cancel,
}: {
  readonly project: WorkspaceProject;
  readonly busy: boolean;
  readonly create: (name: string) => void;
  readonly cancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const branch = name.trim();
  return (
    <DialogContent className="sm:max-w-[430px]" showClose={!busy}>
      <DialogTitle className="flex items-center gap-2">
        <GitBranch className="size-5" />
        {t("workspaceMenu.add")}
      </DialogTitle>
      <DialogDescription>{t("workspaceMenu.about")}</DialogDescription>
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (branch && !busy) create(branch);
        }}
      >
        <label className="block text-[13px]">
          {t("workspaceMenu.branch")}
          <Input
            data-testid="ws-name"
            value={name}
            disabled={busy}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            className="mt-2 h-10 rounded-xl bg-background px-3 font-mono text-sm"
          />
        </label>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {t("workspaceMenu.base")}
          <FolderOpen className="size-3.5 shrink-0" />
          <span className="max-w-[42%] truncate" title={project.dir}>
            {project.name}
          </span>
          <GitBranch className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{project.branch}</span>
          <span className="basis-full">{t("workspaceMenu.head")}</span>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
            {t("newProject.cancel")}
          </Button>
          <Button
            type="submit"
            data-testid="ws-create"
            className="h-9 rounded-xl bg-foreground text-background"
            disabled={busy || !branch}
          >
            {(busy && t("workspaceMenu.creating")) || t("workspaceMenu.create")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
