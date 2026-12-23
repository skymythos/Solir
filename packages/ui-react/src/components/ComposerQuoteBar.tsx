import { Quote, X } from "lucide-react";
import { messageExcerpt } from "../lib/quoteFormatting";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";

function focusQuotedComposer(node: HTMLDivElement | null) {
  node?.closest("form")?.querySelector("textarea")?.focus({ preventScroll: true });
}

export function ComposerQuoteBar() {
  const { t } = useI18n();
  const quote = useSlice((s) => s.composerQuote);
  const dispatch = useDispatch();

  if (!quote) return null;

  return (
    <div
      key={quote.nonce}
      ref={focusQuotedComposer}
      data-testid="solir-composer-quote-bar"
      className="flex items-start gap-2 rounded-xl border border-border/70 border-l-2 border-l-primary bg-secondary/55 px-2.5 py-1.5 text-xs"
    >
      <Quote className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <span>{t("composer.quotingLabel")}</span>
          <span>·</span>
          <span className="truncate font-mono text-foreground">{quote.sourceLabel}</span>
        </div>
        <p className="line-clamp-2 whitespace-pre-wrap text-[12px] leading-snug text-foreground/85">
          {messageExcerpt(quote.text)}
        </p>
      </div>
      <button
        type="button"
        aria-label={t("composer.clearQuote")}
        onClick={() => void dispatch({ kind: "composer.clearQuote" })}
        className="mt-0.5 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
