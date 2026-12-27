import { useRef } from "react";
import { Pin, PinOff, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { cn } from "../../lib/utils";
import { PopoverContent } from "../ui/popover";
import { NewBadge, iconButton } from "./ShortcutTile";
import type { WorkbenchTool, ShortcutOptions, ToolActions } from "../../lib/workbenchTools";

const rowClass =
  "flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] outline-none hover:bg-accent focus-visible:bg-accent";

const macKeys: Readonly<Record<string, string>> = {
  diff: "⌃⇧G",
  files: "⌘⇧E",
  sidechat: "⌘⌥S",
  terminal: "⌘J",
};
const otherKeys: Readonly<Record<string, string>> = {
  diff: "Ctrl+Shift+G",
  files: "Ctrl+Shift+E",
  sidechat: "Ctrl+Alt+S",
  terminal: "Ctrl+J",
};

function toolShortcut(id: string) {
  if (typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent))
    return macKeys[id];
  return otherKeys[id];
}

export default function ShortcutChoices({
  tools,
  pins,
  newIds,
  onOpen,
  onToggle,
  onCustomize,
  canReset,
  close,
}: ShortcutOptions & {
  readonly close: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const pending = useRef<WorkbenchTool | null>(null);
  const select = (tool: WorkbenchTool) => {
    close();
    if (["terminal", "browser", "files"].includes(tool.kind)) {
      pending.current = tool;
      return;
    }
    onOpen(tool);
  };
  return (
    <PopoverContent
      align="end"
      onCloseAutoFocus={(event) => {
        const choice = pending.current;
        if (!choice) return;
        pending.current = null;
        event.preventDefault();
        onOpen(choice);
      }}
      aria-label={t("workbench.shortcuts")}
      className="solir-thin-scroll max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto rounded-2xl p-1.5 shadow-lg"
    >
      {tools.map((tool) => (
        <MenuRow
          key={tool.id}
          tool={tool}
          pinned={pins.has(tool.id)}
          isNew={newIds.has(tool.id)}
          onOpen={select}
          onToggle={onToggle}
        />
      ))}
      <div className="my-1 border-t border-border" />
      <button type="button" className={rowClass} onClick={onCustomize}>
        <SlidersHorizontal className="size-4" />
        {t("workbench.customize")}
      </button>
      {canReset && (
        <button
          type="button"
          className={rowClass}
          onClick={() => {
            void dispatch({ kind: "workspace.resetShortcuts" });
            close();
          }}
        >
          <RotateCcw className="size-4" />
          {t("workbench.reset")}
        </button>
      )}
    </PopoverContent>
  );
}

function MenuRow({
  tool,
  pinned,
  isNew,
  onOpen,
  onToggle,
}: ToolActions & {
  readonly tool: WorkbenchTool;
  readonly pinned: boolean;
  readonly isNew: boolean;
}) {
  const { t } = useI18n();
  const shortcut = toolShortcut(tool.id);
  let Icon = Pin;
  let label = t("workbench.pin", { tool: tool.label });
  if (pinned) {
    Icon = PinOff;
    label = t("workbench.unpin", { tool: tool.label });
  }
  return (
    <div className="group flex items-center rounded-lg pr-1 focus-within:bg-accent hover:bg-accent">
      <button
        type="button"
        className={cn(rowClass, "flex-1 hover:bg-transparent")}
        onClick={() => onOpen(tool)}
      >
        <tool.icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{tool.label}</span>
        {isNew && <NewBadge />}
        {shortcut && (
          <kbd aria-hidden="true" className="text-xs text-muted-foreground">
            {shortcut}
          </kbd>
        )}
      </button>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={pinned}
        onClick={() => onToggle(tool.id)}
        className={cn(
          iconButton,
          !pinned &&
            "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        )}
      >
        <Icon className="size-3.5" />
      </button>
    </div>
  );
}
