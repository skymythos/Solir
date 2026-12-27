import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import type { SandboxState, ToolEntrySummary } from "@solir/protocol";
import { useI18n } from "../../../i18n";
import { useDispatch } from "../../../primitives/StaveContext";
import { CliBrandIcon } from "../../CliBrandIcon";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input, Switch } from "../../ui/primitives";
import { resolveFailoverOrder } from "./SandboxProfilesParts";

export function AddSandboxProfileForm() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [emailHint, setEmailHint] = useState("");

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;
    let cleanEmail: string | undefined;
    if (emailHint.trim()) cleanEmail = emailHint.trim();
    void dispatch({
      kind: "sandbox.profileUpsert",
      name: cleanName,
      emailHint: cleanEmail,
    });
    setName("");
    setEmailHint("");
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-2 px-4 py-3">
      <div className="text-xs font-medium text-foreground">{t("settings.profilesAddTitle")}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          data-testid="solir-profile-name-input"
          aria-label={t("settings.profilesNamePlaceholder")}
          placeholder={t("settings.profilesNamePlaceholder")}
          className="h-8 min-w-[160px] flex-1 text-xs"
        />
        <Input
          value={emailHint}
          onChange={(e) => setEmailHint(e.target.value)}
          data-testid="solir-profile-email-input"
          aria-label={t("settings.profilesEmailPlaceholder")}
          placeholder={t("settings.profilesEmailPlaceholder")}
          className="h-8 min-w-[160px] flex-1 text-xs"
        />
        <Button
          type="submit"
          size="sm"
          disabled={!name.trim()}
          data-testid="solir-profile-add-btn"
          className="h-8 shrink-0 gap-1 px-3 text-xs"
        >
          <Plus className="size-3.5" />
          <span>{t("settings.profilesAddButton")}</span>
        </Button>
      </div>
    </form>
  );
}

export function FailoverToggleSection({
  sandbox,
  installedTools,
}: {
  readonly sandbox: SandboxState | null;
  readonly installedTools: readonly ToolEntrySummary[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const autoSwitchByTool = sandbox?.autoSwitchByTool ?? {};

  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {t("settings.profilesFailoverTitle")}
        </span>
        <Badge variant="outline">{t("settings.profilesOptInBadge")}</Badge>
      </div>

      {installedTools.length === 0 && (
        <p className="text-xs text-muted-foreground">{t("settings.profilesFailoverEmpty")}</p>
      )}

      {installedTools.length > 0 && (
        <div className="space-y-2">
          {installedTools.map((tool) => (
            <div
              key={tool.id}
              data-testid={`solir-profile-failover-row-${tool.id}`}
              className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-secondary/35 px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <CliBrandIcon cliId={tool.id} className="size-3.5 shrink-0" />
                <span className="truncate text-xs font-medium text-foreground">{tool.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {t("settings.profilesAutoSwitchLabel")}
                </span>
              </div>
              <Switch
                data-testid={`solir-profile-failover-switch-${tool.id}`}
                aria-label={t("settings.profilesAutoSwitchAria", { tool: tool.name })}
                checked={Boolean(autoSwitchByTool[tool.id])}
                onCheckedChange={(checked) =>
                  void dispatch({
                    kind: "sandbox.profileSetFailover",
                    toolId: tool.id,
                    autoSwitch: checked,
                    failoverProfileIds: resolveFailoverOrder(sandbox, tool.id),
                  })
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
