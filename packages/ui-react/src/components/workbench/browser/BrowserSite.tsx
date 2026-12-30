import { useProfileCopy } from "./BrowserProfileMenu";
import { useState } from "react";
import { webScheme, bookmarkUrl } from "@solir/stave";
import {
  Copy,
  ExternalLink,
  LockKeyhole,
  Shield,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import { useI18n } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { ToolButton } from "../../ui/ToolChrome";
import { useTabMenu } from "../../ui/useTabMenu";
import type { BrowserSurface } from "./useBrowserSurface";

const hover =
  "opacity-0 group-hover/address:opacity-100 group-focus-within/address:opacity-100 data-[state=open]:opacity-100";

function Connection({ site, tab }: { site: URL; tab: NonNullable<BrowserSurface["tab"]> }) {
  const { t } = useI18n();
  if (tab.failure?.reason === "certificate")
    return (
      <div className="flex items-center gap-2 text-destructive">
        <TriangleAlert className="size-3.5" />
        {t("page.insecure")}
      </div>
    );
  if (tab.failure || tab.isLoading || tab.suspended) return null;
  if (site.protocol === webScheme.http)
    return (
      <div className="flex items-center gap-2">
        <TriangleAlert className="size-3.5" />
        {t("page.insecureProtocol")}
      </div>
    );
  return (
    <div className="flex items-center gap-2">
      <LockKeyhole className="size-3.5" />
      {t("page.encryptedProtocol")}
    </div>
  );
}

function siteLabel(t: ReturnType<typeof useI18n>["t"], warning: boolean, preview: boolean) {
  if (warning) return t("page.insecure");
  if (preview) return t("browser.siteInfoPreview");
  return t("page.siteInfo");
}

function SiteTrigger({ tab }: { tab: BrowserSurface["tab"] }) {
  const { t } = useI18n();
  const warning = tab.failure?.reason === "certificate";
  const preview = tab.mode === "sandbox_preview";
  const standard = !(preview || warning);
  const label = siteLabel(t, warning, preview);
  return (
    <PopoverTrigger asChild>
      <ToolButton
        label={label}
        className={cn(
          standard && hover,
          preview && "w-auto gap-1 bg-secondary/80 px-1.5",
          warning && "w-auto px-1.5 text-destructive hover:text-destructive"
        )}
      >
        {warning && (
          <>
            <TriangleAlert />
            <span className="@max-[540px]:hidden">{t("page.insecure")}</span>
          </>
        )}
        {preview && <PrivateBadge />}
        {standard && <SlidersHorizontal />}
      </ToolButton>
    </PopoverTrigger>
  );
}

function PrivateBadge() {
  const { t } = useI18n();
  return (
    <span
      data-testid="solir-browser-preview-badge"
      className="inline-flex items-center gap-1 text-[11px] font-medium"
    >
      <Shield />
      <span className="@max-[480px]:hidden">{t("browser.modePreviewBadge")}</span>
    </span>
  );
}

export function BrowserSite({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const menu = useTabMenu();
  const [open, change] = useState(false);
  const tab = m.tab;
  const copy = useProfileCopy(m);
  const address = bookmarkUrl(tab.url);
  if (!address) return null;
  const site = new URL(address);
  let mode = t("browser.modeUser");
  if (tab.mode === "sandbox_preview") mode = t("browser.modePreview");
  return (
    <Popover open={open} onOpenChange={change}>
      <SiteTrigger tab={tab} />
      <PopoverContent
        {...menu}
        aria-label={t("page.siteInfo")}
        align="start"
        collisionPadding={8}
        className="grid gap-2.5 p-3 text-xs"
      >
        <div className="flex min-w-0 items-center justify-between gap-1">
          <span className="min-w-0 break-all font-medium text-foreground" dir="ltr">
            {site.origin}
          </span>
          <ToolButton
            label={t("page.copy")}
            onClick={() => {
              m.copy(tab.url);
              change(false);
            }}
          >
            <Copy />
          </ToolButton>
        </div>
        <Connection site={site} tab={tab} />
        <div className="flex items-center gap-2">
          <Shield className="size-3.5" />
          {mode}
        </div>
        <ToolButton
          label={copy.label}
          className="w-full justify-start gap-2 px-1 text-foreground"
          onClick={() => {
            change(false);
            copy.open();
          }}
        >
          <Copy />
          {copy.label}
        </ToolButton>
        <SiteSettings m={m} close={() => change(false)} />
        {m.documentUrl && (
          <ToolButton
            label={t("page.external")}
            className="w-full justify-start gap-2 px-1 text-foreground"
            onClick={() => {
              m.documentAction("openExternal");
              change(false);
            }}
          >
            <ExternalLink />
            {t("page.external")}
          </ToolButton>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function BrowserExternal({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  if (!m.documentUrl) return null;
  return (
    <ToolButton
      label={t("page.external")}
      className={cn(hover, "@max-[416px]:hidden")}
      onClick={() => m.documentAction("openExternal")}
    >
      <ExternalLink />
    </ToolButton>
  );
}

function SiteSettings({ m, close }: { m: BrowserSurface; close: () => void }) {
  const { t } = useI18n();
  if (!m.controls.allowed)
    return (
      <p className="border-t border-border pt-2.5 leading-relaxed text-muted-foreground">
        {t("page.restrictedSite")}
      </p>
    );
  return (
    <button
      type="button"
      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-start hover:bg-accent"
      onClick={() => {
        close();
        m.panelView("sites");
      }}
    >
      <SlidersHorizontal size={14} />
      {t("webHost.sites")}
    </button>
  );
}
