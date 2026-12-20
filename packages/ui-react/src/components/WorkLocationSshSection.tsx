import { Check, Server } from "lucide-react";
import type { ExecutionEnvironmentName, SshHostProfileItem } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { Separator } from "./ui/primitives";

const SSH_DOT_COLOR_MAP: Readonly<Record<string, string>> = {
  connected: "var(--ok)",
  connecting: "var(--warn)",
  error: "var(--destructive)",
};

export function sshDotColor(state: string): string {
  return SSH_DOT_COLOR_MAP[state] ?? "var(--muted-foreground)";
}

function rowSelectedClass(selected: boolean): string {
  if (selected) return "bg-accent font-medium text-foreground";
  return "hover:bg-secondary/80 text-foreground";
}

export function SshHostMenuSection({
  targetEnv,
  sshHosts,
  activeSshHostId,
  onSelectSshHost,
}: {
  targetEnv: ExecutionEnvironmentName;
  sshHosts: readonly SshHostProfileItem[];
  activeSshHostId: string;
  onSelectSshHost: (hostId: string) => void;
}) {
  const { t } = useI18n();
  if (sshHosts.length === 0) return null;
  return (
    <>
      <Separator />
      <div className="px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
        {t("ssh.title")}
      </div>
      {sshHosts.map((host) => {
        const isSelected = targetEnv === "ssh" && activeSshHostId === host.id;
        return (
          <button
            key={host.id}
            type="button"
            onClick={() => onSelectSshHost(host.id)}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
              rowSelectedClass(isSelected)
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Server className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{host.name || host.host}</span>
            </span>
            {isSelected && <Check className="size-3.5 shrink-0 text-primary" />}
          </button>
        );
      })}
    </>
  );
}
