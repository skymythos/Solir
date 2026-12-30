import { useId, useRef, type KeyboardEvent, type RefObject } from "react";
import { Globe } from "lucide-react";
import type { BrowserPartitionMode } from "@solir/stave";
import { useI18n, type MessageKey } from "../../../i18n";
import { cn } from "../../../lib/utils";

interface ModeOptionSpec {
  readonly mode: BrowserPartitionMode;
  readonly titleKey: MessageKey;
  readonly descKey: MessageKey;
  readonly next: BrowserPartitionMode;
}

const MODE_OPTIONS: readonly ModeOptionSpec[] = [
  {
    mode: "user",
    titleKey: "browser.modeUser",
    descKey: "browser.modeUserDesc",
    next: "sandbox_preview",
  },
  {
    mode: "sandbox_preview",
    titleKey: "browser.modePreview",
    descKey: "browser.modePreviewDesc",
    next: "user",
  },
];

export function BrowserEmptyState({
  mode,
  onChange,
  onFocusAddress,
}: {
  mode: BrowserPartitionMode;
  onChange: (mode: BrowserPartitionMode) => void;
  onFocusAddress: () => void;
}) {
  const { t } = useI18n();
  const groupName = useId();
  const userRef = useRef<HTMLInputElement | null>(null);
  const previewRef = useRef<HTMLInputElement | null>(null);
  const refs: Readonly<Record<BrowserPartitionMode, RefObject<HTMLInputElement | null>>> = {
    user: userRef,
    sandbox_preview: previewRef,
  };

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>, spec: ModeOptionSpec) {
    if (event.key === "Enter") {
      event.preventDefault();
      onChange(spec.mode);
      onFocusAddress();
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    onChange(spec.next);
    refs[spec.next].current?.focus();
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-background p-6 text-center">
      <Globe className="size-7 text-foreground/25" />
      <div className="space-y-1">
        <div className="text-[13.5px] font-medium text-foreground">{t("browser.emptyTitle")}</div>
        <p className="max-w-sm text-[12px] leading-relaxed text-muted-foreground">
          {t("browser.emptyDesc")}
        </p>
      </div>
      <fieldset className="grid w-full max-w-[460px] grid-cols-1 gap-2.5 border-0 p-0 text-start @min-[440px]:grid-cols-2">
        <legend className="sr-only">{t("browser.modeGroupAria")}</legend>
        {MODE_OPTIONS.map((spec) => {
          const selected = mode === spec.mode;
          return (
            <label
              key={spec.mode}
              className={cn(
                "relative flex cursor-pointer flex-col gap-1.5 rounded-xl border border-border bg-transparent p-3.5 text-start transition-colors hover:border-foreground/25 hover:bg-secondary/45 has-focus-visible:outline-2 has-focus-visible:outline-ring",
                selected &&
                  "border-foreground/55 bg-secondary hover:border-foreground/55 hover:bg-secondary"
              )}
            >
              <input
                ref={refs[spec.mode]}
                type="radio"
                name={groupName}
                value={spec.mode}
                checked={selected}
                onChange={() => onChange(spec.mode)}
                onClick={() => {
                  onChange(spec.mode);
                  onFocusAddress();
                }}
                onKeyDown={(event) => handleKeyDown(event, spec)}
                className="sr-only"
              />
              <span className="flex items-center gap-2 text-[12.5px] font-medium text-foreground">
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-3.5 shrink-0 place-items-center rounded-full border border-muted-foreground/50",
                    selected && "border-foreground bg-foreground"
                  )}
                >
                  {selected && <span className="size-1.5 rounded-full bg-background" />}
                </span>
                <span>{t(spec.titleKey)}</span>
              </span>
              <span className="ps-5.5 text-[11.5px] leading-relaxed text-muted-foreground">
                {t(spec.descKey)}
              </span>
            </label>
          );
        })}
      </fieldset>
    </div>
  );
}
