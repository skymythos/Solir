import { useState } from "react";
import { webScheme, bookmarkUrl, type BrowserPartitionMode } from "@solir/stave";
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

function siteTriggerMeta(
  tab: NonNullable<BrowserSurface["tab"]>,
  t: ReturnType<typeof useI18n>["t"]
) {
  if (tab.failure?.reason === "certificate") {
    return {
      label: t("page.siteInfo"),
      testId: undefined,
      className: "text-destructive hover:text-destructive @min-[540px]:w-[104px]",
      icon: "warning" as const,
    };
  }
  if (tab.mode !== "user") {
    return {
      label: t("browser.siteInfoPreview"),
      testId: "solir-browser-preview-badge",
      className:
        "ms-0.5 bg-secondary/80 text-muted-foreground hover:bg-secondary hover:text-foreground @min-[480px]:h-6 @min-[480px]:w-auto @min-[480px]:px-2",
      icon: "preview" as const,
    };
  }
  return {
    label: t("page.siteInfo"),
    testId: undefined,
    className: hover,
    icon: "standard" as const,
  };
}

function SiteTriggerBody({ icon }: { icon: "warning" | "preview" | "standard" }) {
  const { t } = useI18n();
  if (icon === "warning") {
    return (
      <>
        <TriangleAlert />
        <span className="@max-[540px]:hidden">{t("page.insecure")}</span>
      </>
    );
  }
  if (icon === "preview") {
    return (
      <>
        <Shield />
        <span className="text-[11px] font-medium @max-[480px]:hidden">
          {t("browser.modePreviewBadge")}
        </span>
      </>
    );
  }
  return <SlidersHorizontal />;
}

export function BrowserSite({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const menu = useTabMenu();
  const [open, change] = useState(false);
  const tab = m.tab;
  if (!tab) return null;
  const address = bookmarkUrl(tab.url);
  if (!address) return null;
  const site = new URL(address);
  const trigger = siteTriggerMeta(tab, t);
  let mode = t("browser.modeUser");
  if (tab.mode !== "user") mode = t("browser.modePreview");
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <ToolButton
          label={trigger.label}
          data-testid={trigger.testId}
          className={trigger.className}
        >
          <SiteTriggerBody icon={trigger.icon} />
        </ToolButton>
      </PopoverTrigger>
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
        <SiteSettings m={m} close={() => change(false)} />
        <ModeSwitchAction m={m} tabUrl={tab.url} tabMode={tab.mode} close={() => change(false)} />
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

function ModeSwitchAction({
  m,
  tabUrl,
  tabMode,
  close,
}: {
  m: BrowserSurface;
  tabUrl: string;
  tabMode: BrowserPartitionMode;
  close: () => void;
}) {
  const { t } = useI18n();
  let targetMode: BrowserPartitionMode = "user";
  let targetLabel = t("browser.modeUser");
  if (tabMode === "user") {
    targetMode = "sandbox_preview";
    targetLabel = t("browser.modePreview");
  }
  const label = t("browser.modeSwitchAria", { mode: targetLabel });
  return (
    <ToolButton
      label={label}
      className="w-full justify-start gap-2 px-1 text-foreground"
      onClick={() => {
        close();
        m.open(tabUrl, true, targetMode);
      }}
    >
      <Shield />
      {label}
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
