import { useState } from "react";
import { Check, Copy, type LucideIcon } from "lucide-react";
import { useI18n } from "../../i18n";
import { TooltipIconButton } from "./tooltip";

export function CopyButton({
  content,
  label,
  icon: Icon = Copy,
}: {
  readonly content: string;
  readonly label?: string;
  readonly icon?: LucideIcon;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  let copyLabel = label ?? t("stream.copy");
  let tooltipOpen: boolean | undefined;
  if (copied) {
    copyLabel = t("stream.copied");
    tooltipOpen = true;
  }
  const copy = async () => {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <TooltipIconButton
      label={copyLabel}
      tooltipOpen={tooltipOpen}
      onTooltipOpenChange={(next) => {
        if (!next) setCopied(false);
      }}
      onClick={() => void copy()}
      onMouseLeave={() => setCopied(false)}
      onBlur={() => setCopied(false)}
    >
      {copied && <Check className="text-[var(--ok)]" />}
      {!copied && <Icon />}
    </TooltipIconButton>
  );
}
