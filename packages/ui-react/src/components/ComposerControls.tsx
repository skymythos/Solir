import { Brain } from "lucide-react";
import type { CLIRuntimeInfo } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { AttachmentPills, AttachmentUploadButton } from "./ComposerAttachmentControls";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export { AttachmentPills, AttachmentUploadButton };

const DEFAULT_VALUE = "__default__";

function resolveActiveEfforts(
  activeCli: CLIRuntimeInfo | undefined,
  model: string
): readonly string[] {
  if (!activeCli) return [];
  const activeModel = model || activeCli.defaultModel;
  if (Object.hasOwn(activeCli.modelEffortLevels, activeModel)) {
    return activeCli.modelEffortLevels[activeModel] ?? [];
  }
  return activeCli.effortLevels;
}

function formatDefaultLabel(defaultWord: string, value: string | undefined): string {
  if (value) return `${defaultWord} (${value})`;
  return defaultWord;
}

function unwrapDefaultValue(val: string): string {
  if (val === DEFAULT_VALUE) return "";
  return val;
}

function ModelSelect({ activeCli }: { activeCli: CLIRuntimeInfo | undefined }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const selectedModel = useSlice((s) => s.selectedModel);
  const models = activeCli?.models ?? [];
  if (models.length === 0) return null;

  const defaultLabel = formatDefaultLabel(t("composer.default"), activeCli?.defaultModel);
  return (
    <Select
      value={selectedModel || DEFAULT_VALUE}
      onValueChange={(val) =>
        void dispatch({ kind: "nav.setModel", model: unwrapDefaultValue(val) })
      }
    >
      <SelectTrigger
        aria-label={t("composer.selectModelAria")}
        title={selectedModel || defaultLabel}
        className="solir-composer-model h-7 min-w-[54px] max-w-[180px] gap-1 border-transparent bg-transparent px-1.5 text-xs whitespace-nowrap text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground [&>span]:truncate"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT_VALUE}>{defaultLabel}</SelectItem>
        {models.map((m) => (
          <SelectItem key={m} value={m}>
            {m}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function EffortSelect({ activeCli }: { activeCli: CLIRuntimeInfo | undefined }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedEffort = useSlice((s) => s.selectedEffort);
  const efforts = resolveActiveEfforts(activeCli, selectedModel);
  if (efforts.length === 0) return null;

  let defaultEffort: string | undefined;
  if (activeCli?.defaultEffort && efforts.includes(activeCli.defaultEffort)) {
    defaultEffort = activeCli.defaultEffort;
  }
  const defaultLabel = formatDefaultLabel(t("composer.default"), defaultEffort);
  return (
    <Select
      value={selectedEffort || DEFAULT_VALUE}
      onValueChange={(val) =>
        void dispatch({ kind: "nav.setEffort", effort: unwrapDefaultValue(val) })
      }
    >
      <SelectTrigger
        aria-label={t("composer.selectEffortAria")}
        title={selectedEffort || defaultLabel}
        className="solir-composer-effort h-7 min-w-[56px] max-w-32 [&>span]:truncate gap-1 border-transparent bg-transparent px-1.5 text-xs whitespace-nowrap text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <Brain className="size-3.5 shrink-0" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT_VALUE}>{defaultLabel}</SelectItem>
        {efforts.map((lvl) => (
          <SelectItem key={lvl} value={lvl}>
            {lvl}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ComposerEngineControls() {
  const clis = useSlice((s) => s.clis);
  const selectedCli = useSlice((s) => s.selectedCli);
  const activeCli = clis.find((c) => c.id === selectedCli);

  return (
    <>
      <ModelSelect activeCli={activeCli} />
      <EffortSelect activeCli={activeCli} />
    </>
  );
}
