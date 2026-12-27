import { useCallback, useState, type ReactNode } from "react";
import { Folder, Loader2, Plus, Trash2 } from "lucide-react";
import type { LanguageServer, NavigationSettingsResponse } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Switch } from "../ui/primitives";
import { languages, languageName } from "../../lib/languages";
import { RegisterServer } from "../RegisterServer";

const row = "flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 text-[13px]";
function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[13px] font-medium">{label}</h3>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {children}
      </div>
    </section>
  );
}

function Toggle({
  name,
  detail,
  checked,
  busy,
  toggle,
}: {
  name: string;
  detail?: string;
  checked: boolean;
  busy: boolean;
  toggle: (enabled: boolean) => void;
}) {
  const { t } = useI18n();
  let action = t("codeNav.resume");
  if (checked) action = t("codeNav.pause");
  return (
    <div className={row}>
      <div className="min-w-0">
        <div className="truncate">{name}</div>
        {detail && (
          <div className="truncate text-xs text-muted-foreground" title={detail}>
            {detail}
          </div>
        )}
      </div>
      <Switch
        title={action}
        aria-label={name}
        checked={checked}
        disabled={busy}
        onCheckedChange={toggle}
      />
    </div>
  );
}

function RegisteredServer({ server }: { server: LanguageServer }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const saving = useSlice((s) => s.codeNavigation.saving);
  const { name, path, version, key, language, active } = server;
  const title = t("codeNav.remove", { name });
  let hint = t("codeNav.removeHint");
  if (active) hint = t("codeNav.inUse");
  let status = t("codeNav.ready");
  if (active) status = t("codeNav.active");
  if (server.missingRuntime) status = t("codeNav.missingRuntime", { name: server.missingRuntime });
  if (!server.available) status = t("codeNav.unavailable");
  return (
    <div className={row}>
      <Folder className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate">
          {[languageName(t, language), name, version].filter(Boolean).join(" · ")}
        </div>
        <div dir="ltr" className="truncate text-xs text-muted-foreground" title={path}>
          {path}
        </div>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
      <span title={hint}>
        <Button
          variant="ghost"
          size="sm"
          disabled={active || !!saving}
          aria-label={title}
          aria-description={hint}
          className="size-7 p-0 text-muted-foreground"
          onClick={() =>
            void dispatch({
              kind: "navigation.settings",
              action: "remove",
              language,
              serverKey: key,
            })
          }
        >
          <Trash2 className="size-3.5" />
        </Button>
      </span>
    </div>
  );
}

function NavigationOptions({ settings }: { settings: NavigationSettingsResponse }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const projects = useSlice((s) => s.projects);
  const saved = projects.filter((p) => !p.archived && !p.sshHostId);
  const busy = useSlice((s) => !!s.codeNavigation.saving);
  const [adding, show] = useState(false);
  const { enabled, pausedLanguages, pausedProjects, servers } = settings;
  return (
    <>
      <div className="rounded-xl border border-border">
        <Toggle
          name={t("codeNav.enable")}
          detail={t("codeNav.description")}
          checked={enabled}
          busy={busy}
          toggle={(checked) =>
            void dispatch({ kind: "navigation.settings", action: "global", enabled: checked })
          }
        />
      </div>
      <Group label={t("codeNav.projects")}>
        {!saved.length && <div className={row}>{t("codeNav.noProjects")}</div>}
        {saved.map((p) => (
          <Toggle
            key={p.id}
            name={p.name || p.dir}
            detail={p.dir}
            checked={!pausedProjects.includes(p.id)}
            busy={!enabled || busy}
            toggle={(checked) =>
              void dispatch({
                kind: "navigation.settings",
                action: "project",
                enabled: checked,
                projectId: p.id,
              })
            }
          />
        ))}
      </Group>
      <Group label={t("codeNav.languages")}>
        {languages.map((l) => (
          <Toggle
            key={l.id}
            name={t(l.label)}
            checked={!pausedLanguages.includes(l.id)}
            busy={!enabled || busy}
            toggle={(checked) =>
              void dispatch({
                kind: "navigation.settings",
                action: "language",
                enabled: checked,
                language: l.id,
              })
            }
          />
        ))}
      </Group>
      <Group label={t("codeNav.servers")}>
        {!servers.length && <div className={row}>{t("codeNav.noServers")}</div>}
        {servers.map((s) => (
          <RegisteredServer key={s.key} server={s} />
        ))}
        <div className="flex items-center justify-end px-2 py-1.5">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => show(true)}>
            <Plus className="size-3.5" />
            {t("codeNav.register")}
          </Button>
        </div>
      </Group>
      {adding && <RegisterServer initial="typescript" close={() => show(false)} />}
    </>
  );
}

export function CodeNavigationSettings() {
  const { t } = useI18n();
  const { settings, settingsError, saving } = useSlice((s) => s.codeNavigation);
  const dispatch = useDispatch();
  const list = useCallback(
    () => void dispatch({ kind: "navigation.settings", action: "list" }),
    [dispatch]
  );
  const attach = useCallback(
    (node: HTMLElement | null) => {
      if (node) list();
    },
    [list]
  );
  let error = t("codeNav.changeFailure");
  if (settingsError === "list") error = t("codeNav.loadFailure");
  return (
    <section ref={attach} className="space-y-5">
      <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{t("codeNav.title")}</h2>
      {saving === "list" && !settings && (
        <output className="flex gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("codeNav.loadingServers")}
        </output>
      )}
      {settingsError && settingsError !== "register" && (
        <p role="alert" className="flex items-center gap-2 text-xs text-destructive">
          {error}
          <Button size="sm" variant="ghost" onClick={list}>
            {t("codeNav.retry")}
          </Button>
        </p>
      )}
      {settings && <NavigationOptions settings={settings} />}
    </section>
  );
}
