import { cn } from "../../../lib/utils";
import type { MaasGatewayKind } from "@solir/protocol";
import { useI18n } from "../../../i18n";
import { Input } from "../../ui/primitives";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";

function AliasField(props: { readonly name: string; readonly onNameChange: (v: string) => void }) {
  const { t } = useI18n();
  return (
    <label className="block space-y-1">
      <span className="block text-[11px] font-medium text-muted-foreground">
        {t("maas.nameLabel")}
      </span>
      <Input
        aria-label={t("maas.nameLabel")}
        placeholder={t("maas.namePlaceholder")}
        value={props.name}
        onChange={(e) => props.onNameChange(e.target.value)}
      />
    </label>
  );
}

function ProtocolSelectField(props: {
  readonly gatewayKind: MaasGatewayKind;
  readonly onKindChange: (v: MaasGatewayKind) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <span className="block text-[11px] font-medium text-muted-foreground">
        {t("maas.kindLabel")}
      </span>
      <Select
        value={props.gatewayKind}
        onValueChange={(v) => props.onKindChange(v as MaasGatewayKind)}
      >
        <SelectTrigger aria-label={t("maas.kindLabel")} className="h-8 w-full text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">{t("maas.kindAuto")}</SelectItem>
          <SelectItem value="apigo">{t("maas.kindApigo")}</SelectItem>
          <SelectItem value="generic">{t("maas.kindGeneric")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

function resolveKeyHint(isEditing: boolean, t: ReturnType<typeof useI18n>["t"]): string {
  if (isEditing) return t("maas.keyOptionalPlaceholder");
  return t("maas.keyPlaceholder");
}

function ApiKeyField(props: {
  readonly apiKey: string;
  readonly isEditing: boolean;
  readonly onKeyChange: (v: string) => void;
}) {
  const { t } = useI18n();
  const keyHint = resolveKeyHint(props.isEditing, t);
  return (
    <label className="block space-y-1">
      <span className="block text-[11px] font-medium text-muted-foreground">
        {t("maas.keyLabel")}
      </span>
      <Input
        type="password"
        aria-label={t("maas.keyLabel")}
        placeholder={keyHint}
        value={props.apiKey}
        onChange={(e) => props.onKeyChange(e.target.value)}
      />
    </label>
  );
}

export function GatewayCredentialsFields(props: {
  readonly showUrl: boolean;
  readonly showKind: boolean;
  readonly name: string;
  readonly onNameChange: (v: string) => void;
  readonly gatewayKind: MaasGatewayKind;
  readonly onKindChange: (v: MaasGatewayKind) => void;
  readonly baseUrl: string;
  readonly urlHint: string;
  readonly onUrlChange: (v: string) => void;
  readonly apiKey: string;
  readonly isEditing: boolean;
  readonly onKeyChange: (v: string) => void;
}) {
  const { t } = useI18n();
  if (!props.showUrl && !props.showKind) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <AliasField name={props.name} onNameChange={props.onNameChange} />
        <ApiKeyField
          apiKey={props.apiKey}
          isEditing={props.isEditing}
          onKeyChange={props.onKeyChange}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div
        className={cn(
          props.showKind && "grid grid-cols-1 gap-3 sm:grid-cols-2",
          !props.showKind && "space-y-1"
        )}
      >
        <AliasField name={props.name} onNameChange={props.onNameChange} />
        {props.showKind && (
          <ProtocolSelectField gatewayKind={props.gatewayKind} onKindChange={props.onKindChange} />
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-muted-foreground">
            {t("maas.urlLabel")}
          </span>
          <Input
            aria-label={t("maas.urlLabel")}
            placeholder={props.urlHint}
            value={props.baseUrl}
            onChange={(e) => props.onUrlChange(e.target.value)}
          />
        </label>
        <ApiKeyField
          apiKey={props.apiKey}
          isEditing={props.isEditing}
          onKeyChange={props.onKeyChange}
        />
      </div>
    </div>
  );
}
