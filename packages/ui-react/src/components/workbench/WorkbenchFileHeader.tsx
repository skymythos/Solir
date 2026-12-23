import {
  Code2,
  Eye,
  FolderSearch,
  GitCompare,
  GitCommitHorizontal,
  Loader2,
  LockKeyhole,
  MessageSquarePlus,
  PanelsLeftRight,
  Redo2,
  Save,
  Search,
  Undo2,
  WrapText,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { FilePathLabel } from "../FilePathLabel";
import { DropdownMenuSeparator } from "../ui/dropdown-menu";
import { CodeNavigationMenu, CodeHistory } from "./CodeNavigationMenu";
import { FileViewerMenu } from "./FileViewerMenu";
import { ToolBar, ToolButton, ToolItem, ToolMenu, TreeButton } from "./ToolChrome";
import type { FileViewer } from "./useFileViewer";
import { WorkbenchUtilityStrip } from "./WorkbenchUtilityStrip";

function ViewModes({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  if (!m.kind || m.file.isBinary) return null;
  const modes = [
    { mode: "source", icon: Code2, title: t("files.modeSource") },
    { mode: "preview", icon: Eye, title: t("files.modePreview") },
    { mode: "split", icon: PanelsLeftRight, title: t("viewer.sideBySide") },
  ] as const;
  return (
    <fieldset className="flex shrink-0 items-center gap-0.5" aria-label={t("files.viewModeAria")}>
      {modes.map(({ mode, icon: Icon, title }) => (
        <ToolButton
          key={mode}
          data-testid={"solir-file-mode-" + mode}
          active={m.mode === mode}
          label={title}
          onClick={() => {
            if (mode === "preview") {
              m.find.close();
              m.setJump(false);
            }
            m.adjust({ mode });
          }}
        >
          <Icon />
        </ToolButton>
      ))}
    </fieldset>
  );
}

function SourceOptions({ m }: { m: FileViewer }) {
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

function FileMenu({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <ToolMenu label={t("viewer.options")}>
      {!m.extension.view && <SourceOptions m={m} />}
      {m.actions.canExport && (
        <ToolItem
          run={m.actions.saveCopy}
          disabled={m.actions.copying || !m.complete || m.file.loading}
        >
          {t("tree.saveAs")}
        </ToolItem>
      )}
      <ToolItem run={m.actions.add}>{t("review.addChat")}</ToolItem>
      <ToolItem run={() => m.copy(m.path)}>{t("viewer.relative")}</ToolItem>
      <ToolItem run={() => m.copy(m.hostPath)} disabled={m.hostPath === m.path}>
        {t("viewer.absolute")}
      </ToolItem>
      <DropdownMenuSeparator />
      {!m.extension.view && (
        <ToolItem run={m.toggleComment} checked={!!m.comment}>
          {t("viewer.comment")}
        </ToolItem>
      )}
      <ToolItem
        run={() => {
          if (m.dirty) return m.setDiscard("reload");
          m.load(m.path);
        }}
        disabled={m.file.saving}
      >
        {t("tool.reload")}
      </ToolItem>
    </ToolMenu>
  );
}

function FileActions({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <>
      <ViewModes m={m} />
      <CodeNavigationMenu m={m} />
      {m.comparison.available && (
        <ToolButton
          label={t("viewer.compare")}
          active={m.comparison.visible}
          onClick={m.comparison.toggle}
          className="@max-[460px]:hidden"
        >
          <GitCompare />
        </ToolButton>
      )}
      {m.dirty && (
        <ToolButton
          label={t("files.save")}
          data-testid="solir-file-save-btn"
          disabled={m.file.saving}
          onClick={m.save}
        >
          {m.file.saving && <Loader2 className="animate-spin" />}
          {!m.file.saving && <Save />}
        </ToolButton>
      )}
      {!m.file.isBinary && (
        <ToolButton
          label={t("tool.findFile")}
          onClick={() => m.showFind()}
          active={m.find.open}
          className="@max-[420px]:hidden"
        >
          <Search />
        </ToolButton>
      )}
      <ToolButton
        label={t("viewer.comment")}
        active={!!m.comment}
        onClick={m.toggleComment}
        className="@max-[500px]:hidden"
      >
        <MessageSquarePlus />
      </ToolButton>
    </>
  );
}

export function WorkbenchFileHeader({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <ToolBar>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1">
        <CodeHistory nav={m.navigation} />
        {m.path && <FilePathLabel path={m.path} />}
        {!m.path && (
          <span className="truncate text-muted-foreground">{t("files.explorerTitle")}</span>
        )}
        {m.dirty && (
          <span
            data-testid="solir-file-dirty-badge"
            title={t("files.unsavedBadge")}
            className="size-1.5 shrink-0 rounded-full bg-foreground"
          />
        )}
        {m.path && !m.writable && !m.file.isBinary && (
          <span title={t("viewer.readOnlyReason")} className="text-muted-foreground">
            <LockKeyhole aria-label={t("viewer.readOnly")} className="size-3" />
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {m.path && !m.extension.view && <FileActions m={m} />}
        {m.path && (
          <>
            <FileViewerMenu m={m} />
            <FileMenu m={m} />
          </>
        )}
        <WorkbenchUtilityStrip tabKind="files" />
        <TreeButton
          label={t("files.explorerTitle")}
          open={m.tree}
          run={() => m.adjust({ tree: !m.tree })}
          badge={!!m.options.treeFilter}
        />
      </div>
    </ToolBar>
  );
}
