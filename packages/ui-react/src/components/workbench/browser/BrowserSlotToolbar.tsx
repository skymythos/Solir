import { BrowserPins } from "./BrowserManagement";
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  MessagesSquare,
  MessageSquarePlus,
  RotateCw,
  Star,
  X,
} from "lucide-react";
import { agentControlledPage } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useSlice } from "../../../primitives/StaveContext";
import { ToolBar, ToolButton } from "../../ui/ToolChrome";
import { ToolFind } from "../../ui/ToolFind";
import { BrowserOmnibox } from "./BrowserOmnibox";
import { BrowserOverflowMenu } from "./BrowserOverflowMenu";
import type { BrowserSurface } from "./useBrowserSurface";

function Navigation({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const { tab } = m;
  let reload = t("browser.reloadAria");
  if (tab?.isLoading) reload = t("page.stop");
  return (
    <div className="flex shrink-0 items-center">
      <ToolButton
        label={t("browser.backAria")}
        disabled={!tab?.canGoBack}
        onClick={() => m.navigate(true)}
      >
        <ArrowLeft />
      </ToolButton>
      <ToolButton
        label={t("browser.forwardAria")}
        disabled={!tab?.canGoForward}
        onClick={() => m.navigate(false)}
      >
        <ArrowRight />
      </ToolButton>
      <ToolButton label={reload} disabled={!tab} onClick={(event) => m.reload(event.shiftKey)}>
        {tab?.isLoading && <X />}
        {!tab?.isLoading && <RotateCw />}
      </ToolButton>
    </div>
  );
}

function Actions({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const notes = useSlice((s) => s.browserAnnotations.length);
  const tab = m.tab;
  if (!tab) return null;
  let label = t("page.bookmark");
  if (m.existing) label = t("page.edit");
  return (
    <>
      <ToolButton
        label={label}
        onClick={m.favorite}
        className="aria-pressed:[&_svg]:fill-current @max-[380px]:hidden"
        active={!!m.existing}
      >
        <Star />
      </ToolButton>
      <ToolButton
        label={t("webHost.float")}
        className="@max-[485px]:hidden"
        active={!!m.options.browserComposer}
        onClick={() => m.adjust({ browserComposer: !m.options.browserComposer })}
      >
        <MessagesSquare />
      </ToolButton>
      {tab.mode === "user" && (
        <ToolButton
          label={t("browser.devToolsAria")}
          disabled={agentControlledPage(tab)}
          data-testid="solir-browser-devtools-btn"
          onClick={() => void m.dispatch({ kind: "browser.toggleDevTools", tabId: tab.tabId })}
        >
          <Code2 />
        </ToolButton>
      )}
      <ToolButton
        label={t("browser.annotateToggleAria")}
        className="relative"
        onClick={m.annotate}
        disabled={tab.webKit === false || tab.suspended || !!tab.failure}
      >
        <MessageSquarePlus />
        {notes > 0 && (
          <span className="absolute -end-0.5 -top-0.5 grid min-h-3.5 min-w-3.5 place-items-center rounded-full bg-blue-500 px-0.5 text-[9px] text-white">
            {notes}
          </span>
        )}
      </ToolButton>
    </>
  );
}

export function BrowserAddressBar({ m }: { m: BrowserSurface }) {
  return (
    <ToolBar className="relative z-30 gap-1">
      <Navigation m={m} />
      <BrowserOmnibox m={m} />
      <div className="flex shrink-0 items-center">
        <BrowserPins m={m} />
        <Actions m={m} />
        <BrowserOverflowMenu m={m} />
      </div>
      {m.tab?.isLoading && (
        <div className="absolute inset-x-0 bottom-0 h-px animate-pulse bg-blue-500" />
      )}
    </ToolBar>
  );
}

export function BrowserFind({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  let message;
  const result = m.tab?.find?.status;
  const ordinal = m.tab?.find?.ordinal;
  if (result === "found" && ordinal) message = ordinal.active + " / " + ordinal.total;
  if (result === "pending") message = t("tool.searching");
  if (result === "miss") message = t("tool.miss");
  if (result === "failed") message = t("tool.findError");
  return (
    <ToolFind
      label={t("tool.findPage")}
      find={m.find}
      message={message}
      className="my-2 me-4 max-w-[calc(100%-32px)] shrink-0 self-end"
      onStep={m.step}
      onClose={() => {
        m.closeFind();
        m.command({ action: "focus" });
      }}
    />
  );
}
