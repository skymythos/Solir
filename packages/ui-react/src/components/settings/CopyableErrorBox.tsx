import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

function resolveCopyLabel(copied: boolean, t: TranslateFn): string {
  if (copied) return t("stream.copied");
  return t("stream.copy");
}

export function CopyableErrorBox(props: {
  readonly error: string;
  readonly testId?: string;
  readonly copyTestId?: string;
  readonly className?: string;
  readonly textClassName?: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void dispatch({ kind: "ui.copyText", text: props.error });
    setCopied(true);
  };

  return (
    <div
      className={cn(
        "flex items-start justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-2.5 py-2",
        props.className
      )}
    >
      <div
        data-testid={props.testId}
        className={cn(
          "min-w-0 flex-1 select-text whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-destructive",
          props.textClassName
        )}
      >
        {props.error}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={resolveCopyLabel(copied, t)}
        title={resolveCopyLabel(copied, t)}
        data-testid={props.copyTestId}
        className="h-6 shrink-0 gap-1 px-1.5 text-[11px] text-destructive/85 hover:bg-destructive/10 hover:text-destructive"
        onClick={handleCopy}
        onMouseLeave={() => setCopied(false)}
      >
        {copied && <Check className="size-3" />}
        {!copied && <Copy className="size-3" />}
      </Button>
    </div>
  );
}
