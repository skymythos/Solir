import { useState } from "react";
import { Users } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { AddSandboxProfileForm, FailoverToggleSection } from "./SandboxProfilesFailover";
import { SandboxProfileRow, resolveImportToolId } from "./SandboxProfilesParts";

export function SandboxProfilesCard() {
  const { t } = useI18n();
  const sandbox = useSlice((s) => s.sandbox);
  const tools = useSlice((s) => s.tools);
  const selectedCli = useSlice((s) => s.selectedCli);
  const [nowUnix] = useState(() => Math.floor(Date.now() / 1000));
  const profiles = sandbox?.profiles ?? [];
  const activeProfileId = sandbox?.activeProfileId || "default";
  const installedTools = tools.filter((tool) => tool.installed);
  const importToolId = resolveImportToolId(tools, selectedCli);

  return (
    <section data-testid="solir-sandbox-profiles-card" className="space-y-3">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Users className="size-4 text-primary" />
          <h3 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("settings.profilesTitle")}
          </h3>
        </div>
        <p className="text-[13px] text-muted-foreground">{t("settings.profilesDesc")}</p>
      </div>

      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {profiles.map((profile) => (
          <SandboxProfileRow
            key={profile.id}
            profile={profile}
            isActive={profile.id === activeProfileId}
            importToolId={importToolId}
            nowUnix={nowUnix}
          />
        ))}
        <AddSandboxProfileForm />
        <FailoverToggleSection sandbox={sandbox} installedTools={installedTools} />
      </div>
    </section>
  );
}
