import { useState } from "react";
import { Cookie, MoreVertical, Shield } from "lucide-react";
import type { BrowserPartitionMode } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import {
  hasElectronNativeContextMenu,
  showElectronNativeContextMenu,
} from "../../lib/browserNativeMenu";
import { useDispatch } from "../../primitives/StaveContext";

function resolveModeLabel(mode: BrowserPartitionMode, t: TranslateFn): string {
  if (mode === "sandbox_preview") return t("browser.modePreview");
  return t("browser.modeUser");
}

function resolveNextMode(current: BrowserPartitionMode): BrowserPartitionMode {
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
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const nextModeLabel = resolveModeLabel(resolveNextMode(activeMode), t);

  const openCookieDialog = () => {
    setFallbackOpen(false);
    void dispatch({ kind: "browser.setCookieDialogOpen", open: true });
  };

  const togglePartition = () => {
    setFallbackOpen(false);
    onToggleMode();
  };

  const handleMenuClick = () => {
    if (!hasElectronNativeContextMenu()) {
      setFallbackOpen((prev) => !prev);
      return;
    }
    void showElectronNativeContextMenu([
      { id: "cookies", label: t("browser.cookiesButtonAria") },
      { id: "sep", label: "", type: "separator" },
      { id: "mode", label: `${t("browser.modeSwitchAria")} (${nextModeLabel})` },
    ]).then((picked) => {
      if (picked === "cookies") openCookieDialog();
      if (picked === "mode") togglePartition();
    });
  };

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={t("browser.moreActionsAria")}
        title={t("browser.moreActionsAria")}
        onClick={handleMenuClick}
        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <MoreVertical className="size-3.5" />
      </button>
      {fallbackOpen && (
        <div
          role="menu"
          className="absolute right-0 top-8 z-40 min-w-[210px] rounded-xl border border-border bg-popover p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={openCookieDialog}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-secondary"
          >
            <Cookie className="size-3.5 text-muted-foreground" />
            <span>{t("browser.cookiesButtonAria")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={togglePartition}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-secondary"
          >
            <Shield className="size-3.5 text-muted-foreground" />
            <span>{nextModeLabel}</span>
          </button>
        </div>
      )}
    </div>
  );
}
