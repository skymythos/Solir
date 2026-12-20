import { useState } from "react";
import type { ConnectorDeepLinkPrefill } from "@solir/protocol";
import { normalizeConnectorEndpointUrl, parseConnectorDeepLinkUrl } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Input } from "./ui/primitives";

const EMPTY_DRAFT = { endpointUrl: "", pairingCode: "", label: "", prefilled: false };
type Draft = typeof EMPTY_DRAFT;

function changeDraft(
  draft: Draft,
  field: "endpointUrl" | "label" | "pairingCode",
  value: string
): Draft {
  if (/^skymythos-connector:/i.test(value.trim())) {
    const link = parseConnectorDeepLinkUrl(value);
    if (link?.kind !== "pair") return EMPTY_DRAFT;
    return {
      endpointUrl: link.endpointUrl,
      label: link.label,
      pairingCode: link.pairingCode,
      prefilled: true,
    };
  }
  if (field === "endpointUrl" && draft.endpointUrl && draft.endpointUrl !== value)
    return { ...draft, endpointUrl: value, pairingCode: "", prefilled: false };
  return { ...draft, [field]: value };
}

export function ConnectorPairForm({
  initial,
  canCancel,
  onClose,
  onSubmit,
}: {
  initial?: ConnectorDeepLinkPrefill | null;
  canCancel: boolean;
  onClose: () => void;
  onSubmit?: () => void;
}) {
  const dispatch = useDispatch();
  const busy = useSlice((s) => s.connectorPairingBusy);
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft>(() => ({
    ...EMPTY_DRAFT,
    ...initial,
    prefilled: Boolean(initial),
  }));
  const disabled =
    busy || !normalizeConnectorEndpointUrl(draft.endpointUrl) || !draft.pairingCode.trim();

  const submit = async () => {
    if (disabled) return;
    setDraft({ ...draft, pairingCode: "", prefilled: false });
    await dispatch({
      kind: "connector.pair",
      endpointUrl: draft.endpointUrl,
      pairingCode: draft.pairingCode,
      label: draft.label,
    });
    onSubmit?.();
  };

  return (
    <div className="@container space-y-3">
      <div className="grid grid-cols-1 gap-2 @[520px]:grid-cols-3">
        <Input
          value={draft.endpointUrl}
          onChange={(e) => setDraft(changeDraft(draft, "endpointUrl", e.target.value))}
          placeholder={t("connector.endpointPlaceholder")}
          aria-label={t("connector.endpointLabel")}
          autoComplete="off"
          disabled={busy}
        />
        <Input
          value={draft.label}
          onChange={(e) => setDraft(changeDraft(draft, "label", e.target.value))}
          placeholder={t("connector.clusterNamePlaceholder")}
          aria-label={t("connector.clusterNameLabel")}
          disabled={busy}
        />
        <Input
          value={draft.pairingCode}
          onChange={(e) => setDraft(changeDraft(draft, "pairingCode", e.target.value))}
          placeholder={t("connector.pairingCodePlaceholder")}
          aria-label={t("connector.pairingCodeLabel")}
          type="password"
          autoComplete="off"
          disabled={busy}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-40 flex-1 text-[11px] text-muted-foreground">
          {draft.prefilled && t("connector.deepLinkPrefilledNotice")}
          {!draft.prefilled && t("connector.deepLinkPasteHint")}
        </span>
        {canCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t("connector.cancelAction")}
          </Button>
        )}
        <Button type="button" size="sm" disabled={disabled} onClick={() => void submit()}>
          {busy && t("connector.pairingBusy")}
          {!busy && t("connector.pairAction")}
        </Button>
      </div>
    </div>
  );
}
