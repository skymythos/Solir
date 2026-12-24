import { effortLabel, modelLabel } from "../lib/engineLabels";
import { Check, ChevronDown } from "lucide-react";
import { resolveModelEffortLevels, runtimeModel, sessionRuntime } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { AttachmentPills, AttachmentUploadButton } from "./ComposerAttachmentControls";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./ui/dropdown-menu";

export { AttachmentPills, AttachmentUploadButton };

function EngineOptions({
  label,
  options,
  selected,
  defaultValue,
  format,
  choose,
}: {
  label: string;
  options: readonly string[];
  selected: string;
  defaultValue: string;
  format: (value: string) => string;
  choose: (value: string) => void;
}) {
  const { t } = useI18n();
  if (!options.length) return null;
  let fallback = t("composer.default");
  if (defaultValue) fallback += " (" + format(defaultValue) + ")";
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {["", ...options.filter(Boolean)].map((value) => (
        <DropdownMenuItem key={value} onSelect={() => choose(value)}>
          <span className="flex-1">{format(value) || fallback}</span>
          {value === selected && <Check className="size-3.5" />}
        </DropdownMenuItem>
      ))}
    </>
  );
}

function modelChoice(value: string) {
  if (value === "auto") return "";
  return value;
}

function effectiveEffort(levels: readonly string[], defaultLevel: string, selected: string) {
  const defaultEffort = (levels.includes(defaultLevel) && defaultLevel) || "";
  const current = effortLabel((levels.includes(selected) && selected) || defaultEffort);
  return { current, defaultEffort };
}

export function ComposerEngineControls() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const session = useSlice((s) => s.sessions.find((item) => item.id === s.activeSessionId));
  const cli = useSlice((s) => s.clis.find((entry) => entry.id === s.selectedCli));
  const selected = useSlice((s) => s.selectedModel);
  const effort = useSlice((s) => s.selectedEffort);
  const active = sessionRuntime(cli, session, selected);
  const model = runtimeModel(active, selected);
  const levels = resolveModelEffortLevels(active, model);
  if (!active || (!active.models.length && !levels.length)) return null;
  const { current, defaultEffort } = effectiveEffort(levels, active.defaultEffort, effort);
  const display = modelLabel(modelChoice(model) || t("composer.default"));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={[t("composer.selectModelAria"), display, current].join(" ")}
          className="inline-flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] hover:bg-foreground/[0.06]"
        >
          <span className="truncate font-semibold">{display}</span>
          {current && <span className="shrink-0 text-muted-foreground">{current}</span>}
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="top"
        className="solir-thin-scroll max-h-[min(60dvh,420px)] min-w-52 overflow-y-auto"
      >
        <EngineOptions
          label={t("composer.selectModelAria")}
          options={active.models.filter((id) => id !== "auto")}
          selected={modelChoice(selected)}
          defaultValue={modelChoice(active.defaultModel)}
          format={modelLabel}
          choose={(value) => void dispatch({ kind: "nav.setModel", model: value })}
        />
        {active.models.length > 0 && levels.length > 0 && <DropdownMenuSeparator />}
        <EngineOptions
          label={t("composer.selectEffortAria")}
          options={levels}
          selected={effort}
          defaultValue={defaultEffort}
          format={effortLabel}
          choose={(value) => void dispatch({ kind: "nav.setEffort", effort: value })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
