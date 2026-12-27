import { browserLabels } from "./browserLabels";
import { Download, Puzzle, SlidersHorizontal, X, LoaderCircle } from "lucide-react";
import { useI18n } from "../../../i18n";
import { ToolButton, ToolItem } from "../../ui/ToolChrome";
import { BrowserDownloads, transferring } from "./BrowserDownloads";
import { BrowserPermissions } from "./BrowserPermissions";
import { BrowserExtensions } from "./BrowserExtensions";
import type { BrowserSurface } from "./useBrowserSurface";

const visibleExtensions = 2;

type Props = { m: BrowserSurface };
const views = [
  { id: "downloads", Icon: Download },
  { id: "extensions", Icon: Puzzle },
  { id: "sites", Icon: SlidersHorizontal },
] as const;
export function ManagementItems({ m }: Props) {
  const { t } = useI18n();
  if (!m.controls.allowed) return null;
  return (
    <>
      {views.map(({ id, Icon }) => (
        <ToolItem key={id} icon={<Icon />} run={() => m.panelView(id)}>
          {t(browserLabels[id])}
        </ToolItem>
      ))}
    </>
  );
}
export function BrowserPins({ m }: Props) {
  const { t } = useI18n();
  const { profile, allowed, request, send } = m.controls;
  if (!allowed) return null;
  const pinned = profile?.extensions
    .filter((item) => item.pinned && item.loaded)
    .slice(0, visibleExtensions);
  const jobs = profile?.downloads.filter(transferring) ?? [];
  return (
    <div className="flex items-center" ref={request}>
      {pinned?.map((item) => (
        <ToolButton
          key={item.id}
          className="@max-[540px]:hidden"
          label={t("webHost.run", { name: item.name })}
          onClick={() => send({ kind: "extension", id: item.id, action: "run" })}
        >
          <span className="flex size-4 items-center justify-center rounded border border-current text-[10px] font-semibold">
            {item.name.slice(0, 1).toUpperCase()}
          </span>
        </ToolButton>
      ))}
      {!!profile?.downloads.length && (
        <ToolButton
          className="relative"
          label={t("webHost.downloads")}
          active={m.panel === "downloads"}
          onClick={() => {
            if (m.panel === "downloads") return m.panelView(null);
            m.panelView("downloads");
          }}
        >
          <Download />
          {jobs.length > 0 && (
            <span className="absolute end-1 top-1 size-1.5 rounded-full bg-blue-500" />
          )}
        </ToolButton>
      )}
    </div>
  );
}

export function ProfileNotice({ m }: Props) {
  const { t } = useI18n();
  const { problem, allowed, send } = m.controls;
  if (!allowed || !problem) return null;
  return (
    <div className="flex items-center gap-2 bg-secondary px-3 py-2 text-xs" role="alert">
      <span className="flex-1">{t(browserLabels[problem])}</span>
      <ToolButton label={t("common.close")} onClick={() => send({ kind: "inspect" })}>
        <X />
      </ToolButton>
    </div>
  );
}

export function BrowserManagement({ m }: Props) {
  const { t } = useI18n();
  const { profile, send, allowed } = m.controls;
  const run = (id: string) => {
    m.panelView(null);
    send({ kind: "extension", id, action: "run" });
  };
  return (
    <section className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3 p-4 text-xs">
      <div className="flex items-center gap-1">
        <nav className="flex min-w-0 flex-1 flex-wrap gap-1">
          {views.map(({ id, Icon }) => (
            <button
              key={id}
              type="button"
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 font-medium text-muted-foreground hover:bg-accent aria-pressed:bg-secondary aria-pressed:text-foreground"
              aria-pressed={m.panel === id}
              onClick={() => m.panelView(id)}
            >
              <Icon className="size-3.5" />
              {t(browserLabels[id])}
            </button>
          ))}
        </nav>
        <ToolButton label={t("common.close")} onClick={() => m.panelView(null)}>
          <X />
        </ToolButton>
      </div>
      <ProfileStatus m={m} />
      {allowed && profile && (
        <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto px-1 pb-4">
          {m.panel === "downloads" && <BrowserDownloads profile={profile} send={send} />}
          {m.panel === "extensions" && (
            <BrowserExtensions profile={profile} send={send} run={run} />
          )}
          {m.panel === "sites" && (
            <BrowserPermissions profile={profile} send={send} url={m.tab?.url ?? ""} />
          )}
        </div>
      )}
    </section>
  );
}

function ProfileStatus({ m }: Props) {
  const { t } = useI18n();
  const { profile, send, allowed, problem } = m.controls;
  return (
    <>
      {!allowed && <p className="text-muted-foreground">{t("webHost.unavailable")}</p>}
      {allowed && !profile && !problem && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          {t("webHost.load")}
        </div>
      )}
      {allowed && problem && (
        <button
          type="button"
          className="cursor-pointer self-start underline"
          onClick={() => send({ kind: "inspect" })}
        >
          {t("webHost.retry")}
        </button>
      )}
    </>
  );
}
