import { CheckCircle2, KeyRound, Trash2, XCircle } from "lucide-react";
import type {
  PluginConfigFieldItem,
  PluginEntryItem,
  PluginTestConnectionResultItem,
} from "@solir/protocol";
import { resolveDynamicText, useI18n, type TranslateFn } from "../../i18n";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input, Switch } from "../ui/primitives";

export function buildInitialConfigValues(plugin: PluginEntryItem): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of plugin.configSchema) {
    if (field.kind === "secret") continue;
    const stored = plugin.configValues[field.key];
    if (stored !== undefined) {
      out[field.key] = stored;
      continue;
    }
    if (field.defaultValue !== undefined) {
      out[field.key] = field.defaultValue;
    }
  }
  return out;
}

function booleanString(next: boolean): string {
  if (next) return "true";
  return "false";
}

function secretBadgeVariant(configured: boolean): "ok" | "outline" {
  if (configured) return "ok";
  return "outline";
}

function secretBadgeText(configured: boolean, t: TranslateFn): string {
  if (configured) return t("market.pluginSecretConfigured");
  return t("market.pluginSecretMissing");
}

function secretPlaceholder(
  configured: boolean,
  field: PluginConfigFieldItem,
  t: TranslateFn
): string {
  if (configured) return t("market.pluginSecretReplacePlaceholder");
  return field.placeholder ?? "";
}

function useFieldText(field: PluginConfigFieldItem) {
  const { t } = useI18n();
  const label = resolveDynamicText(t, field.labelKey, field.key);
  const desc = resolveDynamicText(t, field.descriptionKey, "");
  return { t, label, desc };
}

export function SecretFieldRow(props: {
  readonly field: PluginConfigFieldItem;
  readonly configured: boolean;
  readonly draftValue: string;
  readonly onDraftChange: (next: string) => void;
  readonly onClearSecret: (ref: string) => void;
}) {
  const { t, label, desc } = useFieldText(props.field);
  const keychainRef = props.field.keychainRef ?? "";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={`plugin-field-${props.field.key}`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground"
        >
          <KeyRound className="size-3 text-muted-foreground" />
          <span>{label}</span>
        </label>
        <div className="flex items-center gap-1.5">
          <Badge variant={secretBadgeVariant(props.configured)}>
            {secretBadgeText(props.configured, t)}
          </Badge>
          {props.configured && keychainRef && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => props.onClearSecret(keychainRef)}
              className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-2.5" />
              <span>{t("market.pluginSecretClear")}</span>
            </Button>
          )}
        </div>
      </div>
      <Input
        id={`plugin-field-${props.field.key}`}
        type="password"
        value={props.draftValue}
        onChange={(e) => props.onDraftChange(e.target.value)}
        placeholder={secretPlaceholder(props.configured, props.field, t)}
        autoComplete="off"
      />
      {desc && <p className="text-[11px] text-muted-foreground">{desc}</p>}
    </div>
  );
}

type FieldProps = {
  readonly field: PluginConfigFieldItem;
  readonly value: string;
  readonly onChange: (next: string) => void;
};

export function NonSecretFieldRow(props: FieldProps) {
  const { label, desc } = useFieldText(props.field);

  if (props.field.kind === "toggle") {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">{label}</div>
          {desc && <p className="text-[11px] text-muted-foreground">{desc}</p>}
        </div>
        <Switch
          aria-label={label}
          checked={props.value === "true"}
          onCheckedChange={(next) => props.onChange(booleanString(next))}
        />
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <label
        htmlFor={`plugin-field-${props.field.key}`}
        className="text-xs font-medium text-foreground"
      >
        {label}
      </label>
      <FieldControl {...props} />
      {desc && <p className="text-[11px] text-muted-foreground">{desc}</p>}
    </div>
  );
}

function FieldControl(props: FieldProps) {
  if (props.field.kind === "select" && props.field.options.length > 0) {
    return (
      <select
        id={`plugin-field-${props.field.key}`}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
      >
        {props.field.options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    );
  }
  return (
    <Input
      id={`plugin-field-${props.field.key}`}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      placeholder={props.field.placeholder ?? ""}
    />
  );
}

export function TestResultBanner({ result }: { readonly result?: PluginTestConnectionResultItem }) {
  if (!result) return null;
  if (result.ok) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-[color-mix(in_srgb,var(--ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ok)_10%,transparent)] px-3 py-2 text-xs text-foreground">
        <CheckCircle2 className="size-3.5 shrink-0 text-[var(--ok)]" />
        <span className="min-w-0 truncate">
          {result.accountLabel || result.message || result.state}
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive">
      <XCircle className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{result.message || result.state}</span>
    </div>
  );
}
