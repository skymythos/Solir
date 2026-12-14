import { useState } from "react";
import { KeyRound, Pencil, Radio, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import type { ImChannelSummary, ImConnectionStateName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/primitives";
import { IM_PROVIDER_LABEL_KEY, ImChannelForm } from "./ImChannelForm";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const IM_STATE_VARIANT: Readonly<Record<ImConnectionStateName, BadgeVariant>> = {
  connected: "ok",
  connecting: "warn",
  disabled: "secondary",
  error: "destructive",
};

const IM_STATE_LABEL_KEY: Readonly<Record<ImConnectionStateName, MessageKey>> = {
  connected: "im.stateConnected",
  connecting: "im.stateConnecting",
  disabled: "im.stateDisabled",
  error: "im.stateError",
};

function resolveRefreshIconClass(loading: boolean): string {
  if (loading) return "size-3 animate-spin";
  return "size-3";
}

function ImChannelRowActions(props: {
  readonly channel: ImChannelSummary;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
}) {
  const { channel, busy, onEdit, onDelete } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Switch
        data-testid={`solir-im-toggle-${channel.id}`}
        aria-label={t("im.toggleAria")}
        checked={channel.enabled}
        disabled={busy}
        onCheckedChange={(checked) =>
          void dispatch({
            kind: "im.channelToggle",
            id: channel.id,
            enabled: checked,
          })
        }
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid={`solir-im-edit-${channel.id}`}
        aria-label={t("im.editAction")}
        title={t("im.editAction")}
        onClick={onEdit}
        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <Pencil className="size-3" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid={`solir-im-delete-${channel.id}`}
        aria-label={t("im.deleteAction")}
        title={t("im.deleteAction")}
        onClick={onDelete}
        className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
      >
        <Trash2 className="size-3" />
        <span>{t("im.deleteAction")}</span>
      </Button>
    </div>
  );
}

function ImChannelRow(props: {
  readonly channel: ImChannelSummary;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
}) {
  const { channel, busy, onEdit, onDelete } = props;
  const { t } = useI18n();

  return (
    <div
      data-testid={`solir-im-channel-${channel.id}`}
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">
            {channel.displayName}
          </span>
          <Badge variant="outline">{t(IM_PROVIDER_LABEL_KEY[channel.provider])}</Badge>
          <Badge
            variant={IM_STATE_VARIANT[channel.connectionState]}
            data-testid={`solir-im-state-${channel.id}`}
          >
            {t(IM_STATE_LABEL_KEY[channel.connectionState])}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate font-mono">{channel.appId}</span>
          {channel.defaultChatId && (
            <span className="truncate font-mono">{channel.defaultChatId}</span>
          )}
          {channel.hasCredentials && (
            <span
              data-testid={`solir-im-keychain-badge-${channel.id}`}
              className="inline-flex items-center gap-1 text-[var(--ok)]"
            >
              <KeyRound className="size-3" />
              <span>{t("im.credentialsSavedBadge")}</span>
            </span>
          )}
          {channel.allowNonRedlineApproval && (
            <span className="inline-flex items-center gap-1 text-foreground/80">
              <ShieldCheck className="size-3" />
              <span>{t("im.allowNonRedlineBadge")}</span>
            </span>
          )}
        </div>
        {channel.lastError && (
          <div className="truncate text-xs text-destructive">{channel.lastError}</div>
        )}
      </div>
      <ImChannelRowActions channel={channel} busy={busy} onEdit={onEdit} onDelete={onDelete} />
    </div>
  );
}

export function ImChannelsSettingsCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const channels = useSlice((s) => s.imChannels);
  const loading = useSlice((s) => s.imChannelsLoading);
  const [editing, setEditing] = useState<ImChannelSummary | null>(null);

  const handleDelete = (channelId: string) => {
    if (editing?.id === channelId) setEditing(null);
    void dispatch({ kind: "im.channelDelete", id: channelId });
  };

  return (
    <section data-testid="solir-im-channels-card" className="space-y-3">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
              {t("im.title")}
            </h3>
            <span
              data-testid="solir-im-outbound-badge"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ok)]"
            >
              <Radio className="size-3.5" />
              <span>{t("im.outboundBadge")}</span>
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading}
            data-testid="solir-im-refresh-btn"
            onClick={() => void dispatch({ kind: "im.channelsList" })}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <RefreshCw className={resolveRefreshIconClass(loading)} />
            <span>{t("im.refreshAction")}</span>
          </Button>
        </div>
        <p className="text-[13px] text-muted-foreground">{t("im.subtitle")}</p>
      </div>

      <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        <ImChannelForm
          key={editing?.id ?? "new"}
          editing={editing}
          busy={loading}
          onCancelEdit={() => setEditing(null)}
          onSubmitted={() => setEditing(null)}
        />
        {channels.length === 0 && (
          <div
            data-testid="solir-im-empty"
            className="px-4 py-5 text-center text-xs text-muted-foreground"
          >
            {t("im.empty")}
          </div>
        )}
        {channels.length > 0 && (
          <div className="divide-y divide-border/50">
            {channels.map((channel) => (
              <ImChannelRow
                key={channel.id}
                channel={channel}
                busy={loading}
                onEdit={() => setEditing(channel)}
                onDelete={() => handleDelete(channel.id)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
