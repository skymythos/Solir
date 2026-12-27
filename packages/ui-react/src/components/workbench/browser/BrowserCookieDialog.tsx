import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useI18n } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog";

function CookieControls() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busy = useSlice((s) => s.browserCookieBusy);
  const [domainFilter, setDomainFilter] = useState("");
  const [rawPayload, setRawPayload] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  if (confirmClear) {
    return (
      <>
        <DialogDescription>{t("browser.cookieClearConfirm")}</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmClear(false)}>
            {t("window.cancel")}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => void dispatch({ kind: "browser.clearCookies" })}
          >
            {t("browser.cookieClearButton")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <DialogDescription>{t("browser.cookieDialogDesc")}</DialogDescription>
      <textarea
        rows={6}
        value={rawPayload}
        autoComplete="off"
        spellCheck={false}
        aria-label={t("browser.cookieJsonPlaceholder")}
        onChange={(e) => setRawPayload(e.target.value)}
        placeholder={t("browser.cookieJsonPlaceholder")}
        className="w-full resize-none rounded-lg border border-input bg-background p-2.5 font-mono text-xs outline-none focus:border-ring"
      />
      <label className="grid gap-1 text-xs text-muted-foreground">
        {t("browser.cookieDomainFilterLabel")}
        <input
          value={domainFilter}
          onChange={(e) => setDomainFilter(e.target.value)}
          placeholder={t("browser.cookieDomainFilterPlaceholder")}
          className="h-8 rounded-lg border border-input bg-background px-2.5 text-foreground outline-none focus:border-ring"
        />
      </label>
      <div className="flex items-center justify-between">
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={busy}
          aria-label={t("browser.cookieClearButton")}
          title={t("browser.cookieClearButton")}
          onClick={() => setConfirmClear(true)}
        >
          <Trash2 className="size-3.5" />
        </Button>
        <Button
          size="sm"
          disabled={busy || !rawPayload.trim()}
          onClick={() =>
            void dispatch({
              kind: "browser.importJsonCookies",
              rawPayload,
              domainFilter: domainFilter.trim() || undefined,
            })
          }
        >
          {busy && t("browser.cookieImporting")}
          {!busy && t("browser.cookieImportJson")}
        </Button>
      </div>
    </>
  );
}

export function BrowserCookieDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.browserCookieDialogOpen);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => void dispatch({ kind: "browser.setCookieDialogOpen", open: next })}
    >
      <DialogContent data-testid="solir-browser-cookie-dialog" className="max-w-md">
        <DialogTitle className="text-sm">{t("browser.cookieDialogTitle")}</DialogTitle>
        <CookieControls />
      </DialogContent>
    </Dialog>
  );
}
