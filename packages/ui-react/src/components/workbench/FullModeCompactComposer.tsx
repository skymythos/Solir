import { useRef, type MouseEvent } from "react";
import { Button } from "../ui/button";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CompactComposer } from "../CompactComposer";

export function FullModeCompactComposer() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const collapsed = useSlice((s) => s.fullComposerCollapsed);
  const selectedCli = useSlice((s) => s.selectedCli);
  const keyboardToggle = useRef(false);
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    keyboardToggle.current = e.detail === 0;
    void dispatch({ kind: "workspace.setFullComposerCollapsed", collapsed: !collapsed });
  };
  const restoreFocus = (button: HTMLButtonElement | null) => {
    if (!button || !keyboardToggle.current) return;
    keyboardToggle.current = false;
    button.focus({ preventScroll: true });
  };
  if (!collapsed)
    return (
      <CompactComposer>
        <Button
          ref={restoreFocus}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("fullComposer.collapseAria")}
          aria-expanded={true}
          onClick={toggle}
        >
          <ChevronDown className="size-3.5" />
        </Button>
      </CompactComposer>
    );
  return (
    <div
      data-testid="solir-full-compact-composer"
      data-collapsed="true"
      className="flex shrink-0 items-center justify-between border-t border-border bg-card/90 px-3 py-1.5"
    >
      <button
        ref={restoreFocus}
        aria-expanded={false}
        type="button"
        aria-label={t("fullComposer.expandAria")}
        onClick={toggle}
        className="flex flex-1 cursor-pointer items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronUp className="size-3.5" />
        <span>{t("fullComposer.collapsedLabel")}</span>
      </button>
      <span className="font-mono text-[10px] text-muted-foreground">{selectedCli}</span>
    </div>
  );
}
