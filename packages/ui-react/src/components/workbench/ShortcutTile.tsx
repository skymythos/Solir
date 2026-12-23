import { useI18n } from "../../i18n";

export const gridClass = "grid grid-cols-2 gap-2 @md:grid-cols-4";
export const tileClass =
  "flex min-h-22 w-full min-w-0 cursor-pointer flex-col items-start justify-center gap-3 rounded-2xl bg-secondary px-4 text-left text-[13px] leading-[1.43] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring @md:px-6";

export const iconButton =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function NewBadge() {
  const { t } = useI18n();
  return (
    <span className="size-1.5 shrink-0 rounded-full bg-blue-500">
      <span className="sr-only">{t("workbench.newPlugin")}</span>
    </span>
  );
}
