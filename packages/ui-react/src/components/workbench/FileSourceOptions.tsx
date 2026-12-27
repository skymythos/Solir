import {
  FolderSearch,
  GitCommitHorizontal,
  GitCompare,
  Redo2,
  Search,
  Undo2,
  WrapText,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { DropdownMenuSeparator } from "../ui/dropdown-menu";
import type { FileViewer } from "./useFileViewer";
import { ToolItem } from "../ui/ToolChrome";
export function SourceOptions({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  if (m.file.isBinary) return null;
  return (
    <>
      <ToolItem run={() => m.showFind()} icon={<Search />} shortcut="⌘F">
        {t("tool.findFile")}
      </ToolItem>
      <ToolItem
        run={() => m.projectSearch.show(m.tools.current?.selected().text)}
        icon={<FolderSearch />}
      >
        {t("contentSearch.title")}
      </ToolItem>
      {m.canEdit && (
        <ToolItem run={() => m.showFind(true)} shortcut="⌥⌘F">
          {t("tool.replace")}
        </ToolItem>
      )}
      <ToolItem run={m.showJump} shortcut="⌃G">
        {t("viewer.jump")}
      </ToolItem>
      <DropdownMenuSeparator />
      <ToolItem
        checked={m.options.wrap ?? true}
        icon={<WrapText />}
        run={() => m.adjust({ wrap: !(m.options.wrap ?? true) })}
      >
        {t("tool.wrap")}
      </ToolItem>
      {m.git && (
        <ToolItem
          checked={m.blame}
          disabled={!m.complete}
          icon={<GitCommitHorizontal />}
          run={m.toggleBlame}
        >
          {t("viewer.blame")}
        </ToolItem>
      )}
      {m.comparison.available && (
        <ToolItem run={m.comparison.toggle} checked={m.comparison.visible} icon={<GitCompare />}>
          {t("viewer.compare")}
        </ToolItem>
      )}
      {m.selected && (
        <ToolItem run={m.showDiff} icon={<GitCompare />}>
          {t("viewer.revealChanges")}
        </ToolItem>
      )}
      <DropdownMenuSeparator />
      {m.canEdit && (
        <>
          <ToolItem icon={<Undo2 />} run={() => m.tools.current?.undo()} shortcut="⌘Z">
            {t("viewer.undo")}
          </ToolItem>
          <ToolItem icon={<Redo2 />} run={() => m.tools.current?.redo()} shortcut="⇧⌘Z">
            {t("viewer.redo")}
          </ToolItem>
          {m.dirty && (
            <ToolItem
              testId="solir-file-revert-btn"
              disabled={m.file.saving}
              run={() => m.setDiscard("revert")}
            >
              {t("viewer.discard")}
            </ToolItem>
          )}
          <DropdownMenuSeparator />
        </>
      )}
      <ToolItem run={() => m.copy(m.text)} disabled={!m.text}>
        {t("files.copyAria")}
      </ToolItem>
    </>
  );
}
