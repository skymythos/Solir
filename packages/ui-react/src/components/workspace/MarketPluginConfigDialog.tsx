import { useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import type { PluginEntryItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  buildInitialConfigValues,
  NonSecretFieldRow,
  SecretFieldRow,
  TestResultBanner,
} from "./MarketPluginConfigFields";
import { PluginBrandIcon } from "./PluginBrandIcon";

function PluginConfigFooter(props: {
  readonly pluginId: string;
  readonly loading: boolean;
  readonly dirty: boolean;
  readonly onClose: () => void;
  readonly onSave: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <DialogFooter className="flex-wrap justify-between gap-2 sm:justify-between">
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.loading}
          onClick={() =>
            void dispatch({ kind: "plugins.testConnection", pluginId: props.pluginId })
          }
        >
          {props.loading && <Loader2 className="size-3 animate-spin" />}
          <span>{t("market.pluginTestConnection")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.loading}
          onClick={() => void dispatch({ kind: "plugins.reconnect", pluginId: props.pluginId })}
        >
          <RefreshCw className="size-3" />
          <span>{t("market.pluginReconnect")}</span>
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={props.onClose}>
          {props.dirty && t("market.pluginConfigCancel")}
          {!props.dirty && t("market.pluginConfigClose")}
        </Button>
        <Button type="button" size="sm" disabled={props.loading} onClick={props.onSave}>
          {t("market.pluginSaveConfig")}
        </Button>
      </div>
    </DialogFooter>
  );
}

export function MarketPluginConfigDialog(props: {
  readonly plugin: PluginEntryItem;
  readonly onClose: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const loading = useSlice((s) => s.extensibilityLoading);
  const testResult = useSlice((s) => s.pluginTestResults[props.plugin.id]);
  const [values, setValues] = useState<Record<string, string>>(() =>
    buildInitialConfigValues(props.plugin)
  );
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});

  const configuredRefs = props.plugin.runtimeStatus?.configuredRefs ?? {};
  const configuredSecrets = useSlice((s) => s.configuredSecrets);
  const graph = useStaveGraph();
  const initialValues = buildInitialConfigValues(props.plugin);
  const dirty =
    Object.values(secretDrafts).some(Boolean) ||
    Object.entries(values).some(([key, value]) => value !== initialValues[key]);

  const handleSave = async () => {
    const current = graph.getState().plugins.find((plugin) => plugin.id === props.plugin.id);
    await dispatch({
      kind: "plugins.configure",
      pluginId: props.plugin.id,
      configValues: values,
      secretDrafts,
    });
    if (graph.getState().plugins.find((plugin) => plugin.id === props.plugin.id) !== current)
      setSecretDrafts({});
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <PluginBrandIcon pluginId={props.plugin.id} size="sm" />
            <DialogTitle className="text-base">
              {t("market.pluginConfigTitle", { name: props.plugin.name })}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs">{t("market.pluginConfigDesc")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto py-1">
          {props.plugin.configSchema.map((field) => {
            if (field.kind === "secret") {
              const ref = field.keychainRef ?? "";
              return (
                <SecretFieldRow
                  key={field.key}
                  field={field}
                  configured={configuredSecrets[ref] ?? Boolean(configuredRefs[ref])}
                  draftValue={secretDrafts[field.key] ?? ""}
                  onDraftChange={(next) =>
                    setSecretDrafts((prev) => ({ ...prev, [field.key]: next }))
                  }
                  onClearSecret={(targetRef) =>
                    void dispatch({ kind: "secrets.delete", key: targetRef })
                  }
                />
              );
            }
            return (
              <NonSecretFieldRow
                key={field.key}
                field={field}
                value={values[field.key] ?? ""}
                onChange={(next) => setValues((prev) => ({ ...prev, [field.key]: next }))}
              />
            );
          })}
          <TestResultBanner result={testResult} />
        </div>

        <PluginConfigFooter
          pluginId={props.plugin.id}
          dirty={dirty}
          loading={loading}
          onClose={props.onClose}
          onSave={() => void handleSave()}
        />
      </DialogContent>
    </Dialog>
  );
}
