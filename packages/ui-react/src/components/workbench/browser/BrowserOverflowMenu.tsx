import { ManagementItems } from "./BrowserManagement";
import {
  MessagesSquare,
  Bookmark,
  BookMarked,
  PanelTop,
  Eraser,
  X,
  Camera,
  Copy,
  Cookie,
  History,
  Minus,
  Plus,
  Printer,
  RotateCw,
  Search,
  Shield,
  Smartphone,
  Volume2,
  VolumeX,
} from "lucide-react";
import { browserLimits, agentControlledPage } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useDispatch } from "../../../primitives/StaveContext";
import { DropdownMenuSeparator } from "../../ui/dropdown-menu";
import { ToolButton, ToolItem, ToolMenu } from "../../ui/ToolChrome";
import { DevicePreferences } from "./DeviceToolbar";
import type { BrowserSurface } from "./useBrowserSurface";

function Zoom({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const zoom = m.tab?.zoom ?? 1;
  return (
    <div className="flex h-8 items-center gap-1 px-1 text-xs">
      <span className="me-auto ps-1">{t("page.zoom")}</span>
      <ToolButton
        label={t("viewer.zoomOut")}
        onClick={() => m.zoom(-0.1)}
        disabled={zoom <= browserLimits.minimumZoom}
      >
        <Minus />
      </ToolButton>
      <ToolButton className="w-12 tabular-nums" label={t("page.reset")} onClick={() => m.zoom()}>
        {Math.round(100 * zoom)}%
      </ToolButton>
      <ToolButton
        label={t("viewer.zoomIn")}
        onClick={() => m.zoom(0.1)}
        disabled={zoom >= browserLimits.maximumZoom}
      >
        <Plus />
      </ToolButton>
    </div>
  );
}

function PageActions({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const tab = m.tab;
  if (!tab) return null;
  let media = t("page.pause"),
    icon = <VolumeX />;
  if (tab.mediaPaused) {
    media = t("page.resume");
    icon = <Volume2 />;
  }
  function toggle() {
    if (tab?.mediaPaused) return m.command({ action: "resumeMedia" });
    m.command({ action: "pauseMedia" });
  }
  return (
    <>
      <Zoom m={m} />
      <ToolItem
        icon={<MessagesSquare />}
        run={() => m.adjust({ browserComposer: !m.options.browserComposer })}
      >
        {m.options.browserComposer && t("webHost.hideComposer")}
        {!m.options.browserComposer && t("webHost.showComposer")}
      </ToolItem>
      <DropdownMenuSeparator />
      {tab.webKit !== false && (
        <ToolItem icon={<Search />} shortcut="⌘F" run={m.showFind}>
          {t("tool.findPage")}
        </ToolItem>
      )}
      <ToolItem icon={<Copy />} run={() => m.copy(tab.url)}>
        {t("page.copy")}
      </ToolItem>
      {tab.webKit && (
        <>
          <ToolItem
            disabled={agentControlledPage(tab)}
            icon={<Camera />}
            run={() => m.command({ action: "copyScreenshot" })}
          >
            {t("page.capture")}
          </ToolItem>
          {tab.mode === "user" && (
            <ToolItem
              icon={<Printer />}
              shortcut="⌘P"
              disabled={!m.documentUrl}
              run={() => m.documentAction("print")}
            >
              {t("page.print")}
            </ToolItem>
          )}
          <ToolItem icon={icon} run={toggle}>
            {media}
          </ToolItem>
        </>
      )}
      <ToolItem icon={<Smartphone />} checked={m.device.enabled} run={m.toggleDevice}>
        {t("page.device")}
      </ToolItem>
      <DevicePreferences m={m} />
      <ToolItem icon={<RotateCw />} shortcut="⇧⌘R" run={() => m.reload(true)}>
        {t("page.origin")}
      </ToolItem>
      <DropdownMenuSeparator />
    </>
  );
}

function ProfileItems({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const tab = m.tab;
  if (!tab) return null;
  let label = t("browser.modeUser");
  let mode: BrowserSurface["mode"] = "user";
  if (tab.mode === "user") {
    label = t("browser.modePreview");
    mode = "sandbox_preview";
  }
  return (
    <>
      <DropdownMenuSeparator />
      {tab.mode === "user" && (
        <>
          <ToolItem
            disabled={agentControlledPage(tab)}
            icon={<Cookie />}
            run={() => void dispatch({ kind: "browser.setCookieDialogOpen", open: true })}
          >
            {t("browser.cookiesButtonAria")}
          </ToolItem>
          {tab.webKit && (
            <ToolItem
              icon={<Eraser />}
              disabled={agentControlledPage(tab)}
              run={() => m.confirm("cache")}
            >
              {t("page.clearCache")}
            </ToolItem>
          )}
        </>
      )}
      <ToolItem icon={<Shield />} run={() => m.open(tab.url, true, mode)}>
        {t("browser.modeSwitchAria", { mode: label })}
      </ToolItem>
      <DropdownMenuSeparator />
      <ToolItem
        icon={<X />}
        run={() => void dispatch({ kind: "browser.closeTab", tabId: tab.tabId })}
      >
        {t("browser.closeTabAria")}
      </ToolItem>
    </>
  );
}

export function BrowserOverflowMenu({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  return (
    <ToolMenu label={t("browser.moreActionsAria")}>
      <PageActions m={m} />
      {m.tab && (
        <ToolItem icon={<Bookmark />} run={m.favorite} shortcut="⌘D">
          {t("page.bookmark")}
        </ToolItem>
      )}
      <ToolItem
        icon={<PanelTop />}
        checked={m.library.bar}
        run={() => m.apply({ action: "bar", enabled: !m.library.bar })}
      >
        {t("page.showBar")}
      </ToolItem>
      <ToolItem
        icon={<BookMarked />}
        run={() => {
          m.panelView("bookmarks");
          m.openFolder();
        }}
      >
        {t("page.manager")}
      </ToolItem>
      <ToolItem icon={<History />} run={() => m.panelView("history")}>
        {t("page.history")}
      </ToolItem>
      <ManagementItems m={m} />
      <ProfileItems m={m} />
    </ToolMenu>
  );
}
