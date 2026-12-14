import { Lock, Sparkles } from "lucide-react";
import { isSessionCliLocked } from "@solir/stave";
import type { CLIRuntimeInfo } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "./CliBrandIcon";
import {
  AttachmentPills,
  AttachmentUploadButton,
  PermissionModeSelect,
} from "./ComposerAttachmentControls";
import { ComposerMaasSwitch } from "./ComposerMaasSwitch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export { AttachmentPills, AttachmentUploadButton, PermissionModeSelect };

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

function resolveCliOptions(
  clis: readonly CLIRuntimeInfo[],
  selectedCli: string
): ReadonlyArray<{ readonly id: string; readonly name: string }> {
  if (clis.length > 0) {
    return clis.map((c) => ({ id: c.id, name: resolveCliDisplayName(c.id, c.name) }));
  }
  return [{ id: selectedCli, name: resolveCliDisplayName(selectedCli) }];
}

function formatDefaultLabel(defaultWord: string, value: string | undefined): string {
  if (value) return `${defaultWord} (${value})`;
  return defaultWord;
}

function unwrapDefaultValue(val: string): string {
  if (val === DEFAULT_VALUE) return "";
  return val;
}

function CliSelect() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const clis = useSlice((s) => s.clis);
  const selectedCli = useSlice((s) => s.selectedCli);
  const cliLocked = useSlice(isSessionCliLocked);
  const options = resolveCliOptions(clis, selectedCli);
  const activeOption = options.find((o) => o.id === selectedCli);
  const activeLabel = activeOption?.name ?? resolveCliDisplayName(selectedCli);

  if (cliLocked) {
    return (
      <span
        data-cli-locked="true"
        aria-label={t("composer.selectRuntimeAria")}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-foreground/85"
      >
        <CliBrandIcon cliId={selectedCli} className="size-3.5 shrink-0" />
        <span className="max-w-[82px] truncate">{activeLabel}</span>
        <Lock className="size-2.5 text-muted-foreground/70" aria-hidden="true" />
      </span>
    );
  }

  return (
    <Select
      value={selectedCli}
      onValueChange={(value) => void dispatch({ kind: "nav.setCli", cli: value })}
    >
      <SelectTrigger
        aria-label={t("composer.selectRuntimeAria")}
        className="h-7 shrink-0 gap-1 border-transparent bg-transparent px-1.5 text-[11.5px] whitespace-nowrap text-foreground/85 shadow-none hover:bg-foreground/[0.06] [&>span]:truncate"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.id} value={opt.id}>
            <span className="inline-flex items-center gap-1.5">
              <CliBrandIcon cliId={opt.id} className="size-3.5 shrink-0" />
              <span>{opt.name}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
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
        className="h-7 min-w-[64px] max-w-[144px] shrink-0 gap-1 border-transparent bg-transparent px-1.5 text-[11.5px] whitespace-nowrap text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground [&>span]:truncate"
      >
        <Sparkles className="size-3 shrink-0 opacity-70" />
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
        className="h-7 shrink-0 gap-0.5 border-transparent bg-transparent px-1.5 text-[11.5px] whitespace-nowrap text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground"
      >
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
      <CliSelect />
      <ComposerMaasSwitch activeCli={activeCli} />
      <ModelSelect activeCli={activeCli} />
      <EffortSelect activeCli={activeCli} />
    </>
  );
}
