import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../ui/dropdown-menu";
import { Cookie, MoreVertical, Shield } from "lucide-react";
import type { BrowserPartitionMode } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";

function resolveModeLabel(mode: BrowserPartitionMode, t: TranslateFn): string {
  if (mode === "sandbox_preview") return t("browser.modePreview");
  return t("browser.modeUser");
}

export function nextPartitionMode(current: BrowserPartitionMode): BrowserPartitionMode {
  if (current === "user") return "sandbox_preview";
  return "user";
}

export function BrowserOverflowMenu({
  activeMode,
  onToggleMode,
}: {
  activeMode: BrowserPartitionMode;
  onToggleMode: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const nextModeLabel = resolveModeLabel(nextPartitionMode(activeMode), t);
  return (
    <DropdownMenu
      onOpenChange={(visible) => void dispatch({ kind: "browser.setModalVisible", visible })}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("browser.moreActionsAria")}
          title={t("browser.moreActionsAria")}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <MoreVertical className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {activeMode === "user" && (
          <DropdownMenuItem
            onSelect={() => void dispatch({ kind: "browser.setCookieDialogOpen", open: true })}
          >
            <Cookie className="size-3.5" />
            {t("browser.cookiesButtonAria")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onToggleMode}>
          <Shield className="size-3.5" />
          {t("browser.modeSwitchAria")} {nextModeLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
