import { useCallback, useState, type RefObject } from "react";
import { Quote } from "lucide-react";
import { useI18n } from "../i18n";
import { buildQuoteExcerpt } from "../lib/quoteFormatting";
import { useDispatch } from "../primitives/StaveContext";

const minimumQuoteChars = 2;
const verticalInset = 12;
const horizontalInset = 16;

interface SelectionTarget {
  readonly top: number;
  readonly left: number;
  readonly blockId: string;
  readonly role: "user" | "assistant";
  readonly sourceLabel: string;
  readonly text: string;
}

function findBlockHost(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node instanceof HTMLElement) {
    return node.closest<HTMLElement>('[data-block-id][data-block-kind="text"]');
  }
  return (
    node.parentElement?.closest<HTMLElement>('[data-block-id][data-block-kind="text"]') ?? null
  );
}

function resolveQuoteRole(rawRole: string | undefined): "user" | "assistant" {
  if (rawRole === "user") return "user";
  return "assistant";
}

function findSelectedBlock(
  container: HTMLDivElement | null,
  sel: Selection
): { readonly host: HTMLElement; readonly text: string } | null {
  if (!container || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (text.length < minimumQuoteChars) return null;
  const anchorHost = findBlockHost(sel.anchorNode);
  const focusHost = findBlockHost(sel.focusNode);
  if (!anchorHost || anchorHost !== focusHost || !container.contains(anchorHost)) return null;
  return { host: anchorHost, text };
}

function readSelectionTarget(container: HTMLDivElement | null): SelectionTarget | null {
  const sel = window.getSelection();
  if (!sel) return null;
  const match = findSelectedBlock(container, sel);
  if (!match) return null;
  const blockId = match.host.dataset.blockId ?? "";
  if (!blockId) return null;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    top: Math.max(verticalInset, rect.top - 40),
    left: Math.min(
      Math.max(horizontalInset, rect.left + rect.width / 2),
      window.innerWidth - horizontalInset
    ),
    blockId,
    role: resolveQuoteRole(match.host.dataset.blockRole),
    sourceLabel: match.host.dataset.blockSource ?? "Solir",
    text: buildQuoteExcerpt(match.text),
  };
}

export function SelectionQuotePopover({
  containerRef,
}: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [target, setTarget] = useState<SelectionTarget | null>(null);

  const attachListeners = useCallback(
    (host: HTMLDivElement | null) => {
      if (!host) return;
      const refresh = () => {
        setTarget(readSelectionTarget(containerRef.current));
      };
      const handleKey = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          setTarget(null);
          return;
        }
        refresh();
      };
      const hide = () => setTarget(null);
      document.addEventListener("mouseup", refresh);
      document.addEventListener("keyup", handleKey);
      const viewport = containerRef.current;
      viewport?.addEventListener("scroll", hide, true);
      return () => {
        document.removeEventListener("mouseup", refresh);
        document.removeEventListener("keyup", handleKey);
        viewport?.removeEventListener("scroll", hide, true);
      };
    },
    [containerRef]
  );

  const handleQuote = () => {
    if (!target) return;
    void dispatch({
      kind: "composer.setQuote",
      blockId: target.blockId,
      role: target.role,
      sourceLabel: target.sourceLabel,
      text: target.text,
    });
    window.getSelection()?.removeAllRanges();
    setTarget(null);
  };

  return (
    <div ref={attachListeners} className="contents">
      {target && (
        <div style={{ top: target.top, left: target.left }} className="fixed z-50 -translate-x-1/2">
          <button
            type="button"
            data-testid="solir-selection-quote-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleQuote}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card/95 px-3 py-1 text-xs font-medium text-foreground shadow-lg backdrop-blur-md transition-colors hover:border-primary/60 hover:bg-accent"
          >
            <Quote className="size-3 text-primary" aria-hidden="true" />
            <span>{t("stream.quoteSelection")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
