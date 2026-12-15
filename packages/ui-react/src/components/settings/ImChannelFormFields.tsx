import { KeyRound, Plus } from "lucide-react";
import type { ImProviderName } from "@solir/protocol";
import { useI18n, type MessageKey, type TranslateFn } from "../../i18n";
import { Button } from "../ui/button";
import { Input, Switch } from "../ui/primitives";

export const IM_PROVIDER_LABEL_KEY: Readonly<Record<ImProviderName, MessageKey>> = {
  feishu: "im.providerFeishu",
  slack: "im.providerSlack",
  dingtalk: "im.providerDingtalk",
};

const IM_PROVIDER_OPTIONS: readonly ImProviderName[] = ["feishu", "slack", "dingtalk"];

export interface ImChannelDraft {
  readonly provider: ImProviderName;
  readonly displayName: string;
  readonly appId: string;
  readonly defaultChatId: string;
  readonly allowNonRedlineApproval: boolean;
}

function resolveSubmitLabel(isEditing: boolean, t: TranslateFn): string {
  if (isEditing) return t("im.updateAction");
  return t("im.saveAction");
}

function resolveCredentialPlaceholder(isEditing: boolean, t: TranslateFn): string {
  if (isEditing) return t("im.credentialOptionalPlaceholder");
  return t("im.credentialPlaceholder");
}

export function ImChannelPrimaryFields(props: {
  readonly draft: ImChannelDraft;
  readonly onUpdate: (patch: Partial<ImChannelDraft>) => void;
}) {
  const { draft, onUpdate } = props;
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      <label className="block space-y-1">
        <span className="block text-[11px] font-medium text-muted-foreground">
          {t("im.providerLabel")}
        </span>
        <select
          value={draft.provider}
          data-testid="solir-im-provider-select"
          aria-label={t("im.providerLabel")}
          onChange={(e) => onUpdate({ provider: e.target.value as ImProviderName })}
          className="flex h-8 w-full rounded-lg border border-border bg-card/85 px-2.5 text-[13px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {IM_PROVIDER_OPTIONS.map((provider) => (
            <option key={provider} value={provider}>
              {t(IM_PROVIDER_LABEL_KEY[provider])}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span className="block text-[11px] font-medium text-muted-foreground">
          {t("im.displayNameLabel")}
        </span>
        <Input
          value={draft.displayName}
          data-testid="solir-im-name-input"
          placeholder={t("im.displayNamePlaceholder")}
          aria-label={t("im.displayNameLabel")}
          onChange={(e) => onUpdate({ displayName: e.target.value })}
        />
      </label>
      <label className="block space-y-1">
        <span className="block text-[11px] font-medium text-muted-foreground">
          {t("im.appIdLabel")}
        </span>
        <Input
          value={draft.appId}
          data-testid="solir-im-appid-input"
          placeholder={t("im.appIdPlaceholder")}
          aria-label={t("im.appIdLabel")}
          onChange={(e) => onUpdate({ appId: e.target.value })}
        />
      </label>
    </div>
  );
}

export function ImChannelCredentialFields(props: {
  readonly defaultChatId: string;
  readonly credentialInput: string;
  readonly isEditing: boolean;
  readonly onChatIdChange: (value: string) => void;
  readonly onCredentialChange: (value: string) => void;
}) {
  const { defaultChatId, credentialInput, isEditing, onChatIdChange, onCredentialChange } = props;
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <label className="block space-y-1">
        <span className="block text-[11px] font-medium text-muted-foreground">
          {t("im.defaultChatIdLabel")}
        </span>
        <Input
          value={defaultChatId}
          data-testid="solir-im-chatid-input"
          placeholder={t("im.defaultChatIdPlaceholder")}
          aria-label={t("im.defaultChatIdLabel")}
          onChange={(e) => onChatIdChange(e.target.value)}
        />
      </label>
      <label className="block space-y-1">
        <span className="block text-[11px] font-medium text-muted-foreground">
          {t("im.credentialLabel")}
        </span>
        <Input
          type="password"
          value={credentialInput}
          data-testid="solir-im-credential-input"
          placeholder={resolveCredentialPlaceholder(isEditing, t)}
          aria-label={t("im.credentialLabel")}
          onChange={(e) => onCredentialChange(e.target.value)}
        />
      </label>
    </div>
  );
}

export function ImChannelFormFooter(props: {
  readonly allowNonRedline: boolean;
  readonly isEditing: boolean;
  readonly canSubmit: boolean;
  readonly onAllowChange: (checked: boolean) => void;
}) {
  const { allowNonRedline, isEditing, canSubmit, onAllowChange } = props;
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Switch
            id="solir-im-non-redline-toggle"
            data-testid="solir-im-non-redline-toggle"
            aria-label={t("im.allowNonRedlineLabel")}
            checked={allowNonRedline}
            onCheckedChange={onAllowChange}
          />
          <label
            htmlFor="solir-im-non-redline-toggle"
            className="cursor-pointer text-xs text-muted-foreground"
          >
            {t("im.allowNonRedlineLabel")}
          </label>
        </div>
        <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <KeyRound className="size-3 shrink-0" />
          <span>{t("im.keychainHint")}</span>
        </div>
      </div>
      <Button
        type="submit"
        size="sm"
        disabled={!canSubmit}
        data-testid="solir-im-submit"
        className="h-7 gap-1 px-2.5 text-xs"
      >
        <Plus className="size-3" />
        <span>{resolveSubmitLabel(isEditing, t)}</span>
      </Button>
    </div>
  );
}
