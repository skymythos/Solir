import { ConfirmCloseTabs, TabCloseActions, type CloseGroup } from "./TabCloseActions";
import { useTabMenu } from "../ui/useTabMenu";
import { Archive, Copy, Link2, Pencil, Pin, PinOff, Plus, RotateCw } from "lucide-react";
import { WORKSPACE_NEW_TAB_KIND, type WorkspaceTabDescriptor } from "@solir/stave";
import { useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../ui/context-menu";
import { TabDetachControls } from "./TabDetachControls";
import { browserUrl } from "../../lib/newTabHelpers";

function ArchiveSideChat({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const valid = useSlice((s) =>
    s.sessions.some(
      (row) =>
        row.id === id && row.sideChat && !row.archived && row.parentSessionId === s.activeSessionId
    )
  );
  if (!valid) return null;
  return (
    <ContextMenuItem
      onSelect={() => void dispatch({ kind: "session.setArchived", sessionId: id, archived: true })}
    >
      <Archive className="size-4" />
      {t("sidechat.archive")}
    </ContextMenuItem>
  );
}

function BrowserActions({ tab }: { readonly tab: WorkspaceTabDescriptor }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const browser = useSlice((s) => s.browserTabs.find((b) => b.tabId === tab.targetId));
  if (!browser) return null;
  const url = browserUrl(browser.url);
  return (
    <>
      <ContextMenuItem
        onSelect={() => void dispatch({ kind: "browser.reload", tabId: browser.tabId })}
      >
        <RotateCw className="size-4" />
        {t("browser.reloadAria")}
      </ContextMenuItem>
      {url && (
        <>
          <ContextMenuItem
            onSelect={() => void dispatch({ kind: "browser.openTab", url, mode: browser.mode })}
          >
            <Copy className="size-4" />
            {t("tabs.duplicate")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void dispatch({ kind: "ui.copyText", text: url })}>
            <Link2 className="size-4" />
            {t("tabs.copyUrl")}
          </ContextMenuItem>
        </>
      )}
    </>
  );
}

export function WorkspaceTabMenu({
  tab,
  detached,
  label,
  onRename,
  children,
}: {
  readonly tab: WorkspaceTabDescriptor;
  readonly detached: boolean;
  readonly label: string;
  readonly onRename: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const menu = useTabMenu();
  const [pending, setPending] = useState<CloseGroup>();
  let PinIcon = Pin;
  let pinLabel = t("tabs.pinAria");
  if (tab.pinned) {
    PinIcon = PinOff;
    pinLabel = t("tabs.unpinAria");
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent
        {...menu}
        aria-label={t("tabs.options")}
        className="min-w-52 [&_[data-disabled]]:cursor-default [&_[data-disabled]]:opacity-40"
      >
        <ContextMenuItem
          onSelect={() => void dispatch({ kind: "workspaceTab.new", afterId: tab.id })}
        >
          <Plus className="size-4" />
          {t("tabs.toRight")}
        </ContextMenuItem>
        {!detached && tab.kind !== WORKSPACE_NEW_TAB_KIND && (
          <>
            <ContextMenuItem onSelect={onRename}>
              <Pencil className="size-4" />
              {t("tabs.rename")}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                void dispatch({
                  kind: "workspaceTab.setPinned",
                  tabId: tab.id,
                  pinned: !tab.pinned,
                })
              }
            >
              <PinIcon className="size-4" />
              {pinLabel}
            </ContextMenuItem>
          </>
        )}
        <TabDetachControls tab={tab} label={label} isDetached={detached} inMenu />
        {!detached && tab.kind === "browser" && <BrowserActions tab={tab} />}
        {!detached && tab.kind === "sidechat" && tab.targetId && (
          <ArchiveSideChat id={tab.targetId} />
        )}
        <TabCloseActions tabId={tab.id} detached={detached} confirm={setPending} />
      </ContextMenuContent>
      {pending && <ConfirmCloseTabs group={pending} cancel={() => setPending(undefined)} />}
    </ContextMenu>
  );
}
