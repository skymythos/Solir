import { useState } from "react";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { useI18n } from "../../../i18n";
import { useRuntimeIds } from "../../ThreadControls";
import { resolveCliDisplayName } from "../../CliBrandIcon";
import { Button } from "../../ui/button";
import { Input } from "../../ui/primitives";
import { Select, SelectTrigger, SelectValue, SelectItem, SelectContent } from "../../ui/select";

export function ManualToolPath() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const runtimeIds = useRuntimeIds();
  const [toolId, setTool] = useState("claude");
  const [path, setPath] = useState("");
  const tool = useSlice((s) => s.tools.find((c) => c.id === toolId));
  return (
    <details className="rounded-lg border border-border/70 p-3 text-xs">
      <summary className="cursor-pointer font-medium">{t("thread.manualPath")}</summary>
      <form
        className="mt-3 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!path.trim()) return;
          void dispatch({ kind: "tools.setPath", toolId, customPath: path.trim() });
        }}
      >
        <Select
          value={toolId}
          onValueChange={(id) => {
            setTool(id);
            setPath("");
          }}
        >
          <SelectTrigger className="h-8" aria-label={t("composer.selectRuntimeAria")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {runtimeIds.map((id) => (
              <SelectItem key={id} value={id}>
                {resolveCliDisplayName(id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          aria-label={t("thread.manualPath")}
          data-testid="runtime-path"
          value={path}
          placeholder={tool?.customPath || "/path/to/" + toolId}
          onChange={(e) => setPath(e.target.value)}
          className="h-8 min-w-36 flex-1 font-mono text-xs"
        />
        <Button type="submit" size="sm" disabled={!path.trim()}>
          {t("thread.tools")}
        </Button>
      </form>
      {tool?.customPath && (
        <div className="mt-2 font-mono break-all text-muted-foreground">{tool.customPath}</div>
      )}
    </details>
  );
}
