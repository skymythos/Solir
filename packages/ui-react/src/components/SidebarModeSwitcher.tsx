import type { ComponentType } from "react";
import { Code2, MessageSquare } from "lucide-react";
import { ADE_MODE_REGISTRY, type AdeModeId } from "@solir/stave";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const MODE_ICONS: Readonly<Record<AdeModeId, ComponentType<{ className?: string }>>> = {
  chat: MessageSquare,
  code: Code2,
};

function modeButtonClass(isActive: boolean): string {
  if (isActive) {
    return "bg-card text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
}

export function SidebarModeSwitcher() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const adeMode = useSlice((s) => s.adeMode);

  return (
    <div
      role="tablist"
      aria-label={t("ade.modeSwitchAria")}
      data-testid="solir-ade-mode-switcher"
      className="grid grid-cols-2 gap-1 rounded-xl border border-border/80 bg-secondary/75 p-0.5"
    >
      {ADE_MODE_REGISTRY.map((entry) => {
        const Icon = MODE_ICONS[entry.id];
        const isActive = adeMode === entry.id;
        return (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            data-testid={`solir-mode-${entry.id}`}
            onClick={() => void dispatch({ kind: "ade.setMode", mode: entry.id })}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors",
              modeButtonClass(isActive)
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{t(entry.i18nKey)}</span>
            <span className="font-mono text-[10px] text-muted-foreground">
              ⌃{entry.shortcutDigit}
            </span>
          </button>
        );
      })}
    </div>
  );
}
