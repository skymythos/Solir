import { useState } from "react";
import { Cookie, Trash2, X } from "lucide-react";
import type { ChromeProfileInfo } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ChromeProfileImportPane, JsonCookieImportPane } from "./BrowserCookiePanes";

type CookieImportTab = "chrome" | "json";

function tabButtonClass(active: boolean): string {
  if (active) return "bg-card text-foreground shadow-xs border-border";
  return "border-transparent text-muted-foreground hover:text-foreground";
}

function resolveSelectedProfileId(
  profiles: readonly ChromeProfileInfo[],
  chosenId: string
): string {
  if (chosenId && profiles.some((p) => p.id === chosenId)) return chosenId;
  return profiles[0]?.id ?? "";
}

function CookieDialogHeader({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Cookie className="size-4" />
          <span>{t("browser.cookieDialogTitle")}</span>
        </div>
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          {t("browser.cookieDialogDesc")}
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("browser.cookieCloseAria")}
        onClick={onClose}
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}

function CookieDialogTabs({
  tab,
  onChange,
}: {
  tab: CookieImportTab;
  onChange: (next: CookieImportTab) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-2 gap-1 rounded-xl bg-secondary/70 p-1">
      <button
        type="button"
        onClick={() => onChange("chrome")}
        className={cn(
          "cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
          tabButtonClass(tab === "chrome")
        )}
      >
        {t("browser.cookieTabChrome")}
      </button>
      <button
        type="button"
        onClick={() => onChange("json")}
        className={cn(
          "cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
          tabButtonClass(tab === "json")
        )}
      >
        {t("browser.cookieTabJson")}
      </button>
    </div>
  );
}

export function BrowserCookieDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.browserCookieDialogOpen);
  const profiles = useSlice((s) => s.chromeProfiles);
  const busy = useSlice((s) => s.browserCookieBusy);
  const [tab, setTab] = useState<CookieImportTab>("chrome");
  const [chosenProfileId, setChosenProfileId] = useState("");
  const [domainFilter, setDomainFilter] = useState("");
  const [rawJson, setRawJson] = useState("");

  if (!open) return null;

  const selectedProfileId = resolveSelectedProfileId(profiles, chosenProfileId);
  const closeDialog = () => void dispatch({ kind: "browser.setCookieDialogOpen", open: false });

  return (
    <div
      data-testid="solir-browser-cookie-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
    >
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-5 text-foreground shadow-xl">
        <CookieDialogHeader onClose={closeDialog} />
        <CookieDialogTabs tab={tab} onChange={setTab} />
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("browser.cookieDomainFilterLabel")}
          </span>
          <input
            type="text"
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            placeholder={t("browser.cookieDomainFilterPlaceholder")}
            className="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-[11.5px] text-foreground outline-none focus:border-ring"
          />
        </label>
        {tab === "chrome" && (
          <ChromeProfileImportPane
            profiles={profiles}
            selectedId={selectedProfileId}
            onSelect={setChosenProfileId}
            domainFilter={domainFilter}
            busy={busy}
          />
        )}
        {tab === "json" && (
          <JsonCookieImportPane
            rawJson={rawJson}
            onChangeJson={setRawJson}
            domainFilter={domainFilter}
            busy={busy}
          />
        )}
        <div className="flex items-center justify-between border-t border-border pt-3">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void dispatch({ kind: "browser.clearCookies" })}
            className="gap-1.5 text-[11.5px] text-destructive hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
            <span>{t("browser.cookieClearButton")}</span>
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={closeDialog}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    </div>
  );
}
