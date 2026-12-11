import type { ComponentType, ReactNode } from "react";
import {
  FileCode2,
  FileDiff,
  GitBranch,
  Globe,
  MessageSquare,
  Pin,
  Plus,
  Radio,
  RotateCcw,
  ShieldAlert,
  Terminal,
  X,
} from "lucide-react";
import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n, type MessageKey, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

const TAB_KIND_ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  [WORKSPACE_NEW_TAB_KIND]: Plus,
  diff: FileDiff,
  files: FileCode2,
  tasks: ShieldAlert,
  p2p: Radio,
  terminal: Terminal,
  browser: Globe,
  threads: GitBranch,
  sidechat: MessageSquare,
};

const TAB_KIND_FALLBACK_KEY: Readonly<Record<string, MessageKey>> = {
  [WORKSPACE_NEW_TAB_KIND]: "tabs.newTab",
  diff: "tabs.diff",
  files: "tabs.files",
  tasks: "workbench.approvals",
  p2p: "workbench.p2p",
  terminal: "tabs.terminal",
  browser: "tabs.browser",
  threads: "tabs.threads",
  sidechat: "tabs.sideChat",
};

function tabPillClass(isActive: boolean): string {
  if (isActive) {
    return "border-border/80 bg-secondary/90 text-foreground";
  }
  return "border-transparent bg-transparent text-muted-foreground hover:bg-secondary/55 hover:text-foreground";
}

function tabTitleClass(isPreview: boolean): string {
  if (isPreview) return "italic";
  return "not-italic";
}

function resolveTabLabel(
  tab: WorkspaceTabDescriptor,
  activeBrowserTitle: string | undefined,
  t: TranslateFn
): string {
  if (tab.kind === WORKSPACE_NEW_TAB_KIND) return t("tabs.newTab");
  if (tab.kind === "browser" && activeBrowserTitle) {
    return activeBrowserTitle;
  }
  const key = TAB_KIND_FALLBACK_KEY[tab.kind];
  const trimmed = tab.title.trim();
  if (trimmed && trimmed.toLowerCase() !== tab.kind.toLowerCase()) {
    return trimmed;
  }
  if (key) return t(key);
  return trimmed || tab.kind;
}

function resolveTabTooltip(label: string, isPreview: boolean, previewHint: string): string {
  if (isPreview) return previewHint;
  return label;
}

function WorkspaceTabPill({
  tab,
  label,
  isActive,
}: {
  tab: WorkspaceTabDescriptor;
  label: string;
  isActive: boolean;
}) {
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
        "group inline-flex h-8 max-w-[180px] shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs transition-colors",
        tabPillClass(isActive)
      )}
    >
      <button
        type="button"
        title={resolveTabTooltip(label, isPreview, t("tabs.previewHint"))}
        onClick={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        <Icon className="size-3.5 shrink-0 opacity-75" />
        <span className={cn("truncate", tabTitleClass(isPreview))}>{label}</span>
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

export function WorkspaceTabStrip({ trailingActions }: { trailingActions?: ReactNode }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const closedCount = useSlice((s) => s.closedTabUndoStack.length);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const browserTabs = useSlice((s) => s.browserTabs);
  const activeBrowserTabId = useSlice((s) => s.activeBrowserTabId);

  const activeBrowser = browserTabs.find((item) => item.tabId === activeBrowserTabId);
  const activeBrowserTitle = activeBrowser?.title || activeBrowser?.url;

  const openFreshNewTab = () => {
    void dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: `tab-new-${Date.now().toString(36)}`,
        kind: WORKSPACE_NEW_TAB_KIND,
        title: t("tabs.newTab"),
        projectId: activeProjectId ?? undefined,
        order: workspaceTabs.length,
        isPreview: false,
        openerTabId: activeWorkspaceTabId || undefined,
      },
      activate: true,
    });
  };

  return (
    <div
      role="tablist"
      data-testid="solir-workspace-tab-strip"
      className="solir-thin-scroll flex h-[44px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border/65 px-2.5 [html[data-solir-native-chrome='macos']_&]:pr-[90px]"
    >
      {workspaceTabs.map((tab) => (
        <WorkspaceTabPill
          key={tab.id}
          tab={tab}
          label={resolveTabLabel(tab, activeBrowserTitle, t)}
          isActive={activeWorkspaceTabId === tab.id}
        />
      ))}

      <Button
        variant="ghost"
        size="icon-sm"
        data-testid="solir-workspace-add-tab-btn"
        aria-label={t("tabs.newTabAria")}
        title={t("tabs.newTabAria")}
        onClick={openFreshNewTab}
        className="shrink-0 text-muted-foreground hover:text-foreground"
      >
        <Plus className="size-3.5" />
      </Button>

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
        {trailingActions}
      </div>
    </div>
  );
}
