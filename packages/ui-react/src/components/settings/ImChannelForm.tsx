import { useState, type FormEvent } from "react";
import type { ImChannelSummary } from "@solir/protocol";
import { imChannelSecretKey } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  IM_PROVIDER_LABEL_KEY,
  ImChannelCredentialFields,
  ImChannelFormFooter,
  ImChannelPrimaryFields,
  type ImChannelDraft,
} from "./ImChannelFormFields";

export { IM_PROVIDER_LABEL_KEY };

function buildInitialDraft(editing: ImChannelSummary | null): ImChannelDraft {
  if (!editing) {
    return {
      provider: "feishu",
      displayName: "",
      appId: "",
      defaultChatId: "",
      allowNonRedlineApproval: false,
    };
  }
  return {
    provider: editing.provider,
    displayName: editing.displayName,
    appId: editing.appId,
    defaultChatId: editing.defaultChatId ?? "",
    allowNonRedlineApproval: editing.allowNonRedlineApproval,
  };
}

function generateImChannelId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `im-${globalThis.crypto.randomUUID()}`;
  }
  return `im-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveFormTitle(isEditing: boolean, t: TranslateFn): string {
  if (isEditing) return t("im.editTitle");
  return t("im.addTitle");
}

function resolveChannelEnabled(editing: ImChannelSummary | null): boolean {
  if (editing) return editing.enabled;
  return true;
}

function resolveCredentialKeyRef(
  channelId: string,
  hasInput: boolean,
  editing: ImChannelSummary | null
): string | undefined {
  if (hasInput || editing?.hasCredentials) return imChannelSecretKey(channelId);
  return undefined;
}

export function ImChannelForm(props: {
  readonly editing: ImChannelSummary | null;
  readonly busy: boolean;
  readonly onCancelEdit: () => void;
  readonly onSubmitted: () => void;
}) {
  const { editing, busy, onCancelEdit, onSubmitted } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [draft, setDraft] = useState<ImChannelDraft>(() => buildInitialDraft(editing));
  const [credentialInput, setCredentialInput] = useState("");
  const isEditing = Boolean(editing);
  const canSubmit = Boolean(draft.displayName.trim() && draft.appId.trim()) && !busy;

  const updateDraft = (patch: Partial<ImChannelDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const submitChannel = async (
    channelId: string,
    trimmedName: string,
    trimmedAppId: string,
    trimmedCredential: string
  ) => {
    const credentialKeyRef = resolveCredentialKeyRef(
      channelId,
      Boolean(trimmedCredential),
      editing
    );
    if (trimmedCredential && credentialKeyRef) {
      await dispatch({ kind: "secrets.set", key: credentialKeyRef, value: trimmedCredential });
    }
    await dispatch({
      kind: "im.channelUpsert",
      id: channelId,
      provider: draft.provider,
      displayName: trimmedName,
      appId: trimmedAppId,
      defaultChatId: draft.defaultChatId.trim() || undefined,
      enabled: resolveChannelEnabled(editing),
      allowNonRedlineApproval: draft.allowNonRedlineApproval,
      credentialKeyRef,
    });
    setCredentialInput("");
    if (editing) {
      onSubmitted();
      return;
    }
    setDraft(buildInitialDraft(null));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = draft.displayName.trim();
    const trimmedAppId = draft.appId.trim();
    if (!trimmedName || !trimmedAppId || busy) return;
    const channelId = editing?.id ?? generateImChannelId();
    void submitChannel(channelId, trimmedName, trimmedAppId, credentialInput.trim());
  };

  return (
    <form onSubmit={handleSubmit} data-testid="solir-im-form" className="space-y-3 px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">
          {resolveFormTitle(isEditing, t)}
        </span>
        {isEditing && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="solir-im-cancel-edit"
            onClick={onCancelEdit}
            className="h-7 px-2 text-xs"
          >
            {t("im.cancelEdit")}
          </Button>
        )}
      </div>
      <ImChannelPrimaryFields draft={draft} onUpdate={updateDraft} />
      <ImChannelCredentialFields
        defaultChatId={draft.defaultChatId}
        credentialInput={credentialInput}
        isEditing={isEditing}
        onChatIdChange={(defaultChatId) => updateDraft({ defaultChatId })}
        onCredentialChange={setCredentialInput}
      />
      <ImChannelFormFooter
        allowNonRedline={draft.allowNonRedlineApproval}
        isEditing={isEditing}
        canSubmit={canSubmit}
        onAllowChange={(allowNonRedlineApproval) => updateDraft({ allowNonRedlineApproval })}
      />
    </form>
  );
}
