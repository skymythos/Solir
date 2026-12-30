import { Check, ChevronDown, Globe, Shield } from "lucide-react";
import type { BrowserPartitionMode } from "@solir/stave";
import { useI18n } from "../../../i18n";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import type { BrowserSurface } from "./useBrowserSurface";

const profiles = {
  sandbox_preview: {
    name: "browser.modePreview",
    description: "browser.modePreviewDesc",
    icon: Shield,
  },
  user: { name: "browser.modeUser", description: "browser.modeUserDesc", icon: Globe },
} as const;

export function useProfileCopy(m: BrowserSurface) {
  const { t } = useI18n();
  const other = { user: "sandbox_preview", sandbox_preview: "user" } as const;
  const mode = other[m.mode];
  return {
    label: t("browser.modeSwitchAria", { mode: t(profiles[mode].name) }),
    open: () => m.open(m.tab.url, true, mode),
  };
}

export interface BrowserProfileChoice {
  mode: BrowserPartitionMode;
  onChange: (mode: BrowserPartitionMode) => void;
}

export function BrowserProfileMenu({
  mode,
  onChange,
  focus,
}: BrowserProfileChoice & { focus: () => void }) {
  const { t } = useI18n();
  const current = profiles[mode];
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t(current.name)}
          title={t(current.name)}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <current.icon className="size-3.5" />
          <span className="@max-[440px]:hidden">{t(current.name)}</span>
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        aria-label={t("browser.modeGroupAria")}
        className="w-72 max-w-[calc(100vw-1rem)]"
        onCloseAutoFocus={(event) => {
          if (
            document.activeElement !== document.body &&
            !(event.target instanceof Element && event.target.contains(document.activeElement))
          )
            return;
          event.preventDefault();
          focus();
        }}
      >
        {(["sandbox_preview", "user"] as const).map((value) => {
          const profile = profiles[value];
          return (
            <DropdownMenuItem
              key={value}
              role="menuitemradio"
              aria-checked={mode === value}
              className="items-start py-2"
              onSelect={() => onChange(value)}
            >
              <profile.icon className="mt-0.5 size-4 shrink-0" />
              <span className="flex flex-1 flex-col gap-1">
                <span className="font-medium">{t(profile.name)}</span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {t(profile.description)}
                </span>
              </span>
              {mode === value && <Check className="mt-0.5 size-4 shrink-0" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
