import type { CLIRuntimeInfo } from "@solir/protocol";
import type { MessageKey, TranslateFn } from "../i18n";

const effortKeys = new Map<string, MessageKey>([
  ["minimal", "composer.effortMinimal"],
  ["low", "composer.effortLow"],
  ["medium", "composer.effortMedium"],
  ["high", "composer.effortHigh"],
  ["xhigh", "composer.effortXhigh"],
  ["max", "composer.effortMax"],
  ["ultra", "composer.effortUltra"],
  ["persistent", "composer.effortPersistent"],
  ["none", "composer.effortNone"],
]);

export function effortLabel(value: string, t?: TranslateFn) {
  const key = effortKeys.get(value);
  if (t && key) return t(key);
  if (value === "xhigh") return "Extra high";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function modelLabel(value: string, runtime?: CLIRuntimeInfo) {
  if (runtime?.mode !== "maas") {
    const option = runtime?.capabilities?.modelOptions.find((entry) => entry.model === value);
    if (option?.displayName) return option.displayName;
  }
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/i.exec(value);
  if (claude && claude[1]) return effortLabel(claude[1]) + " " + claude[2] + "." + claude[3];
  return value.replace(/^gpt-/i, "GPT-");
}

export function modelChoiceLabel(
  choice: { readonly model?: string; readonly effort?: string; readonly toolId?: string },
  runtime: CLIRuntimeInfo | undefined,
  t: TranslateFn
) {
  let label = t("maas.protoAuto");
  if (choice.model && choice.model !== "auto") {
    let source;
    if (!choice.toolId || choice.toolId === runtime?.id) source = runtime;
    label = modelLabel(choice.model, source);
  }
  if (choice.effort) label += " · " + effortLabel(choice.effort, t);
  return label;
}
