import { useState, type PointerEvent, type KeyboardEvent } from "react";
import {
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  MessageSquarePlus,
  Scan,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "../../ui/dialog";
import { useI18n } from "../../../i18n";
import { useSlice } from "../../../primitives/StaveContext";
import { ToolButton } from "../../ui/ToolChrome";
import { useTabMenu } from "../../ui/useTabMenu";
import type { BrowserSurface } from "./useBrowserSurface";

function useDock(m: BrowserSurface) {
  const [left, setLeft] = useState(0);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [offset, setOffset] = useState(0);
  function reset() {
    setDrag(null);
    setOffset(0);
  }
  function dragTo(event: PointerEvent<HTMLButtonElement>) {
    if (!drag) return;
    const container = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
    if (!container) return;
    setLeft(Math.round(left + event.clientX - drag.x));
    setOffset(event.clientY - drag.y);
    setDrag({ ...drag, x: event.clientX });
  }
  function end(event: PointerEvent<HTMLButtonElement>) {
    if (!drag) return;
    const frame =
      event.currentTarget.parentElement?.parentElement?.parentElement?.getBoundingClientRect();
    if (frame) m.dock(event.clientY > frame.top + frame.height / 2);
    reset();
  }
  function move(event: KeyboardEvent<HTMLButtonElement>) {
    const commands: Record<string, () => void> = {
      Home: () => {
        m.dock(false);
        setLeft(0);
      },
      ArrowUp: () => m.dock(false),
      ArrowDown: () => m.dock(true),
      ArrowLeft: () => setLeft(left - 16),
      ArrowRight: () => setLeft(left + 16),
    };
    if (!Object.hasOwn(commands, event.key)) return;
    commands[event.key]?.();
    event.preventDefault();
  }
  const handle = {
    onKeyDown: move,
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ x: event.clientX, y: event.clientY });
    },
    onPointerMove: dragTo,
    onPointerUp: end,
    onPointerCancel: reset,
    onLostPointerCapture: reset,
  };
  const style = {
    transform:
      "translate(clamp(calc(50% - 50cqw + 5px)," +
      left +
      "px,calc(50cqw - 50% - 5px))," +
      offset +
      "px)",
  };
  return { handle, style, drag };
}

function Visibility({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const hidden = useSlice((state) => state.browserMarkersHidden);
  let label = t("page.hideMarkers");
  if (hidden) label = t("page.showMarkers");
  function toggle() {
    if (hidden) m.command({ action: "showMarkers" });
    if (!hidden) m.command({ action: "hideMarkers" });
  }
  function peek() {
    m.command({ action: "peekOriginal" });
  }
  function restore() {
    m.command({ action: "endPeek" });
  }
  return (
    <>
      <ToolButton label={label} active={hidden} onClick={toggle}>
        {hidden && <EyeOff />}
        {!hidden && <Eye />}
      </ToolButton>
      <ToolButton
        label={t("page.hold")}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          peek();
        }}
        onLostPointerCapture={restore}
        onKeyDown={(event) => {
          if (!event.repeat && [" ", "Enter"].includes(event.key)) peek();
        }}
        onKeyUp={(event) => {
          if ([" ", "Enter"].includes(event.key)) restore();
        }}
        onBlur={restore}
      >
        <Scan />
      </ToolButton>
    </>
  );
}

export function BrowserAnnotationTools({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const items = useSlice((s) => s.browserAnnotations);
  const editing = items.some((item) => item.editing);
  const [sending, setSending] = useState(false);
  const { handle, style, drag } = useDock(m);
  const menu = useTabMenu();
  const count = items.length;
  let hint = t("browser.annotationPickerActiveHint");
  if (m.tab?.pickerPaused) hint = t("page.paused");
  const send = t("browser.annotationSendBatch", { count: String(count) });
  function submit() {
    setSending(true);
    void m.dispatch({ kind: "browser.submitAnnotationsBatch" }).finally(() => setSending(false));
  }
  return (
    <div
      className="relative z-30 flex h-12 shrink-0 items-center justify-center px-1"
      data-bottom={m.bottom}
      style={{ order: Number(m.bottom) }}
    >
      <ExitPrompt m={m} />
      {drag && <div ref={menu.ref} className="absolute inset-0" />}
      <div
        data-testid="solir-browser-annotation-tray"
        role="toolbar"
        aria-label={t("browser.annotationTrayTitle")}
        style={style}
        className="flex max-w-full items-center h-8 gap-1.5 rounded-xl bg-popover/90 px-1 text-[13px] text-popover-foreground shadow-lg ring-[0.5px] ring-border backdrop-blur-sm"
      >
        <ToolButton
          label={t("page.move")}
          title={t("page.moveHelp")}
          {...handle}
          className="w-5 cursor-grab touch-none active:cursor-grabbing"
        >
          <GripVertical />
        </ToolButton>
        <span className="flex shrink-0 items-center gap-1.5 px-1 text-[13px]" title={hint}>
          <MessageSquarePlus size={14} />
          <span className="@max-[400px]:hidden">{t("browser.annotationTrayTitle")}</span>
          {count > 0 && " · " + count}
        </span>
        <output className="mx-1 min-w-0 truncate text-[11px] text-muted-foreground @max-[560px]:hidden">
          {hint}
        </output>
        <Visibility m={m} />
        {count > 0 && (
          <>
            <ToolButton
              disabled={sending}
              label={t("page.discard")}
              onClick={() => m.confirm("notes")}
            >
              <Trash2 />
            </ToolButton>
            <ToolButton
              disabled={sending || editing}
              label={send}
              onClick={submit}
              className="rounded-full bg-foreground text-background hover:bg-foreground/80 hover:text-background"
            >
              <ArrowUp />
            </ToolButton>
          </>
        )}
        <ToolButton label={t("browser.annotationExit")} onClick={m.annotate}>
          <X />
        </ToolButton>
      </div>
    </div>
  );
}

function ExitPrompt({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const request = useSlice((s) => s.browserAnnotationExit);
  const menu = useTabMenu();
  const keep = () =>
    void m.dispatch({ kind: "browser.setAnnotationMode", enabled: true, tabId: m.tab?.tabId });
  if (!request) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) keep();
      }}
    >
      <DialogContent {...menu} className="max-w-sm" showClose={false}>
        <DialogTitle className="text-sm">{t("page.exitTitle")}</DialogTitle>
        <DialogDescription>{t("page.pendingNotes")}</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={keep}>
            {t("page.keep")}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => void m.dispatch({ kind: "browser.clearAnnotations" })}
          >
            {t("page.discardExit")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
