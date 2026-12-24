import { browserLabels } from "./browserLabels";
import { useState } from "react";
import { FolderOpen, Pause, Play, X, Search, FileDown } from "lucide-react";
import type { DownloadItem } from "@solir/native-spec";
import { useI18n } from "../../i18n";
import { ToolButton } from "./ToolChrome";
import type { WebControls } from "./useWebProfile";

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}
export function transferring(item: DownloadItem) {
  return ["choosing", "running", "paused"].includes(item.status);
}
type Row = Pick<WebControls, "send"> & { item: DownloadItem };
function DownloadControls({ item, send }: Row) {
  const { t } = useI18n();
  const run = (action: "pause" | "resume" | "cancel" | "remove" | "reveal") =>
    send({ kind: "transfer", id: item.id, action });
  if (!transferring(item))
    return (
      <>
        {item.status === "complete" && (
          <ToolButton label={t("webHost.reveal")} onClick={() => run("reveal")}>
            <FolderOpen />
          </ToolButton>
        )}
        <ToolButton label={t("webHost.remove")} onClick={() => run("remove")}>
          <X />
        </ToolButton>
      </>
    );
  return (
    <>
      {item.pausable && item.status === "running" && (
        <ToolButton label={t("webHost.pause")} onClick={() => run("pause")}>
          <Pause />
        </ToolButton>
      )}
      {item.status === "paused" && (
        <ToolButton label={t("webHost.resume")} onClick={() => run("resume")}>
          <Play />
        </ToolButton>
      )}
      <ToolButton label={t("webHost.cancel")} onClick={() => run("cancel")}>
        <X />
      </ToolButton>
    </>
  );
}
function Download({ item, send }: Row) {
  const { t, locale } = useI18n();
  let amount = size(item.received);
  if (item.total > 0 && item.status !== "complete") amount += " / " + size(item.total);
  return (
    <article className="flex items-center gap-2 border-b border-border/65 py-3">
      <FileDown className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-[13px] font-medium" title={item.name}>
          {item.name}
        </h4>
        <p
          className="truncate text-[11px] text-muted-foreground"
          title={new Date(item.time).toLocaleString(locale)}
        >
          {t(browserLabels[item.status])} · {amount} · {item.site}
        </p>
        {transferring(item) && (
          <progress
            aria-label={item.name}
            value={(item.total > 0 && item.received) || undefined}
            max={item.total || 1}
            className="mt-1 block h-1 w-full accent-primary"
          />
        )}
      </div>
      <DownloadControls item={item} send={send} />
    </article>
  );
}
export function BrowserDownloads({ profile, send }: WebControls) {
  const { t } = useI18n();
  const [query, filter] = useState("");
  const items = profile.downloads.filter((d) =>
    (d.name + " " + d.site).toLowerCase().includes(query.toLowerCase())
  );
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-medium">{t("webHost.folder")}</h3>
        <div className="mt-2 flex items-center gap-2 rounded-lg border border-border p-1.5">
          <ToolButton
            label={t("webHost.revealFolder")}
            onClick={() => send({ kind: "revealDirectory" })}
          >
            <FolderOpen />
          </ToolButton>
          <span className="min-w-0 flex-1 truncate" title={profile.directory} dir="auto">
            {profile.directory}
          </span>
          <button
            type="button"
            className="cursor-pointer rounded-md bg-secondary px-2 py-1.5 hover:bg-accent"
            onClick={() => send({ kind: "chooseDirectory" })}
          >
            {t("webHost.change")}
          </button>
        </div>
      </div>
      <div>
        <label className="flex cursor-pointer items-center justify-between gap-3">
          <span>{t("webHost.prompt")}</span>
          <input
            type="checkbox"
            role="switch"
            aria-checked={profile.askLocation}
            checked={profile.askLocation}
            className="size-4 accent-primary"
            onChange={(e) => send({ kind: "askLocation", enabled: e.currentTarget.checked })}
          />
        </label>
        <p className="mt-1 text-[11px] text-muted-foreground">{t("webHost.promptNote")}</p>
      </div>
      <section className="border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium">{t("webHost.history")}</h3>
          <button
            type="button"
            className="cursor-pointer text-muted-foreground hover:underline disabled:opacity-40"
            disabled={!profile.downloads.some((d) => !transferring(d))}
            onClick={() => send({ kind: "clearFinished" })}
          >
            {t("webHost.clear")}
          </button>
        </div>
        <p className="mb-3 mt-1 text-[11px] text-muted-foreground">{t("webHost.clearNote")}</p>
        <label className="flex items-center gap-2 rounded-lg bg-secondary px-2">
          <Search size={14} />
          <input
            className="h-8 flex-1 outline-none"
            placeholder={t("webHost.filter")}
            aria-label={t("webHost.filter")}
            value={query}
            onChange={(e) => filter(e.currentTarget.value)}
          />
        </label>
        {items.map((item) => (
          <Download key={item.id} item={item} send={send} />
        ))}
        {!items.length && (
          <p className="py-10 text-center text-muted-foreground">
            {(query && t("tool.miss")) || t("webHost.emptyDownloads")}
          </p>
        )}
      </section>
    </div>
  );
}
