import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Slot } from "@radix-ui/react-slot";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type { ScheduledHandle } from "@solir/stave";
import { cn } from "../../lib/utils";
import { useOptionalStaveGraph } from "../../primitives/StaveContext";
import { Button } from "./button";

export const tooltipDelayMs = 250;

const TooltipTreeContext = createContext(false);

export function TooltipProvider({
  delayDuration = tooltipDelayMs,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipTreeContext.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={delayDuration} {...props}>
        {children}
      </TooltipPrimitive.Provider>
    </TooltipTreeContext.Provider>
  );
}

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        className={cn(
          "z-50 overflow-hidden rounded-lg border border-border bg-popover px-2.5 py-1 text-[11px] font-medium text-popover-foreground shadow-md",
          className
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}

function AnchoredTooltip({
  label,
  open,
  onOpenChange,
  hasProvider,
}: {
  readonly label: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly hasProvider: boolean;
}) {
  const content = (
    <Tooltip open={open} onOpenChange={onOpenChange}>
      <TooltipTrigger asChild>
        <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
  if (hasProvider) return content;
  return <TooltipProvider>{content}</TooltipProvider>;
}

export function IconTooltip({
  label,
  open: controlledOpen,
  onOpenChange,
  children,
}: {
  readonly label: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const hasProvider = useContext(TooltipTreeContext);
  const graph = useOptionalStaveGraph();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const pointerDownRef = useRef(false);
  const hoverTimerRef = useRef<ScheduledHandle | null>(null);
  const resolvedOpen = controlledOpen ?? uncontrolledOpen;

  const cancelHover = useCallback(() => {
    hoverTimerRef.current?.cancel();
    hoverTimerRef.current = null;
  }, []);

  const cleanupRef = useCallback(() => () => cancelHover(), [cancelHover]);

  const applyOpen = (next: boolean) => {
    setUncontrolledOpen(next);
    if (next !== resolvedOpen) onOpenChange?.(next);
  };

  const handlePointerEnter = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    cancelHover();
    if (!graph) {
      applyOpen(true);
      return;
    }
    hoverTimerRef.current = graph.scheduler.schedule("tooltipOpen", () => {
      hoverTimerRef.current = null;
      setUncontrolledOpen(true);
      onOpenChange?.(true);
    });
  };

  const handlePointerLeave = () => {
    pointerDownRef.current = false;
    cancelHover();
    applyOpen(false);
  };

  const handlePointerDown = () => {
    pointerDownRef.current = true;
    cancelHover();
    applyOpen(false);
  };

  const handleFocus = () => {
    if (pointerDownRef.current) return;
    cancelHover();
    applyOpen(true);
  };

  const handleBlur = () => {
    pointerDownRef.current = false;
    cancelHover();
    applyOpen(false);
  };

  const handleClick = () => {
    pointerDownRef.current = false;
    cancelHover();
    setUncontrolledOpen(false);
  };

  return (
    <span ref={cleanupRef} className="relative inline-flex shrink-0">
      <Slot
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={() => {
          pointerDownRef.current = false;
        }}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onClick={handleClick}
      >
        {children}
      </Slot>
      {resolvedOpen && (
        <AnchoredTooltip
          label={label}
          open={resolvedOpen}
          onOpenChange={applyOpen}
          hasProvider={hasProvider}
        />
      )}
    </span>
  );
}

interface TooltipIconButtonProps extends Omit<ComponentProps<typeof Button>, "title"> {
  readonly label: string;
  readonly tooltipOpen?: boolean;
  readonly onTooltipOpenChange?: (open: boolean) => void;
}

export function TooltipIconButton({
  label,
  tooltipOpen,
  onTooltipOpenChange,
  variant = "ghost",
  size = "icon-sm",
  type = "button",
  children,
  ...props
}: TooltipIconButtonProps) {
  return (
    <IconTooltip label={label} open={tooltipOpen} onOpenChange={onTooltipOpenChange}>
      <Button type={type} variant={variant} size={size} aria-label={label} {...props}>
        {children}
      </Button>
    </IconTooltip>
  );
}
