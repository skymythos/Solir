import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { SYNTAX_TONE_CLASSES, tokenizeCodeLine } from "../lib/syntaxHighlight";

function HighlightedCodeBody({ lang, code }: { readonly lang: string; readonly code: string }) {
  const lines = code.split("\n");
  return (
    <code>
      {lines.map((line, lineIdx) => {
        const tokens = tokenizeCodeLine(line, lang);
        const needsBreak = lineIdx < lines.length - 1;
        return (
          <span key={lineIdx}>
            {tokens.map((tok, tokIdx) => (
              <span key={tokIdx} className={SYNTAX_TONE_CLASSES[tok.tone]}>
                {tok.text}
              </span>
            ))}
            {needsBreak && "\n"}
          </span>
        );
      })}
    </code>
  );
}

export function CodeFenceCard({ lang, code }: { readonly lang: string; readonly code: string }) {
  const { t } = useTranslation("web");
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
  };

  let copyLabel = t("stream.copy");
  if (copied) copyLabel = t("stream.copied");

  return (
    <div className="my-2 w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border bg-secondary/75">
      <div className="flex items-center justify-between border-b border-border/80 bg-secondary/90 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="font-mono">{lang || "txt"}</span>
        <button
          type="button"
          onClick={handleCopy}
          onMouseLeave={() => setCopied(false)}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 hover:bg-card hover:text-foreground"
        >
          {copied && <Check className="size-3 text-[var(--ok)]" />}
          {!copied && <Copy className="size-3" />}
          <span>{copyLabel}</span>
        </button>
      </div>
      <pre className="solir-thin-scroll w-full max-w-full overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-foreground">
        <HighlightedCodeBody lang={lang} code={code} />
      </pre>
    </div>
  );
}
