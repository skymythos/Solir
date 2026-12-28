import type { CLIRuntimeInfo } from "@solir/protocol";
import {
  defaultModelEffort,
  isModelSelectionAvailable,
  resolveEffortForModel,
  resolveModelEffortLevels,
} from "@solir/stave";
import { Check, ChevronDown, TriangleAlert } from "lucide-react";
import { useI18n, type TranslateFn } from "../../i18n";
import { effortLabel, modelLabel } from "../../lib/engineLabels";
import { cn } from "../../lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "./dropdown-menu";

interface ModelPickerProps {
  readonly runtime: CLIRuntimeInfo;
  readonly model: string;
  readonly effort: string;
  readonly onChange: (model: string, effort: string) => void;
  readonly runningModel?: string;
  readonly inherit?: {
    readonly label: string;
    readonly active: boolean;
    readonly reset: () => void;
  };
  readonly disabled?: boolean;
}

function Options({
  label,
  values,
  selected,
  format,
  choose,
}: {
  readonly label: string;
  readonly values: readonly string[];
  readonly selected: string | undefined;
  readonly format: (value: string) => string;
  readonly choose: (value: string) => void;
}) {
  return (
    <fieldset className="min-w-0" aria-label={label}>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {values.map((value) => (
        <DropdownMenuItem
          key={value}
          role="menuitemradio"
          aria-checked={value === selected}
          onSelect={() => choose(value)}
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{format(value)}</span>
          {value === selected && <Check className="size-3.5 shrink-0" />}
        </DropdownMenuItem>
      ))}
    </fieldset>
  );
}

function defaultChoice(runtime: CLIRuntimeInfo, t: TranslateFn) {
  if (runtime.id === "codex" && runtime.mode !== "maas") {
    return {
      builtin:
        runtime.models.length > 0 &&
        !runtime.capabilities?.modelOptions.length &&
        !runtime.capabilities?.models.length,
      auto: "auto",
      automatic: t("maas.protoAuto"),
    };
  }
  let automatic = t("composer.default");
  if (runtime.defaultModel && runtime.defaultModel !== "auto")
    automatic += " (" + modelLabel(runtime.defaultModel, runtime) + ")";
  return { builtin: false, auto: "", automatic };
}

function pickerOptions({ runtime, model, effort, inherit }: ModelPickerProps, t: TranslateFn) {
  const models = [...new Set(runtime.models.filter((id) => id && id !== "auto"))];
  if (inherit?.active)
    return {
      ...defaultChoice(runtime, t),
      models,
      levels: [],
      defaultEffort: "",
      current: "",
      valid: true,
      selected: undefined,
    };
  const levels = resolveModelEffortLevels(runtime, model);
  const defaultEffort = defaultModelEffort(runtime, model);
  const current = effortLabel(effort || defaultEffort, t);
  const valid = isModelSelectionAvailable(runtime, model, effort);
  const selected = (model !== "auto" && model) || "";
  return { ...defaultChoice(runtime, t), models, levels, defaultEffort, current, valid, selected };
}

function ModelMenu({
  picker,
  options,
}: {
  readonly picker: ModelPickerProps;
  readonly options: ReturnType<typeof pickerOptions>;
}) {
  const { t } = useI18n();
  const { runtime, model, effort, onChange, inherit } = picker;
  const { selected, models, levels, defaultEffort, auto, automatic } = options;
  let effortDefault = t("composer.default");
  if (defaultEffort) effortDefault += " (" + effortLabel(defaultEffort, t) + ")";
  return (
    <>
      {inherit && (
        <DropdownMenuItem
          role="menuitemradio"
          aria-checked={inherit.active}
          onSelect={inherit.reset}
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{inherit.label}</span>
          {inherit.active && <Check className="size-3.5 shrink-0" />}
        </DropdownMenuItem>
      )}
      <div className="grid auto-cols-fr grid-flow-col divide-x divide-border">
        <Options
          label={t("composer.selectModelAria")}
          values={["", ...models]}
          selected={selected}
          format={(id) => modelLabel(id, runtime) || automatic}
          choose={(id) => {
            if (!id) return onChange(auto, "");
            onChange(id, resolveEffortForModel(runtime, id, effort));
          }}
        />
        {isModelSelectionAvailable(runtime, model, "") && (levels.length > 0 || effort !== "") && (
          <Options
            label={t("composer.selectEffortAria")}
            values={["", ...new Set(levels.filter(Boolean))]}
            selected={effort}
            format={(level) => effortLabel(level, t) || effortDefault}
            choose={(level) => onChange(model, level)}
          />
        )}
      </div>
    </>
  );
}

function pickerLabels(
  props: ModelPickerProps,
  options: ReturnType<typeof pickerOptions>,
  t: TranslateFn
) {
  const { runtime, runningModel } = props;
  const { selected, builtin, current, valid, automatic } = options;
  let display = modelLabel(selected ?? "", runtime) || automatic;
  if (props.inherit?.active) display = props.inherit.label;
  const running = runningModel && t("composer.runningModel", { model: runningModel });
  const next = running && t("composer.nextModel");
  const warning = !valid && t("composer.modelUnavailable");
  const source = builtin && t("composer.builtinModels");
  const label = [t("composer.selectModelAria"), next, display, current, running, warning, source]
    .filter(Boolean)
    .join(" · ");
  return { label, next, display, running, warning, source };
}

function showPicker(props: ModelPickerProps, options: ReturnType<typeof pickerOptions>) {
  return Boolean(
    props.runtime.models.length ||
    options.levels.length ||
    options.selected ||
    props.effort ||
    options.auto
  );
}

export function ModelPicker(props: ModelPickerProps) {
  const { t } = useI18n();
  const { disabled } = props;
  const options = pickerOptions(props, t);
  const { current, valid } = options;
  if (!showPicker(props, options)) return null;
  const { label, next, display, running, warning, source } = pickerLabels(props, options, t);
  return (
    <DropdownMenu key={[props.runtime.id, props.runtime.mode, Boolean(disabled)].join("/")}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          title={label}
          aria-label={label}
          className={cn(
            "inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] hover:bg-foreground/[0.06] disabled:cursor-default disabled:opacity-50",
            !valid && "text-destructive"
          )}
        >
          {!valid && <TriangleAlert className="size-3.5 shrink-0" />}
          {next && (
            <span className="max-w-[35%] truncate text-xs text-muted-foreground">{next}</span>
          )}
          <span className="min-w-0 truncate font-semibold">{display}</span>
          {current && <span className="max-w-[35%] truncate text-muted-foreground">{current}</span>}
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="top"
        collisionPadding={8}
        className="solir-thin-scroll max-h-[min(70dvh,32rem,var(--radix-dropdown-menu-content-available-height))] w-64 min-w-0 max-w-[calc(100dvw-1rem)] overflow-y-auto has-[fieldset+fieldset]:w-[25rem]"
      >
        {running && <DropdownMenuLabel className="wrap-anywhere">{running}</DropdownMenuLabel>}
        {warning && (
          <DropdownMenuLabel className="text-destructive wrap-anywhere">
            {[display, current, warning].filter(Boolean).join(" · ")}
          </DropdownMenuLabel>
        )}
        {source && <DropdownMenuLabel>{source}</DropdownMenuLabel>}
        <ModelMenu picker={props} options={options} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
