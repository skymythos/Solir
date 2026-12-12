import { KeyRound, RefreshCw } from "lucide-react";
import type { ChromeProfileInfo } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

function profileRowClass(selected: boolean): string {
  if (selected) return "border-foreground/50 bg-accent";
  return "border-border bg-background/60 hover:bg-secondary/70";
}

export function ChromeProfileImportPane({
  profiles,
  selectedId,
  onSelect,
  domainFilter,
  busy,
}: {
  profiles: readonly ChromeProfileInfo[];
  selectedId: string;
  onSelect: (id: string) => void;
  domainFilter: string;
  busy: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("browser.cookieTabChrome")}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void dispatch({ kind: "browser.listChromeProfiles" })}
          className="h-6 gap-1 px-2 text-[11px]"
        >
          <RefreshCw className="size-3" />
          <span>{t("browser.cookieRefreshProfiles")}</span>
        </Button>
      </div>

      {profiles.length === 0 && (
        <p className="rounded-xl border border-dashed border-border px-3 py-3 text-[11px] leading-relaxed text-muted-foreground">
          {t("browser.cookieNoProfiles")}
        </p>
      )}

      {profiles.length > 0 && (
        <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              onClick={() => onSelect(profile.id)}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors",
                profileRowClass(profile.id === selectedId)
              )}
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-foreground">{profile.name}</div>
                {profile.email && (
                  <div className="truncate text-[10.5px] text-muted-foreground">
                    {profile.email}
                  </div>
                )}
              </div>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {profile.id}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="flex items-start gap-2 rounded-xl border border-border bg-secondary/50 px-3 py-2 text-[11px] text-muted-foreground">
        <KeyRound className="mt-0.5 size-3.5 shrink-0" />
        <span>{t("browser.cookieKeychainHint")}</span>
      </div>

      <Button
        type="button"
        size="sm"
        disabled={busy || !selectedId}
        onClick={() =>
          void dispatch({
            kind: "browser.importChromeCookies",
            profileId: selectedId,
            domainFilter: domainFilter.trim() || undefined,
          })
        }
        className="w-full"
      >
        {busy && t("browser.cookieImporting")}
        {!busy && t("browser.cookieImportChrome")}
      </Button>
    </div>
  );
}

export function JsonCookieImportPane({
  rawJson,
  onChangeJson,
  domainFilter,
  busy,
}: {
  rawJson: string;
  onChangeJson: (value: string) => void;
  domainFilter: string;
  busy: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <textarea
        rows={6}
        value={rawJson}
        onChange={(e) => onChangeJson(e.target.value)}
        placeholder={t("browser.cookieJsonPlaceholder")}
        className="w-full resize-none rounded-xl border border-input bg-background p-2.5 font-mono text-[11px] text-foreground outline-none focus:border-ring"
      />
      <Button
        type="button"
        size="sm"
        disabled={busy || !rawJson.trim()}
        onClick={() =>
          void dispatch({
            kind: "browser.importJsonCookies",
            rawPayload: rawJson,
            domainFilter: domainFilter.trim() || undefined,
          })
        }
        className="w-full"
      >
        {busy && t("browser.cookieImporting")}
        {!busy && t("browser.cookieImportJson")}
      </Button>
    </div>
  );
}
