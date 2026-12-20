import { Check, Clock, Trash2 } from "lucide-react";
import type { SandboxProfileSummary, SandboxState } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { runtimeIds } from "../ThreadControls";

export function formatUnixClock(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function resolveFailoverOrder(
  sandbox: SandboxState | null,
  toolId: string
): readonly string[] {
  const existing = sandbox?.failoverOrderByTool?.[toolId];
  if (existing && existing.length > 0) return existing;
  return (sandbox?.profiles ?? []).map((p) => p.id);
}

function resolveDeleteTitle(isDefault: boolean, t: TranslateFn): string {
  if (isDefault) return t("settings.profilesDefaultProtected");
  return t("settings.profilesDeleteAction");
}

function ProfileAuthPills({
  authenticatedTools,
}: {
  readonly authenticatedTools: Readonly<Record<string, boolean>> | undefined;
}) {
  const { t } = useI18n();
  if (!authenticatedTools) return null;
  const entries = runtimeIds.filter((id) => Object.hasOwn(authenticatedTools, id));
  if (entries.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      {entries.map((toolId) => {
        const tool = resolveCliDisplayName(toolId);
        let variant: "ok" | "outline" = "outline";
        let label = t("settings.profilesAuthSignedOut", { tool });
        if (toolId === "agy" || toolId === "claude")
          label = t("settings.profilesAuthUnchecked", { tool });
        if (authenticatedTools[toolId]) {
          variant = "ok";
          label = t("settings.profilesAuthSignedIn", { tool });
        }
        return (
          <Badge key={toolId} variant={variant} data-testid={`solir-profile-auth-pill-${toolId}`}>
            <CliBrandIcon cliId={toolId} className="size-3 shrink-0" />
            <span>{label}</span>
          </Badge>
        );
      })}
    </div>
  );
}

function SandboxProfileRowActions(props: {
  readonly profileId: string;
  readonly isActive: boolean;
  readonly isDefault: boolean;
}) {
  const { profileId, isActive, isDefault } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const deleteTitle = resolveDeleteTitle(isDefault, t);

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      {!isActive && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid={`solir-profile-activate-${profileId}`}
          className="h-7 px-2.5 text-xs"
          onClick={() => void dispatch({ kind: "sandbox.profileSetActive", profileId })}
        >
          {t("settings.profilesSwitchActive")}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={isDefault}
        data-testid={`solir-profile-delete-${profileId}`}
        title={deleteTitle}
        aria-label={deleteTitle}
        className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive disabled:text-muted-foreground"
        onClick={() => {
          if (isDefault) return;
          void dispatch({ kind: "sandbox.profileDelete", id: profileId });
        }}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}

export function SandboxProfileRow(props: {
  readonly profile: SandboxProfileSummary;
  readonly isActive: boolean;
  readonly nowUnix: number;
}) {
  const { profile, isActive, nowUnix } = props;
  const { t } = useI18n();
  const isDefault = profile.id === "default";
  const cooldownUntil = profile.cooldownUntilUnix ?? 0;
  const isCoolingDown = cooldownUntil > nowUnix;

  return (
    <div
      data-testid={`solir-profile-row-${profile.id}`}
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{profile.name}</span>
          {isActive && (
            <Badge variant="ok" data-testid={`solir-profile-active-badge-${profile.id}`}>
              <Check className="size-3" />
              <span>{t("settings.profilesActiveBadge")}</span>
            </Badge>
          )}
          {isCoolingDown && (
            <Badge
              variant="warn"
              data-testid={`solir-profile-cooldown-badge-${profile.id}`}
              title={profile.cooldownReason || undefined}
            >
              <Clock className="size-3" />
              <span>
                {t("settings.profilesCooldownBadge", { time: formatUnixClock(cooldownUntil) })}
              </span>
            </Badge>
          )}
        </div>
        {profile.emailHint && (
          <div className="truncate text-xs text-muted-foreground">{profile.emailHint}</div>
        )}
        <ProfileAuthPills authenticatedTools={profile.authenticatedTools} />
      </div>

      <SandboxProfileRowActions profileId={profile.id} isActive={isActive} isDefault={isDefault} />
    </div>
  );
}
