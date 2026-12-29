import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cn } from "../../lib/utils";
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

export function IconTooltip({
  label,
  open,
  onOpenChange,
  children,
}: {
  readonly label: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const hasProvider = useContext(TooltipTreeContext);
  const content = (
    <Tooltip open={open} onOpenChange={onOpenChange}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
  if (hasProvider) return content;
  return <TooltipProvider>{content}</TooltipProvider>;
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
