import { useActiveEditor, useSlice } from "../../primitives/StaveContext";
import { useCallback, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, Quote } from "lucide-react";
import { useI18n } from "../../i18n";
import type { EditorMenu, SelectionHost } from "../../primitives/editorSelection";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuContent,
} from "../ui/context-menu";
import type { FileViewer } from "./useFileViewer";
import { definitionClick, NavigationContextItems } from "./CodeNavigationMenu";
import { ToolButton } from "../ui/ToolChrome";

function quote(m: FileViewer) {
  const selection = m.tools.current?.selected();
  if (!selection?.text.trim()) return;
  const { line, endLine, text } = selection;
  let path = m.path + ":" + line;
  if (endLine !== line) path += "-" + endLine;
  void m.dispatch({
    kind: "composer.setQuote",
    blockId: "file:" + path,
    sourceLabel: path,
    role: "user",
    text,
  });
  m.tools.current?.collapse();
}

function SelectionActions({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <fieldset
      aria-label={t("viewer.selectedActions")}
      className="flex items-center gap-0.5 rounded-xl border border-border bg-popover p-0.5 font-sans text-xs text-popover-foreground shadow-lg"
    >
      <ToolButton
        onMouseDown={(e) => e.preventDefault()}
        className="w-auto gap-1.5 px-2"
        label={t("review.addChat")}
        onClick={() => quote(m)}
      >
        <Quote />
        {t("review.addChat")}
      </ToolButton>
      <span className="h-3.5 w-px bg-border" />
      <ToolButton
        onMouseDown={(e) => e.preventDefault()}
        label={t("viewer.comment")}
        onClick={m.toggleComment}
      >
        <MessageSquarePlus />
      </ToolButton>
    </fieldset>
  );
}

function Menu({
  m,
  entry,
  edit,
}: {
  m: FileViewer;
  entry: EditorMenu;
  edit: (cut: boolean) => void;
}) {
  const { t } = useI18n();
  const { tools } = m;
  return (
    <ContextMenuContent
      className="max-h-[80vh] overflow-y-auto [&_[role=menuitem]]:text-xs [&_kbd]:ms-auto [&_kbd]:ps-5 [&_kbd]:font-sans [&_kbd]:text-muted-foreground"
      onCloseAutoFocus={(e) => e.preventDefault()}
    >
      <NavigationContextItems nav={m.navigation} />
      <ContextMenuItem disabled={!entry.text.trim()} onSelect={() => quote(m)}>
        {t("review.addChat")}
      </ContextMenuItem>
      <ContextMenuItem disabled={!!m.comment} onSelect={m.toggleComment}>
        {t("viewer.comment")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {m.canEdit && (
        <>
          <ContextMenuItem disabled={!entry.undo} onSelect={() => tools.current?.undo()}>
            {t("viewer.undo")}
            <kbd>⌘Z</kbd>
          </ContextMenuItem>
          <ContextMenuItem disabled={!entry.redo} onSelect={() => tools.current?.redo()}>
            {t("viewer.redo")}
            <kbd>⇧⌘Z</kbd>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={!entry.text} onSelect={() => edit(true)}>
            {t("viewer.cut")}
            <kbd>⌘X</kbd>
          </ContextMenuItem>
        </>
      )}
      <ContextMenuItem disabled={!entry.text} onSelect={() => m.copy(entry.text)}>
        {t("viewer.copySelection")}
        <kbd>⌘C</kbd>
      </ContextMenuItem>
      {m.canEdit && (
        <ContextMenuItem onSelect={() => edit(false)}>
          {t("viewer.paste")}
          <kbd>⌘V</kbd>
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={entry.selectAll}>
        {t("terminal.select")}
        <kbd>⌘A</kbd>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => m.showFind()}>
        {t("tool.findFile")}
        <kbd>⌘F</kbd>
      </ContextMenuItem>
      <ContextMenuItem onSelect={m.showJump}>
        {t("viewer.jump")}
        <kbd>⌃G</kbd>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => m.adjust({ wrap: !(m.options.wrap ?? true) })}>
        {t("viewer.wrapToggle")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

interface Props {
  readonly m: FileViewer;
  readonly children: (mount: SelectionHost) => ReactNode;
}
function useEditorBinding({ path, tools }: FileViewer) {
  const slot = useActiveEditor();
  const tabId = useSlice((s) => s.activeWorkspaceTabId);
  return useCallback(
    (el: HTMLDivElement | null) => {
      if (!slot || !el) return;
      return slot.bind({ tabId, path, tools });
    },
    [slot, tools, path, tabId]
  );
}
export function FileEditorActions({ m, children }: Props) {
  const { t } = useI18n();
  const bind = useEditorBinding(m);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [menu, show] = useState<EditorMenu>();
  const [failed, error] = useState(false);
  function edit(cut: boolean) {
    error(false);
    void menu?.clipboard(cut).catch(() => error(true));
  }
  return (
    <>
      <ContextMenu
        modal={false}
        onOpenChange={(open) => {
          if (!open) show(undefined);
        }}
      >
        <ContextMenuTrigger
          asChild
          onContextMenu={(e) => {
            const tools = m.tools.current;
            if (!tools) return e.preventDefault();
            error(false);
            show(tools.menu(e.clientX, e.clientY));
          }}
        >
          <div
            className="flex min-h-0 min-w-0 flex-1"
            ref={bind}
            onMouseDownCapture={(e) => definitionClick(e, m)}
          >
            {children(setHost)}
          </div>
        </ContextMenuTrigger>
        {menu && <Menu m={m} entry={menu} edit={edit} />}
      </ContextMenu>
      {host &&
        !m.comment &&
        !m.find.open &&
        !menu &&
        createPortal(<SelectionActions m={m} />, host)}
      {failed && (
        <button
          type="button"
          className="absolute bottom-3 left-3 z-10 rounded-lg border border-border bg-popover px-3 py-1.5 text-xs shadow-md"
          onClick={() => error(false)}
        >
          {t("viewer.editFailed")}
        </button>
      )}
    </>
  );
}
