import {
  useCallback,
  useState,
  type ComponentType,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { FileCode2, Pin, PinOff, X } from "lucide-react";
import { type WorkspaceTabDescriptor, WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { TabDetachControls } from "./TabDetachControls";
import { WorkspaceTabMenu } from "./WorkspaceTabMenu";
import { tabMeta } from "./workbenchTools";
export { resolveTabLabel } from "./workbenchTools";

type IconComponent = ComponentType<{ className?: string }>;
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
    "group relative inline-flex h-8 max-w-[min(192px,100%)] shrink-0 items-center gap-1 rounded-lg border border-transparent pr-1.5 pl-2.5 text-[13px] transition-colors",
    props.isDetached && "max-w-[min(280px,100%)]",
    !props.isDetached && "min-w-[min(96px,100%)]",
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

function RenameTab({
  tab,
  label,
  finish,
}: {
  readonly tab: WorkspaceTabDescriptor;
  readonly label: string;
  readonly finish: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const focus = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
    input?.select();
  }, []);
  return (
    <input
      ref={focus}
      maxLength={100}
      defaultValue={label}
      aria-label={t("tabs.rename")}
      className="h-7 w-36 min-w-0 rounded-md border border-border-strong bg-card px-1.5 text-sm text-foreground outline-none focus:border-ring"
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (!["Enter", "Escape"].includes(event.key)) return;
        event.stopPropagation();
        event.preventDefault();
        const title = event.currentTarget.value.trim();
        if (event.key === "Enter" && title && title !== label)
          void dispatch({ kind: "workspaceTab.rename", tabId: tab.id, title });
        finish();
      }}
    />
  );
}

function TabActions({ tab, label, isDetached }: WorkspaceTabPillProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  let PinIcon = Pin;
  let pinLabel = t("tabs.pinAria");
  if (tab.pinned) {
    PinIcon = PinOff;
    pinLabel = t("tabs.unpinAria");
  }
  return (
    <>
      <div
        className={cn(
          "flex shrink-0 items-center empty:hidden",
          !isDetached &&
            "invisible group-hover:visible group-focus-within:visible @max-[390px]/strip:hidden [@media(hover:none)]:visible"
        )}
      >
        {!isDetached && tab.kind !== WORKSPACE_NEW_TAB_KIND && (
          <TabIconAction
            icon={PinIcon}
            label={pinLabel}
            testId={"solir-workspace-pin-" + tab.id}
            onClick={() =>
              void dispatch({
                kind: "workspaceTab.setPinned",
                tabId: tab.id,
                pinned: !tab.pinned,
              })
            }
          />
        )}
        <TabDetachControls tab={tab} label={label} isDetached={isDetached} />
      </div>
      {!isDetached && (
        <TabIconAction
          label={t("tabs.closeAria")}
          icon={X}
          onClick={() => void dispatch({ kind: "workspaceTab.close", tabId: tab.id })}
        />
      )}
    </>
  );
}

function revealActiveTab(node: HTMLButtonElement) {
  const pill = node.parentElement;
  const rail = pill?.closest<HTMLElement>('[role="tablist"]');
  if (!rail || !pill) return;
  function align() {
    if (!rail || !pill || !rail.clientWidth) return;
    const view = rail.getBoundingClientRect();
    const item = pill.getBoundingClientRect();
    if (item.left < view.left) rail.scrollLeft -= view.left - item.left;
    else if (item.right > view.right) rail.scrollLeft += item.right - view.right;
  }
  align();
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(align);
  observer.observe(rail);
  for (const item of rail.children) observer.observe(item);
  return () => observer.disconnect();
}

export function WorkspaceTabPill(props: WorkspaceTabPillProps) {
  const { tab, label, isActive, isDetached, isDragging, isDropTarget } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const Icon = tabMeta(tab.kind)?.icon ?? FileCode2;
  const [renaming, setRenaming] = useState(false);
  const { pinned: isPinned, isPreview } = tab;

  let tooltip = `${label} · ${t("tabs.reorderHint")}`;
  if (isPreview) tooltip = t("tabs.previewHint");

  const reveal = useCallback(
    (node: HTMLButtonElement | null) => {
      if (isActive && node) return revealActiveTab(node);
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

  if (renaming) return <RenameTab tab={tab} label={label} finish={() => setRenaming(false)} />;
  return (
    <WorkspaceTabMenu
      tab={tab}
      label={label}
      detached={isDetached}
      onRename={() => setRenaming(true)}
    >
      <div className={tabPillClassName({ isDetached, isActive, isDragging, isDropTarget })}>
        <button
          type="button"
          draggable
          data-testid={`solir-workspace-tab-${tab.id}`}
          data-preview={String(!!isPreview)}
          data-pinned={String(!!isPinned)}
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
          onKeyDown={(e) => {
            if (e.key === "F2" && !isDetached && tab.kind !== WORKSPACE_NEW_TAB_KIND) {
              e.preventDefault();
              setRenaming(true);
              return;
            }
            handleTabReorderKey(e, tab.id, props.onKeyboardReorder);
          }}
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
      </div>
    </WorkspaceTabMenu>
  );
}
