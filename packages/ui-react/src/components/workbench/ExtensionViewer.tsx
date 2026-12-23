import { Loader2 } from "lucide-react";
import type { ViewerState } from "@solir/stave";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";
import type { FileExtensions } from "./useFileExtensions";
import { ViewerIcon } from "./FileViewerMenu";
import { ViewerTable } from "./ViewerTable";
import { ViewerTree } from "./ViewerTree";

interface Props {
  model: FileExtensions;
  viewer: ViewerState;
  path: string;
}
function ViewerActions({ model, viewer }: Pick<Props, "model" | "viewer">) {
  const { t } = useI18n();
  const { selected, builtin, allow, choose } = model;
  const ask = viewer.status === "ask" && selected;
  const stale = viewer.status === "failed" && viewer.reason === "stale";
  return (
    <div className="flex w-full flex-col gap-2">
      {ask && (
        <>
          <Button type="button" onClick={() => allow("always")}>
            {t("extension.always")}
          </Button>
          <Button type="button" variant="secondary" onClick={() => allow("once")}>
            {t("extension.once")}
          </Button>
        </>
      )}
      {viewer.status === "failed" && selected && !stale && (
        <Button type="button" onClick={() => choose(selected.key)}>
          {t("extension.retry")}
        </Button>
      )}
      <Button type="button" variant="secondary" onClick={builtin}>
        {t("extension.fallback")}
      </Button>
    </div>
  );
}

function ViewerTitle({ model, viewer }: Pick<Props, "model" | "viewer">) {
  const { t } = useI18n();
  if (viewer.status === "loading") return t("files.loading");
  if (viewer.status === "ask" && model.selected)
    return t("extension.allowTitle", {
      plugin: model.selected.plugin,
      extension: model.selected.extension,
    });
  if (viewer.status === "failed" && viewer.reason === "stale") return t("extension.stale");
  return t("extension.failed");
}
function ViewerMessage({ model, viewer, path }: Props) {
  const { selected } = model;
  const loading = viewer.status === "loading";
  return (
    <div className="flex min-h-0 w-full flex-1 overflow-y-auto p-5">
      <section
        className="m-auto flex w-full max-w-md flex-col items-center gap-4 text-center"
        data-testid="solir-extension-prompt"
      >
        {loading && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
        {!loading && (
          <ViewerIcon extension={selected?.extension} className="size-8 text-foreground" />
        )}
        <h3 className="text-[15px] leading-snug font-medium wrap-anywhere" aria-live="polite">
          <ViewerTitle model={model} viewer={viewer} />
        </h3>
        {!loading && (
          <bdi className="w-full rounded-md bg-secondary px-3 py-2 font-mono text-xs leading-relaxed wrap-anywhere text-muted-foreground select-text">
            {path}
          </bdi>
        )}
        <ViewerActions model={model} viewer={viewer} />
      </section>
    </div>
  );
}

export function ExtensionViewer(props: Props) {
  const { viewer } = props;
  if (viewer.status !== "ready") return <ViewerMessage {...props} />;
  if (viewer.format === "table") return <ViewerTable content={viewer.content} />;
  if (viewer.format === "json") return <ViewerTree content={viewer.content} />;
  return (
    <pre className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap select-text">
      {viewer.content}
    </pre>
  );
}
