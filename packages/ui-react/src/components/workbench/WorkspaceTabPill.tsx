import { useCallback, type ComponentType, type DragEvent, type KeyboardEvent } from "react";
import {
  FileCode2,
  FileDiff,
  GitBranch,
  Globe,
  MessageSquare,
  Pin,
  PinOff,
  Plus,
  Puzzle,
  Radio,
  ShieldAlert,
  Terminal,
  X,
} from "lucide-react";
import { type WorkspaceTabDescriptor, WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n, type MessageKey, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { TabDetachControls } from "./TabDetachControls";

type IconComponent = ComponentType<{ className?: string }>;

const TAB_KIND_META: Readonly<
  Record<string, { readonly icon: IconComponent; readonly key: MessageKey }>
> = {
  [WORKSPACE_NEW_TAB_KIND]: { icon: Plus, key: "tabs.newTab" },
  diff: { icon: FileDiff, key: "tabs.diff" },
  files: { icon: FileCode2, key: "tabs.files" },
  mcp: { icon: Puzzle, key: "sessionOverview.mcp" },
  tasks: { icon: ShieldAlert, key: "workbench.approvals" },
  p2p: { icon: Radio, key: "workbench.p2p" },
  terminal: { icon: Terminal, key: "tabs.terminal" },
  browser: { icon: Globe, key: "tabs.browser" },
  threads: { icon: GitBranch, key: "tabs.threads" },
  sidechat: { icon: MessageSquare, key: "tabs.sideChat" },
};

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
      className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
    >
      <Icon className="size-3" />
    </button>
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
    "group relative inline-flex h-8 max-w-[200px] shrink-0 items-center gap-1 rounded-lg border border-transparent pr-1.5 pl-2.5 text-xs transition-colors",
    props.isDetached && "max-w-[280px]",
    props.isActive && "bg-foreground/[0.08] text-foreground",
    !props.isActive && "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
    props.isDragging && "opacity-50",
    props.isDropTarget && "border-primary/70 bg-primary/10 ring-1 ring-primary/40"
  );
}

function handleTabReorderKey(
  e: KeyboardEvent<HTMLButtonElement>,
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

function TabActions({ tab, label, isDetached }: WorkspaceTabPillProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  let pinIcon = Pin;
  let pinLabel = t("tabs.pinAria");
  if (tab.pinned) {
    pinIcon = PinOff;
    pinLabel = t("tabs.unpinAria");
  }
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-0.5 empty:hidden",
        !isDetached &&
          "pointer-events-none opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
      )}
    >
      <TabDetachControls tab={tab} label={label} isDetached={isDetached} />
      {tab.kind !== WORKSPACE_NEW_TAB_KIND && (
        <TabIconAction
          label={pinLabel}
          icon={pinIcon}
          testId={`solir-workspace-pin-${tab.id}`}
          onClick={() =>
            void dispatch({ kind: "workspaceTab.setPinned", tabId: tab.id, pinned: !tab.pinned })
          }
        />
      )}
    </div>
  );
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

  const reveal = useCallback(
    (node: HTMLButtonElement | null) => {
      if (isActive) node?.parentElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    },
    [isActive]
  );

  const handleDragStart = (e: DragEvent<HTMLButtonElement>) => {
    e.dataTransfer?.setData("text/plain", tab.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    props.onDragStartTab(tab.id);
  };

  const handleDragOver = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    props.onDragOverTab(tab.id);
  };

  const handleDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const transferred = e.dataTransfer?.getData("text/plain") ?? "";
    props.onDropTab(transferred, tab.id);
  };

  return (
    <div className={tabPillClassName({ isDetached, isActive, isDragging, isDropTarget })}>
      <button
        type="button"
        draggable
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
        onDoubleClick={() => {
          if (isPreview) void dispatch({ kind: "workspaceTab.promote", tabId: tab.id });
        }}
        ref={reveal}
        onKeyDown={(e) => handleTabReorderKey(e, tab.id, props.onKeyboardReorder)}
        role="tab"
        tabIndex={Number(isActive) - 1}
        aria-selected={isActive}
        title={tooltip}
        onClick={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        {isPinned && !isPreview && <Pin className="size-2.5 shrink-0 text-primary/75" />}
        <Icon className="size-3.5 shrink-0 opacity-75" />
        <span className={cn("truncate", isPreview && "italic")}>{label}</span>
      </button>
      <TabActions {...props} />
      {!isDetached && (
        <TabIconAction
          label={t("tabs.closeAria")}
          icon={X}
          onClick={() => void dispatch({ kind: "workspaceTab.close", tabId: tab.id })}
        />
      )}
    </div>
  );
}
