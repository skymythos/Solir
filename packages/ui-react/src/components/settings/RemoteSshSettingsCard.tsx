import { useState, type FormEvent } from "react";
import { KeyRound, Plug, Plus, Server, ShieldCheck, Trash2, Unplug } from "lucide-react";
import type { SshConnectionStateName, SshHostProfileItem } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { Input, Switch } from "../ui/primitives";

const SSH_STATE_BADGE_VARIANTS: Readonly<Record<SshConnectionStateName, BadgeProps["variant"]>> = {
  connected: "ok",
  connecting: "warn",
  disconnected: "secondary",
  error: "destructive",
};

type SshTextFieldKey = "name" | "host" | "username" | "identityPath" | "knownHostsPath";

interface SshFormDraft extends Readonly<Record<SshTextFieldKey, string>> {
  readonly fidoResidentAuth: boolean;
}

interface SshFieldSpec {
  readonly key: SshTextFieldKey;
  readonly testId: string;
  readonly placeholderKey: MessageKey;
}

const SSH_PRIMARY_FIELDS: readonly SshFieldSpec[] = [
  { key: "name", testId: "solir-ssh-name-input", placeholderKey: "ssh.namePlaceholder" },
  { key: "host", testId: "solir-ssh-host-input", placeholderKey: "ssh.hostPlaceholder" },
  { key: "username", testId: "solir-ssh-user-input", placeholderKey: "ssh.userPlaceholder" },
];
const SSH_PATH_FIELDS: readonly SshFieldSpec[] = [
  {
    key: "identityPath",
    testId: "solir-ssh-identity-input",
    placeholderKey: "ssh.identityPlaceholder",
  },
  {
    key: "knownHostsPath",
    testId: "solir-ssh-known-hosts-input",
    placeholderKey: "ssh.knownHostsPlaceholder",
  },
];
const INITIAL_SSH_DRAFT: SshFormDraft = {
  name: "",
  host: "",
  username: "",
  identityPath: "",
  knownHostsPath: "",
  fidoResidentAuth: false,
};

function SshConnectionToggleButton({ host }: { readonly host: SshHostProfileItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (host.state === "connected" || host.state === "connecting") {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid={`solir-ssh-disconnect-${host.id}`}
        onClick={() => void dispatch({ kind: "ssh.disconnect", hostId: host.id })}
        className="h-7 gap-1 px-2 text-[11px]"
      >
        <Unplug className="size-3" />
        <span>{t("ssh.disconnectAction")}</span>
      </Button>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      data-testid={`solir-ssh-connect-${host.id}`}
      onClick={() => void dispatch({ kind: "ssh.connect", hostId: host.id })}
      className="h-7 gap-1 px-2 text-[11px]"
    >
      <Plug className="size-3" />
      <span>{t("ssh.connectAction")}</span>
    </Button>
  );
}

function SshHostRow({ host }: { readonly host: SshHostProfileItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const endpoint = `${host.username}@${host.host}:${host.port}`;

  return (
    <div
      data-testid={`solir-ssh-host-${host.id}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-foreground">
            {host.name.trim() || host.host}
          </span>
          <Badge variant={SSH_STATE_BADGE_VARIANTS[host.state]}>{host.state}</Badge>
          {host.fidoResidentAuth && (
            <Badge variant="default" data-testid={`solir-ssh-fido-badge-${host.id}`}>
              <KeyRound className="size-2.5" />
              <span>{t("ssh.fidoToggle")}</span>
            </Badge>
          )}
        </div>
        <div className="truncate font-mono text-[11px] text-muted-foreground">{endpoint}</div>
        {host.lastError && (
          <div className="truncate text-[11px] text-destructive">{host.lastError}</div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <SshConnectionToggleButton host={host} />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={`solir-ssh-delete-${host.id}`}
          aria-label={t("ssh.deleteAction")}
          title={t("ssh.deleteAction")}
          onClick={() => void dispatch({ kind: "ssh.delete", hostId: host.id })}
          className="h-7 gap-1 px-2 text-[11px] text-destructive hover:text-destructive"
        >
          <Trash2 className="size-3" />
          <span>{t("ssh.deleteAction")}</span>
        </Button>
      </div>
    </div>
  );
}

function RemoteSshAddForm() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [draft, setDraft] = useState<SshFormDraft>(INITIAL_SSH_DRAFT);
  const canSubmit = Boolean(draft.name.trim() && draft.host.trim() && draft.username.trim());

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    void dispatch({
      kind: "ssh.upsert",
      name: draft.name.trim(),
      host: draft.host.trim(),
      username: draft.username.trim(),
      identityPath: draft.identityPath.trim() || undefined,
      knownHostsPath: draft.knownHostsPath.trim() || undefined,
      fidoResidentAuth: draft.fidoResidentAuth,
      strictKnownHosts: true,
    });
    setDraft(INITIAL_SSH_DRAFT);
  };

  const renderField = (field: SshFieldSpec) => (
    <Input
      key={field.key}
      value={draft[field.key]}
      data-testid={field.testId}
      placeholder={t(field.placeholderKey)}
      aria-label={t(field.placeholderKey)}
      onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
    />
  );

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="solir-ssh-add-form"
      className="space-y-2 rounded-lg border border-border/75 bg-secondary/25 p-3"
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {SSH_PRIMARY_FIELDS.map(renderField)}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {SSH_PATH_FIELDS.map(renderField)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <Switch
            id="solir-ssh-fido-toggle"
            data-testid="solir-ssh-fido-toggle"
            aria-label={t("ssh.fidoToggle")}
            checked={draft.fidoResidentAuth}
            onCheckedChange={(checked) =>
              setDraft((prev) => ({ ...prev, fidoResidentAuth: checked }))
            }
          />
          <label htmlFor="solir-ssh-fido-toggle" className="cursor-pointer text-xs text-foreground">
            {t("ssh.fidoToggle")}
          </label>
        </div>
        <Button
          type="submit"
          size="sm"
          disabled={!canSubmit}
          data-testid="solir-ssh-add-submit"
          className="h-7 gap-1 px-2.5 text-[11px]"
        >
          <Plus className="size-3" />
          <span>{t("ssh.addAction")}</span>
        </Button>
      </div>
    </form>
  );
}

export function RemoteSshSettingsCard() {
  const { t } = useI18n();
  const sshHosts = useSlice((s) => s.sshHosts);

  return (
    <div
      data-testid="solir-remote-ssh-card"
      className="space-y-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Server className="size-4 text-primary" />
            <h3 className="text-xs font-semibold text-foreground">{t("ssh.title")}</h3>
          </div>
          <p className="text-xs text-muted-foreground">{t("ssh.subtitle")}</p>
        </div>
        <Badge variant="ok" data-testid="solir-ssh-strict-badge">
          <ShieldCheck className="size-3" />
          <span>{t("ssh.strictBadge")}</span>
        </Badge>
      </div>

      <RemoteSshAddForm />
      {sshHosts.length === 0 && (
        <div
          data-testid="solir-ssh-empty"
          className="rounded-lg border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground"
        >
          {t("ssh.empty")}
        </div>
      )}
      {sshHosts.length > 0 && (
        <div className="space-y-2">
          {sshHosts.map((item) => (
            <SshHostRow key={item.id} host={item} />
          ))}
        </div>
      )}
    </div>
  );
}
