import { Bell, Check } from "lucide-react";
import { isLocalSession } from "@solir/stave";
import type { WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useStaveGraph } from "../../primitives/StaveContext";
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../ui/context-menu";

const choices = [
  ["important", "projectNotices.important"],
  ["all", "projectNotices.all"],
  ["off", "projectNotices.off"],
] as const;

export function ProjectNotices({ project }: { readonly project: WorkspaceProject }) {
  const { t } = useI18n();
  const settings = useStaveGraph().projectNotices;
  if (!settings || !project.mainSessionId || !isLocalSession(project)) return null;
  const current = settings.read(project.id);
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Bell className="size-3.5" />
        {t("projectNotices.title")}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {choices.map(([mode, label]) => (
          <ContextMenuItem
            key={mode}
            onSelect={() => settings.save(project.id, mode)}
            aria-label={t(label)}
            role="menuitemradio"
            aria-checked={mode === current}
          >
            <span className="w-3.5">{mode === current && <Check className="size-3.5" />}</span>
            {t(label)}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
