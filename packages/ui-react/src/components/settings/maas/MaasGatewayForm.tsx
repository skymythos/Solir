import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import type { MaasConnectorType, MaasGatewayKind, MaasProviderSummary } from "@solir/protocol";
import { maasSecretKey } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Button } from "../../ui/button";
import {
  CONNECTOR_PRESETS,
  ConnectorPresetPicker,
  type ConnectorPresetSpec,
} from "./MaasConnectorPresets";
import { GatewayCredentialsFields } from "./MaasGatewayFields";

const fractionOffset = 2;
const nonceEnd = 10;

function resolveInitialPreset(editing: MaasProviderSummary | null): ConnectorPresetSpec {
  const targetId = editing?.connectorType ?? "apigo";
  return CONNECTOR_PRESETS.find((p) => p.id === targetId) ?? CONNECTOR_PRESETS[0]!;
}

function resolveHeaderTitle(isEditing: boolean, t: ReturnType<typeof useI18n>["t"]): string {
  if (isEditing) return t("maas.editTitle");
  return t("maas.addTitle");
}

function GatewayFormHeader(props: {
  readonly isEditing: boolean;
  readonly onCancelEdit: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs font-semibold text-foreground">
        {resolveHeaderTitle(props.isEditing, t)}
      </span>
      {props.isEditing && (
        <Button type="button" variant="ghost" size="sm" onClick={props.onCancelEdit}>
          {t("maas.cancelEditBtn")}
        </Button>
      )}
    </div>
  );
}

function resolveSubmitLabel(
  isEditing: boolean,
  isSaving: boolean,
  t: ReturnType<typeof useI18n>["t"]
): string {
  if (isSaving) return t("maas.loadingSave");
  if (isEditing) return t("maas.updateAndSync");
  return t("maas.saveAndSync");
}

function GatewayFormSubmit(props: {
  readonly isEditing: boolean;
  readonly isSaving: boolean;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const label = resolveSubmitLabel(props.isEditing, props.isSaving, t);
  return (
    <div className="flex justify-end">
      <Button type="submit" size="sm" disabled={props.disabled}>
        {props.isSaving && <Loader2 className="size-3.5 animate-spin" />}
        <span>{label}</span>
      </Button>
    </div>
  );
}

export function generateMaasProviderId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `maas-${globalThis.crypto.randomUUID()}`;
  }
  return `maas-${Date.now()}-${Math.random().toString(36).slice(fractionOffset, nonceEnd)}`;
}

function buildFormDefaults(editing: MaasProviderSummary | null) {
  const preset = resolveInitialPreset(editing);
  return {
    connectorType: preset.id,
    name: editing?.name ?? preset.defaultName,
    baseUrl: editing?.baseUrl ?? preset.defaultUrl,
    gatewayKind: editing?.gatewayKind ?? preset.gatewayKind,
    urlHint: preset.urlPlaceholder,
  };
}

export function MaasGatewayForm(props: {
  readonly editing: MaasProviderSummary | null;
  readonly onCancelEdit: () => void;
}) {
  const dispatch = useDispatch();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { editing, onCancelEdit } = props;
  const defaults = buildFormDefaults(editing);

  const [connectorType, setConnectorType] = useState<MaasConnectorType>(defaults.connectorType);
  const [name, setName] = useState(defaults.name);
  const [baseUrl, setBaseUrl] = useState(defaults.baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [gatewayKind, setGatewayKind] = useState<MaasGatewayKind>(defaults.gatewayKind);
  const [urlHint, setUrlHint] = useState(defaults.urlHint);

  const isEditing = Boolean(editing);
  const isBusy = busyAction !== null;
  const showKind = connectorType === "generic" || (isEditing && !editing?.connectorType);
  const showUrl = connectorType !== "apigo";

  const handlePickPreset = (preset: ConnectorPresetSpec) => {
    setConnectorType(preset.id);
    setName(preset.defaultName);
    setBaseUrl(preset.defaultUrl);
    setGatewayKind(preset.gatewayKind);
    setUrlHint(preset.urlPlaceholder);
  };

  const submitProvider = async (
    providerId: string,
    trimmedUrl: string,
    trimmedKey: string,
    preset: ConnectorPresetSpec
  ) => {
    if (trimmedKey) {
      await dispatch({
        kind: "secrets.set",
        key: maasSecretKey(providerId),
        value: trimmedKey,
      });
    }
    await dispatch({
      kind: "maas.upsertProvider",
      id: providerId,
      name: name.trim() || preset.defaultName,
      baseUrl: trimmedUrl,
      connectorType,
      gatewayKind,
      autoSync: true,
    });
    if (editing) {
      onCancelEdit();
      return;
    }
    setApiKey("");
    setName(preset.defaultName);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedUrl = baseUrl.trim();
    if (!trimmedUrl || isBusy) return;
    const preset = CONNECTOR_PRESETS.find((p) => p.id === connectorType) ?? CONNECTOR_PRESETS[0]!;
    const providerId = editing?.id ?? generateMaasProviderId();
    void submitProvider(providerId, trimmedUrl, apiKey.trim(), preset);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3.5 rounded-2xl border border-border/75 bg-card/85 p-4"
    >
      <GatewayFormHeader isEditing={isEditing} onCancelEdit={onCancelEdit} />
      {!isEditing && <ConnectorPresetPicker activeId={connectorType} onPick={handlePickPreset} />}
      <GatewayCredentialsFields
        showUrl={showUrl}
        showKind={showKind}
        name={name}
        onNameChange={setName}
        gatewayKind={gatewayKind}
        onKindChange={setGatewayKind}
        baseUrl={baseUrl}
        urlHint={urlHint}
        onUrlChange={setBaseUrl}
        apiKey={apiKey}
        isEditing={isEditing}
        onKeyChange={setApiKey}
      />
      <GatewayFormSubmit
        isEditing={isEditing}
        isSaving={busyAction === "upsert"}
        disabled={!baseUrl.trim() || isBusy}
      />
    </form>
  );
}
