import { browserLabels } from "./browserLabels";
import { useState } from "react";
import { ChevronDown, Globe, Plus, Trash2 } from "lucide-react";
import { SITE_PERMISSIONS, SITE_DECISIONS, parseSite } from "@solir/stave";
import type { SitePermission } from "@solir/native-spec";
import { useI18n } from "../../../i18n";
import { ToolButton } from "../../ui/ToolChrome";
import type { WebControls } from "./useWebProfile";

type Access = WebControls & { origin: string };
function Permission({
  profile,
  origin,
  permission,
  send,
}: Access & { permission: SitePermission }) {
  const { t } = useI18n();
  const base = profile.defaults[permission];
  const value = profile.sites[origin]?.[permission] ?? "inherit";
  function change(selected: string) {
    if (selected === "inherit")
      return send({ kind: "setPermission", origin, value: selected, permission });
    const choice = SITE_DECISIONS.find((d) => d === selected);
    if (choice) send({ kind: "setPermission", origin, value: choice, permission });
  }
  return (
    <label className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1">
      <span className="text-muted-foreground">{t(browserLabels[permission])}</span>
      <select
        aria-label={t(browserLabels[permission])}
        className="h-7 max-w-full cursor-pointer rounded-md bg-secondary px-1.5 outline-ring"
        value={(origin && value) || base}
        onChange={(e) => change(e.currentTarget.value)}
      >
        {origin && (
          <option value="inherit">
            {t("webHost.inherit")} · {t(browserLabels[base])}
          </option>
        )}
        {SITE_DECISIONS.map((choice) => (
          <option key={choice} value={choice}>
            {t(browserLabels[choice])}
          </option>
        ))}
      </select>
    </label>
  );
}
function Site({
  current,
  expanded,
  remove,
  ...props
}: Access & { current?: boolean; expanded?: boolean; remove?: () => void }) {
  const { t } = useI18n();
  const { origin, profile, send } = props;
  const [confirm, ask] = useState(false);
  const [show, toggle] = useState(!!current || !origin || !!expanded);
  return (
    <section className="border-b border-border/65 py-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={show}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-2 text-start font-medium hover:bg-accent"
          onClick={() => toggle(!show)}
        >
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            style={{ transform: "rotate(" + Number(!show) * -90 + "deg)" }}
          />
          {origin && <Globe size={14} />}
          <span className="truncate" title={origin}>
            {origin || t("webHost.default")}
          </span>
          {current && (
            <span className="ms-auto shrink-0 text-muted-foreground">{t("webHost.here")}</span>
          )}
        </button>
        {profile.sites[origin] && (
          <ToolButton label={t("webHost.resetSite", { site: origin })} onClick={() => ask(true)}>
            <Trash2 />
          </ToolButton>
        )}
      </div>
      {confirm && (
        <div role="alert" className="mb-2 flex flex-wrap gap-2 rounded-lg bg-secondary p-2">
          <span className="me-auto">{t("webHost.reset")}</span>
          <button type="button" className="cursor-pointer" onClick={() => ask(false)}>
            {t("webHost.dismiss")}
          </button>
          <button
            type="button"
            className="cursor-pointer text-destructive"
            onClick={() => {
              ask(false);
              remove?.();
              send({ kind: "removeSite", origin });
            }}
          >
            {t("webHost.confirm")}
          </button>
        </div>
      )}
      {show && (
        <div className="pb-2 ps-5">
          {SITE_PERMISSIONS.map((permission) => (
            <Permission key={permission} permission={permission} {...props} />
          ))}
        </div>
      )}
    </section>
  );
}
function NewSite({ add }: { add: (site: string) => void }) {
  const { t } = useI18n();
  const [value, change] = useState("");
  const [invalid, warn] = useState(false);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const site = parseSite(value.trim());
        warn(!site);
        if (site) {
          add(site);
          change("");
        }
      }}
    >
      <div className="mt-2 flex items-center gap-1 rounded-lg border border-border p-1 focus-within:border-ring">
        <input
          className="h-7 min-w-0 flex-1 px-2 outline-none"
          placeholder={t("webHost.example")}
          aria-label={t("webHost.newSite")}
          value={value}
          onChange={(e) => change(e.currentTarget.value)}
        />
        <ToolButton label={t("webHost.addSite")} type="submit" disabled={!value.trim()}>
          <Plus />
        </ToolButton>
      </div>
      {invalid && (
        <p className="pt-1 text-destructive" role="alert">
          {t("webHost.site")}
        </p>
      )}
    </form>
  );
}

export function BrowserPermissions({ url, ...props }: WebControls & { url: string }) {
  const { t } = useI18n();
  const [extra, add] = useState("");
  const current = currentSite(url);
  const list = Array.from(
    new Set([extra, current, ...Object.keys(props.profile.sites).toSorted()])
  ).filter(Boolean);
  return (
    <>
      <p className="mb-2 text-muted-foreground">{t("webHost.managed")}</p>
      <Site {...props} origin="" />
      <h3 className="mt-4 font-medium">{t("webHost.exceptions")}</h3>
      <p className="mt-1 text-[11px] text-muted-foreground">{t("webHost.customNote")}</p>
      <NewSite add={add} />
      {list.map((site) => (
        <Site
          {...props}
          key={site + String(site === extra)}
          origin={site}
          current={current === site}
          expanded={extra === site}
          remove={() => add("")}
        />
      ))}
      {!list.length && (
        <p className="py-6 text-center text-muted-foreground">{t("webHost.emptySites")}</p>
      )}
    </>
  );
}
function currentSite(value: string) {
  try {
    return parseSite(new URL(value).origin) ?? "";
  } catch {
    return "";
  }
}
