import type { ComponentType, DragEvent, KeyboardEvent } from "react";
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
import { useDispatch } from "../../primitives/StaveContext";
import { getDesktopDelight } from "./workspaceTabOrder";

type IconComponent = ComponentType<{ className?: string }>;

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

export function resolveTabLabel(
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

function TabDetachControls(props: {
  readonly tab: WorkspaceTabDescriptor;
  readonly label: string;
  readonly isDetached: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (props.isDetached) {
    return (
      <>
        <span
          data-testid={`solir-workspace-tab-detached-badge-${props.tab.id}`}
          className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-primary"
        >
          {t("workbench.detachedBadge")}
        </span>
        <button
          type="button"
          data-testid={`solir-workspace-restore-tab-${props.tab.id}`}
          aria-label={t("workbench.restoreWindow")}
          title={t("workbench.restoreWindow")}
          onClick={() => {
            void getDesktopDelight()?.restoreTab?.(props.tab.id);
            void dispatch({ kind: "window.restoreTab", tabId: props.tab.id });
          }}
          className="inline-flex h-4 shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-[10px] font-medium text-primary hover:bg-background/80"
        >
          <RotateCcw className="size-2.5" />
          <span>{t("workbench.restoreWindow")}</span>
        </button>
      </>
    );
  }
  if (!DETACHABLE_KINDS.has(props.tab.kind)) return null;
  return (
    <TabIconAction
      label={t("workbench.detachWindow")}
      testId={`solir-workspace-detach-tab-${props.tab.id}`}
      icon={PictureInPicture2}
      onClick={() => {
        const title = props.tab.title.trim() || props.label;
        void getDesktopDelight()?.detachTab?.(props.tab.id, props.tab.kind, title);
        void dispatch({
          kind: "window.detachTab",
          tabId: props.tab.id,
          tabKind: props.tab.kind,
          title,
        });
      }}
    />
  );
}

export interface WorkspaceTabPillProps {
  readonly tab: WorkspaceTabDescriptor;
  readonly label: string;
  readonly isActive: boolean;
  readonly isDetached: boolean;
  readonly isDragging: boolean;
  readonly isDropTarget: boolean;
  readonly onDragStartTab: (tabId: string) => void;
  readonly onDragOverTab: (tabId: string) => void;
  readonly onDropTab: (fromId: string, targetId: string) => void;
  readonly onDragEndTab: () => void;
  readonly onKeyboardReorder: (tabId: string, direction: "left" | "right") => void;
}

function tabPillClassName(props: {
  readonly isDetached: boolean;
  readonly isActive: boolean;
  readonly isDragging: boolean;
  readonly isDropTarget: boolean;
}): string {
  return cn(
    "group inline-flex h-7 max-w-[196px] shrink-0 items-center gap-1 rounded-lg border border-transparent px-2.5 text-[12px] transition-colors",
    props.isDetached && "max-w-[280px]",
    props.isActive && "bg-secondary text-foreground",
    !props.isActive && "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
    props.isDragging && "opacity-50",
    props.isDropTarget && "border-primary/70 bg-primary/10 ring-1 ring-primary/40"
  );
}

function handleTabReorderKey(
  e: KeyboardEvent<HTMLDivElement>,
  tabId: string,
  onKeyboardReorder: (tabId: string, direction: "left" | "right") => void
): void {
  if (!e.altKey || !e.shiftKey) return;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    onKeyboardReorder(tabId, "left");
    return;
  }
  if (e.key === "ArrowRight") {
    e.preventDefault();
    onKeyboardReorder(tabId, "right");
  }
}

export function WorkspaceTabPill(props: WorkspaceTabPillProps) {
  const { tab, label, isActive, isDetached, isDragging, isDropTarget } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const Icon = TAB_KIND_META[tab.kind]?.icon ?? FileCode2;
  const isPreview = Boolean(tab.isPreview);
  const isPinned = Boolean(tab.pinned);
  let tooltip = `${label} · ${t("tabs.reorderHint")}`;
  if (isPreview) tooltip = t("tabs.previewHint");

  const handleDragStart = (e: DragEvent<HTMLDivElement>) => {
    e.dataTransfer?.setData("text/plain", tab.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    props.onDragStartTab(tab.id);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    props.onDragOverTab(tab.id);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const transferred = e.dataTransfer?.getData("text/plain") ?? "";
    props.onDropTab(transferred, tab.id);
  };

  return (
    <div
      role="tab"
      tabIndex={0}
      draggable
      aria-selected={isActive}
      data-testid={`solir-workspace-tab-${tab.id}`}
      data-preview={String(isPreview)}
      data-pinned={String(isPinned)}
      data-detached={String(isDetached)}
      data-dragging={String(isDragging)}
      data-drop-target={String(isDropTarget)}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragEnd={props.onDragEndTab}
      onKeyDown={(e) => handleTabReorderKey(e, tab.id, props.onKeyboardReorder)}
      onDoubleClick={() => {
        if (isPreview) void dispatch({ kind: "workspaceTab.promote", tabId: tab.id });
      }}
      className={tabPillClassName({ isDetached, isActive, isDragging, isDropTarget })}
    >
      <button
        type="button"
        title={tooltip}
        onClick={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        {isPinned && !isPreview && <Pin className="size-2.5 shrink-0 text-primary/75" />}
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
