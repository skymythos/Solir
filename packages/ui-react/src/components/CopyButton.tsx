import { useState } from "react";
import { Check, Copy, type LucideIcon } from "lucide-react";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";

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
  if (copied) copyLabel = t("stream.copied");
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
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      title={copyLabel}
      aria-label={copyLabel}
      onClick={() => void copy()}
      onMouseLeave={() => setCopied(false)}
      onBlur={() => setCopied(false)}
    >
      {copied && <Check className="text-[var(--ok)]" />}
      {!copied && <Icon />}
    </Button>
  );
}
