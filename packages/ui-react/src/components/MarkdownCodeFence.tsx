import { WrapText } from "lucide-react";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";
import { lazy, Suspense, useState } from "react";
import { CopyButton } from "./CopyButton";
const HighlightedCodeBody = lazy(() => import("../primitives/CodeTokens"));

export function CodeFenceCard({ lang, code }: { readonly lang: string; readonly code: string }) {
  const { t } = useI18n();
  const [wrap, setWrap] = useState(false);
  return (
    <div className="my-2 w-full min-w-0 max-w-full overflow-hidden rounded-xl bg-foreground/[0.045]">
      <div className="flex items-center justify-between pl-3.5 pr-2 pt-1.5 text-xs text-muted-foreground">
        <span className="font-mono">{lang || "txt"}</span>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-pressed={wrap}
            aria-label={t("stream.wrapCode")}
            title={t("stream.wrapCode")}
            onClick={() => setWrap(!wrap)}
            className="aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground"
          >
            <WrapText />
          </Button>
          <CopyButton content={code} />
        </div>
      </div>
      <pre
        data-wrap={wrap}
        className="data-[wrap=true]:whitespace-pre-wrap data-[wrap=true]:[overflow-wrap:anywhere] solir-thin-scroll w-full max-w-full overflow-x-auto px-3.5 pt-1.5 pb-3.5 font-mono text-[13px] leading-[1.6] text-foreground"
      >
        <Suspense fallback={<code>{code}</code>}>
          <HighlightedCodeBody lang={lang} code={code} />
        </Suspense>
      </pre>
    </div>
  );
}
