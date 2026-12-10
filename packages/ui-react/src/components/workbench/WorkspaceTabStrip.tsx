import type { ComponentType } from "react";
import {
  FileCode2,
  FileDiff,
  GitBranch,
  Globe,
  Home,
  MessageSquare,
  Pin,
  RotateCcw,
  Terminal,
  X,
} from "lucide-react";
import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { WORKSPACE_CHAT_HOME_TAB_ID } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

const TAB_KIND_ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  diff: FileDiff,
  files: FileCode2,
  terminal: Terminal,
  browser: Globe,
  threads: GitBranch,
  sidechat: MessageSquare,
};

const QUICK_OPEN_KINDS: ReadonlyArray<{
  readonly kind: string;
  readonly labelKey: MessageKey;
  readonly desktopOnly?: boolean;
}> = [
  { kind: "diff", labelKey: "tabs.diff" },
  { kind: "files", labelKey: "tabs.files" },
  { kind: "terminal", labelKey: "tabs.terminal", desktopOnly: true },
  { kind: "browser", labelKey: "tabs.browser", desktopOnly: true },
  { kind: "threads", labelKey: "tabs.threads" },
  { kind: "sidechat", labelKey: "tabs.sideChat" },
];

function tabPillClass(isActive: boolean): string {
  if (isActive) {
    return "border-border-strong bg-card text-foreground shadow-xs";
  }
  return "border-transparent bg-secondary/50 text-muted-foreground hover:bg-secondary hover:text-foreground";
}

function tabTitleClass(isPreview: boolean): string {
  if (isPreview) return "italic";
  return "not-italic";
}

function resolveTabTooltip(title: string, isPreview: boolean, previewHint: string): string {
  if (isPreview) return previewHint;
  return title;
}

function WorkspaceTabPill({ tab, isActive }: { tab: WorkspaceTabDescriptor; isActive: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const Icon = TAB_KIND_ICONS[tab.kind] ?? FileCode2;
  const isPreview = Boolean(tab.isPreview);

  return (
    <div
      role="tab"
      tabIndex={0}
      aria-selected={isActive}
      data-testid={`solir-workspace-tab-${tab.id}`}
      data-preview={String(isPreview)}
      onDoubleClick={() => {
        if (isPreview) {
          void dispatch({ kind: "workspaceTab.promote", tabId: tab.id });
        }
      }}
      className={cn(
        "group inline-flex h-7 max-w-[190px] shrink-0 items-center gap-1 rounded-lg border px-2 text-xs transition-colors",
        tabPillClass(isActive)
      )}
    >
      <button
        type="button"
        title={resolveTabTooltip(tab.title, isPreview, t("tabs.previewHint"))}
        onClick={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        <Icon className="size-3 shrink-0" />
        <span className={cn("truncate", tabTitleClass(isPreview))}>{tab.title}</span>
      </button>
      {isPreview && (
        <button
          type="button"
          aria-label={t("tabs.pinAria")}
          title={t("tabs.pinAria")}
          onClick={() => void dispatch({ kind: "workspaceTab.promote", tabId: tab.id })}
          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
        >
          <Pin className="size-2.5" />
        </button>
      )}
      <button
        type="button"
        aria-label={t("tabs.closeAria")}
        title={t("tabs.closeAria")}
        onClick={() => void dispatch({ kind: "workspaceTab.close", tabId: tab.id })}
        className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
      >
        <X className="size-2.5" />
      </button>
    </div>
  );
}

export function WorkspaceTabStrip({ showHomeChatTab }: { showHomeChatTab: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const closedCount = useSlice((s) => s.closedTabUndoStack.length);
  const supportsDesktop = useSlice((s) => s.capabilities.supportsLocalPty);
  const activeProjectId = useSlice((s) => s.activeProjectId);

  const openQuickTab = (kind: string, title: string) => {
    void dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: `tab-${kind}`,
        kind,
        title,
        projectId: activeProjectId ?? undefined,
        order: workspaceTabs.length,
        isPreview: false,
        openerTabId: activeWorkspaceTabId || undefined,
      },
      activate: true,
    });
  };

  const quickEntries = QUICK_OPEN_KINDS.filter((entry) => !entry.desktopOnly || supportsDesktop);
  const homeActive =
    showHomeChatTab &&
    (!activeWorkspaceTabId || activeWorkspaceTabId === WORKSPACE_CHAT_HOME_TAB_ID);

  return (
    <div
      role="tablist"
      data-testid="solir-workspace-tab-strip"
      className="solir-thin-scroll flex items-center gap-1 overflow-x-auto border-b border-border/80 bg-secondary/35 px-2.5 py-1.5"
    >
      {showHomeChatTab && (
        <button
          type="button"
          role="tab"
          aria-selected={homeActive}
          data-testid="solir-workspace-tab-workspace-chat"
          onClick={() =>
            void dispatch({ kind: "workspaceTab.select", tabId: WORKSPACE_CHAT_HOME_TAB_ID })
          }
          className={cn(
            "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
            tabPillClass(homeActive)
          )}
        >
          <Home className="size-3 shrink-0" />
          <span>{t("tabs.homeChat")}</span>
        </button>
      )}

      {workspaceTabs.map((tab) => (
        <WorkspaceTabPill key={tab.id} tab={tab} isActive={activeWorkspaceTabId === tab.id} />
      ))}

      <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
        {closedCount > 0 && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("tabs.reopenClosedAria")}
            title={t("tabs.reopenClosedAria")}
            onClick={() => void dispatch({ kind: "workspaceTab.undoClose" })}
          >
            <RotateCcw className="size-3" />
          </Button>
        )}
        {quickEntries.map((entry) => {
          const Icon = TAB_KIND_ICONS[entry.kind] ?? FileCode2;
          const label = t(entry.labelKey);
          return (
            <Button
              key={entry.kind}
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              title={label}
              onClick={() => openQuickTab(entry.kind, label)}
            >
              <Icon className="size-3" />
            </Button>
          );
        })}
      </div>
    </div>
  );
}
