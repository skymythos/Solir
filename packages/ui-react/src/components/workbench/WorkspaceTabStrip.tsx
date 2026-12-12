import type { ComponentType, ReactNode } from "react";
import {
  FileCode2,
  FileDiff,
  GitBranch,
  Globe,
  MessageSquare,
  PictureInPicture2,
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

type IconComponent = ComponentType<{ className?: string }>;
type DelightBridge = {
  readonly detachTab?: (tabId: string, kind: string, title: string) => unknown;
  readonly restoreTab?: (tabId: string) => unknown;
};

const TAB_KIND_META: Readonly<
  Record<string, { readonly icon: IconComponent; readonly key: MessageKey }>
> = {
  [WORKSPACE_NEW_TAB_KIND]: { icon: Plus, key: "tabs.newTab" },
  diff: { icon: FileDiff, key: "tabs.diff" },
  files: { icon: FileCode2, key: "tabs.files" },
  tasks: { icon: ShieldAlert, key: "workbench.approvals" },
  p2p: { icon: Radio, key: "workbench.p2p" },
  terminal: { icon: Terminal, key: "tabs.terminal" },
  browser: { icon: Globe, key: "tabs.browser" },
  threads: { icon: GitBranch, key: "tabs.threads" },
  sidechat: { icon: MessageSquare, key: "tabs.sideChat" },
};

const DETACHABLE_KINDS = new Set(["terminal", "browser", "diff", "file", "files"]);

function getDesktopDelight(): DelightBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const win = window as unknown as {
    readonly solirElectronBridge?: { readonly desktopDelight?: DelightBridge };
    readonly solirElectron?: { readonly desktopDelight?: DelightBridge };
  };
  return win.solirElectronBridge?.desktopDelight ?? win.solirElectron?.desktopDelight;
}

function resolveTabLabel(
  tab: WorkspaceTabDescriptor,
  browserTitle: string | undefined,
  t: TranslateFn
): string {
  if (tab.kind === WORKSPACE_NEW_TAB_KIND) return t("tabs.newTab");
  if (tab.kind === "browser" && browserTitle) return browserTitle;
  const trimmed = tab.title.trim();
  if (trimmed && trimmed.toLowerCase() !== tab.kind.toLowerCase()) return trimmed;
  const meta = TAB_KIND_META[tab.kind];
  if (meta) return t(meta.key);
  return trimmed || tab.kind;
}

function TabIconAction(props: {
  readonly label: string;
  readonly testId?: string;
  readonly icon: IconComponent;
  readonly onClick: () => void;
}) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      data-testid={props.testId}
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
    >
      <Icon className="size-2.5" />
    </button>
  );
}

interface TabPillProps {
  readonly tab: WorkspaceTabDescriptor;
  readonly label: string;
  readonly isActive: boolean;
  readonly isDetached: boolean;
}

function TabDetachControls({ tab, label, isDetached }: Omit<TabPillProps, "isActive">) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (isDetached) {
    return (
      <>
        <span
          data-testid={`solir-workspace-tab-detached-badge-${tab.id}`}
          className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-primary"
        >
          {t("workbench.detachedBadge")}
        </span>
        <button
          type="button"
          data-testid={`solir-workspace-restore-tab-${tab.id}`}
          aria-label={t("workbench.restoreWindow")}
          title={t("workbench.restoreWindow")}
          onClick={() => {
            void getDesktopDelight()?.restoreTab?.(tab.id);
            void dispatch({ kind: "window.restoreTab", tabId: tab.id });
          }}
          className="inline-flex h-4 shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-[10px] font-medium text-primary hover:bg-background/80"
        >
          <RotateCcw className="size-2.5" />
          <span>{t("workbench.restoreWindow")}</span>
        </button>
      </>
    );
  }
  if (!DETACHABLE_KINDS.has(tab.kind)) return null;
  return (
    <TabIconAction
      label={t("workbench.detachWindow")}
      testId={`solir-workspace-detach-tab-${tab.id}`}
      icon={PictureInPicture2}
      onClick={() => {
        const title = tab.title.trim() || label;
        void getDesktopDelight()?.detachTab?.(tab.id, tab.kind, title);
        void dispatch({ kind: "window.detachTab", tabId: tab.id, tabKind: tab.kind, title });
      }}
    />
  );
}

function WorkspaceTabPill({ tab, label, isActive, isDetached }: TabPillProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const Icon = TAB_KIND_META[tab.kind]?.icon ?? FileCode2;
  const isPreview = Boolean(tab.isPreview);
  let tooltip = label;
  if (isPreview) tooltip = t("tabs.previewHint");

  return (
    <div
      role="tab"
      tabIndex={0}
      aria-selected={isActive}
      data-testid={`solir-workspace-tab-${tab.id}`}
      data-preview={String(isPreview)}
      data-detached={String(isDetached)}
      onDoubleClick={() => {
        if (isPreview) void dispatch({ kind: "workspaceTab.promote", tabId: tab.id });
      }}
      className={cn(
        "group inline-flex h-7 max-w-[196px] shrink-0 items-center gap-1 rounded-lg border border-transparent px-2.5 text-[12px] transition-colors",
        isDetached && "max-w-[280px]",
        isActive && "bg-secondary text-foreground",
        !isActive && "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
      )}
    >
      <button
        type="button"
        title={tooltip}
        onClick={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        <Icon className="size-3.5 shrink-0 opacity-75" />
        <span className={cn("truncate", isPreview && "italic")}>{label}</span>
      </button>
      <TabDetachControls tab={tab} label={label} isDetached={isDetached} />
      {isPreview && (
        <TabIconAction
          label={t("tabs.pinAria")}
          icon={Pin}
          onClick={() => void dispatch({ kind: "workspaceTab.promote", tabId: tab.id })}
        />
      )}
      <TabIconAction
        label={t("tabs.closeAria")}
        icon={X}
        onClick={() => void dispatch({ kind: "workspaceTab.close", tabId: tab.id })}
      />
    </div>
  );
}

export function WorkspaceTabStrip({ trailingActions }: { trailingActions?: ReactNode }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const detachedTabIds = useSlice((s) => s.detachedTabIds);
  const closedCount = useSlice((s) => s.closedTabUndoStack.length);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeBrowserTitle = useSlice((s) => {
    const b = s.browserTabs.find((item) => item.tabId === s.activeBrowserTabId);
    return b?.title || b?.url;
  });

  const openFreshNewTab = () =>
    void dispatch({
      kind: "workspaceTab.upsert",
      activate: true,
      tab: {
        id: `tab-new-${Date.now().toString(36)}`,
        kind: WORKSPACE_NEW_TAB_KIND,
        title: t("tabs.newTab"),
        projectId: activeProjectId ?? undefined,
        order: workspaceTabs.length,
        isPreview: false,
        openerTabId: activeWorkspaceTabId || undefined,
      },
    });

  return (
    <div
      role="tablist"
      data-testid="solir-workspace-tab-strip"
      className="solir-thin-scroll flex h-[44px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border/75 bg-card px-2.5"
    >
      {workspaceTabs.map((tab) => (
        <WorkspaceTabPill
          key={tab.id}
          tab={tab}
          label={resolveTabLabel(tab, activeBrowserTitle, t)}
          isActive={activeWorkspaceTabId === tab.id}
          isDetached={detachedTabIds.includes(tab.id)}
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
