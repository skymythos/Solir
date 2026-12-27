import { lazy, Suspense, useState } from "react";
import { MoreHorizontal } from "lucide-react";

import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Popover, PopoverTrigger } from "../ui/popover";
import { iconButton } from "./ShortcutTile";
import type { ShortcutOptions } from "../../lib/workbenchTools";

const ShortcutChoices = lazy(() => import("./ShortcutChoices"));

export function ShortcutMenu({
  triggerRef,
  ...options
}: ShortcutOptions & {
  readonly triggerRef: (button: HTMLButtonElement | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          ref={triggerRef}
          aria-label={t("workbench.moreToolsAria")}
          title={t("workbench.moreToolsAria")}
          className={cn(iconButton, "data-[state=open]:bg-accent")}
        >
          <MoreHorizontal className="size-4" />
        </button>
      </PopoverTrigger>
      <Suspense fallback={null}>
        <ShortcutChoices {...options} close={() => setOpen(false)} />
      </Suspense>
    </Popover>
  );
}
