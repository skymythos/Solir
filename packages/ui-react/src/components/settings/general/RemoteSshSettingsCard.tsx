import { useState, type FormEvent } from "react";
import { KeyRound, Plug, Plus, ShieldCheck, Trash2, Unplug } from "lucide-react";
import type { SshConnectionStateName, SshHostProfileItem } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input, Switch } from "../../ui/primitives";
import { CopyableErrorBox } from "../../CopyableErrorBox";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const ACTIVE_SSH_STATE_VARIANT: Readonly<Partial<Record<SshConnectionStateName, BadgeVariant>>> = {
  connected: "ok",
  connecting: "warn",
  error: "destructive",
};

type SshTextFieldKey = "name" | "host" | "username" | "identityPath" | "knownHostsPath";

interface SshFormDraft extends Readonly<Record<SshTextFieldKey, string>> {
  readonly fidoResidentAuth: boolean;
}

type SshFieldTuple = readonly [SshTextFieldKey, string, MessageKey];

const SSH_PRIMARY_FIELDS: readonly SshFieldTuple[] = [
  ["name", "solir-ssh-name-input", "ssh.namePlaceholder"],
  ["host", "solir-ssh-host-input", "ssh.hostPlaceholder"],
  ["username", "solir-ssh-user-input", "ssh.userPlaceholder"],
];
const SSH_PATH_FIELDS: readonly SshFieldTuple[] = [
  ["identityPath", "solir-ssh-identity-input", "ssh.identityPlaceholder"],
  ["knownHostsPath", "solir-ssh-known-hosts-input", "ssh.knownHostsPlaceholder"],
];
const INITIAL_SSH_DRAFT: SshFormDraft = {
  name: "",
  host: "",
  username: "",
  identityPath: "",
  knownHostsPath: "",
  fidoResidentAuth: false,
};

function SshStateIndicator({ state }: { readonly state: SshConnectionStateName }) {
  const badgeVariant = ACTIVE_SSH_STATE_VARIANT[state];
  if (badgeVariant) return <Badge variant={badgeVariant}>{state}</Badge>;
  return <span className="text-xs text-muted-foreground">{state}</span>;
}

function SshConnectionToggleButton({ host }: { readonly host: SshHostProfileItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const active = host.state === "connected" || host.state === "connecting";
  let variant: "outline" | "default" = "default";
  let Icon = Plug;
  let labelKey: MessageKey = "ssh.connectAction";
  let testId = `solir-ssh-connect-${host.id}`;
  let kind: "ssh.connect" | "ssh.disconnect" = "ssh.connect";
  if (active) {
    variant = "outline";
    Icon = Unplug;
    labelKey = "ssh.disconnectAction";
    testId = `solir-ssh-disconnect-${host.id}`;
    kind = "ssh.disconnect";
  }
  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      data-testid={testId}
      onClick={() => void dispatch({ kind, hostId: host.id })}
      className="h-7 gap-1 px-2.5 text-xs"
    >
      <Icon className="size-3" />
      <span>{t(labelKey)}</span>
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
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">
            {host.name.trim() || host.host}
          </span>
          <SshStateIndicator state={host.state} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate font-mono">{endpoint}</span>
          {host.fidoResidentAuth && (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true">·</span>
              <span
                data-testid={`solir-ssh-fido-badge-${host.id}`}
                className="inline-flex items-center gap-1 text-foreground/80"
              >
                <KeyRound className="size-3" />
                <span>{t("ssh.fidoToggle")}</span>
              </span>
            </span>
          )}
        </div>
        {host.lastError && (
          <CopyableErrorBox
            error={host.lastError}
            testId={`solir-ssh-error-${host.id}`}
            copyTestId={`solir-ssh-copy-error-${host.id}`}
            className="mt-1.5 py-1.5"
            textClassName="text-xs"
          />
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
          className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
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

  const renderField = ([key, testId, placeholderKey]: SshFieldTuple) => (
    <Input
      key={key}
      value={draft[key]}
      data-testid={testId}
      placeholder={t(placeholderKey)}
      aria-label={t(placeholderKey)}
      onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
    />
  );

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="solir-ssh-add-form"
      className="space-y-2.5 px-4 py-3.5"
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {SSH_PRIMARY_FIELDS.map(renderField)}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {SSH_PATH_FIELDS.map(renderField)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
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
          <label
            htmlFor="solir-ssh-fido-toggle"
            className="cursor-pointer text-xs text-muted-foreground"
          >
            {t("ssh.fidoToggle")}
          </label>
        </div>
        <Button
          type="submit"
          size="sm"
          disabled={!canSubmit}
          data-testid="solir-ssh-add-submit"
          className="h-7 gap-1 px-2.5 text-xs"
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
    <section data-testid="solir-remote-ssh-card" className="space-y-3">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("ssh.title")}
          </h3>
          <span
            data-testid="solir-ssh-strict-badge"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ok)]"
          >
            <ShieldCheck className="size-3.5" />
            <span>{t("ssh.strictBadge")}</span>
          </span>
        </div>
        <p className="text-[13px] text-muted-foreground">{t("ssh.subtitle")}</p>
      </div>

      <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        <RemoteSshAddForm />
        {sshHosts.length === 0 && (
          <div
            data-testid="solir-ssh-empty"
            className="px-4 py-5 text-center text-xs text-muted-foreground"
          >
            {t("ssh.empty")}
          </div>
        )}
        {sshHosts.length > 0 && (
          <div className="divide-y divide-border/50">
            {sshHosts.map((item) => (
              <SshHostRow key={item.id} host={item} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
