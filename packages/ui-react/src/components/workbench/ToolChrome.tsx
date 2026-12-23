import { useCallback, type ComponentProps, type ReactNode } from "react";
import { Check, Ellipsis, PanelRight } from "lucide-react";
import { activeToolOptions, type ToolOptions } from "@solir/stave";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../ui/dropdown-menu";
import { useTabMenu } from "./useTabMenu";

export function useToolView() {
  const dispatch = useDispatch();
  const tabId = useSlice((s) => s.activeWorkspaceTabId);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const options = useSlice(activeToolOptions);
  const adjust = useCallback(
    (patch: ToolOptions) => void dispatch({ kind: "tool.adjust", tabId, viewKey, options: patch }),
    [dispatch, tabId, viewKey]
  );
  return { options, adjust };
}

export function ToolBar({ children, className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "flex h-[38px] min-w-0 shrink-0 items-center justify-between gap-1 border-b border-border bg-background px-2 text-xs",
        className
      )}
    >
      {children}
    </div>
  );
}

export function ToolButton({
  label,
  active,
  className,
  ...props
}: ComponentProps<"button"> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      {...props}
      className={cn(
        "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-35 aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground [&_svg]:size-[15px] [&_svg]:shrink-0",
        className
      )}
    />
  );
}

export function TreeButton({
  open,
  label,
  run,
  badge,
}: {
  open: boolean;
  label?: string;
  run: () => void;
  badge?: boolean;
}) {
  const { t } = useI18n();
  let title = t("tool.showTree");
  if (open) title = t("tool.hideTree");
  return (
    <ToolButton
      label={title}
      aria-label={label ?? title}
      aria-expanded={open}
      active={open}
      className="relative"
      onClick={run}
    >
      <PanelRight />
      {!open && badge && (
        <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-blue-500" />
      )}
    </ToolButton>
  );
}

export function ToolMenu({
  label,
  children,
  icon,
  testId,
}: {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  testId?: string;
}) {
  const menu = useTabMenu();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <ToolButton label={label} data-testid={testId}>
          {icon ?? <Ellipsis />}
        </ToolButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...menu}
        align="end"
        className="solir-thin-scroll max-h-[min(75vh,var(--radix-dropdown-menu-content-available-height))] min-w-52 overflow-y-auto"
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ToolItemProps {
  readonly children: ReactNode;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly run: () => void;
  readonly icon?: ReactNode;
  readonly shortcut?: string;
  readonly keepOpen?: boolean;
  readonly testId?: string;
}
function ariaShortcut(value?: string) {
  if (!value || !/^[⇧⌘⌥⌃]+[A-Z]$/.test(value)) return;
  return value
    .replace("⇧", "Shift+")
    .replace("⌥", "Alt+")
    .replace("⌘", "Meta+")
    .replace("⌃", "Control+");
}

export function ToolItem({
  checked,
  run,
  disabled,
  children,
  shortcut,
  icon,
  keepOpen,
  testId,
}: ToolItemProps) {
  const keys = ariaShortcut(shortcut);
  return (
    <DropdownMenuItem
      aria-keyshortcuts={keys}
      data-testid={testId}
      disabled={disabled}
      onSelect={(event) => {
        if (keepOpen) event.preventDefault();
        run();
      }}
      className="gap-2 text-xs [&_svg]:size-3.5"
    >
      {icon}
      <span className="flex-1">{children}</span>
      {shortcut && (
        <kbd aria-hidden={!!keys} className="ps-3 font-sans text-[11px] text-muted-foreground">
          {shortcut}
        </kbd>
      )}
      {checked !== undefined && (
        <span className="inline-flex size-3.5" data-checked={checked}>
          {checked && <Check />}
        </span>
      )}
    </DropdownMenuItem>
  );
}

function isForeignFocus(element: HTMLElement, ev: KeyboardEvent) {
  if (!(ev.target instanceof Element)) return false;
  if (ev.target.closest('[role="dialog"],[role="menu"]')) return true;
  if (element.contains(ev.target)) return false;
  return Boolean(ev.target.closest("input,textarea,select,[contenteditable=true],[role=textbox]"));
}

export function useToolKeys(run: (event: KeyboardEvent) => boolean) {
  return useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      function keydown(ev: KeyboardEvent) {
        if (!element || ev.defaultPrevented || ev.isComposing || isForeignFocus(element, ev))
          return;
        if (!run(ev)) return;
        ev.preventDefault();
        ev.stopPropagation();
      }
      window.addEventListener("keydown", keydown, true);
      return () => window.removeEventListener("keydown", keydown, true);
    },
    [run]
  );
}

export function toggleEntry(paths: readonly string[] | undefined, path: string) {
  if (paths?.includes(path)) return paths.filter((item) => item !== path);
  return [...(paths ?? []), path];
}
