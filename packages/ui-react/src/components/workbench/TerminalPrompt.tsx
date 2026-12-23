import { useState } from "react";
import type { TerminalSource } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";
import type { TerminalModel } from "./useTerminalSurface";
import { cn } from "../../lib/utils";

function sourceName(source: TerminalSource, roots: readonly TerminalSource[]) {
  if (!roots.some((s) => s !== source && s.name === source.name)) return source.name;
  if (
    source.detail &&
    !roots.some((s) => s !== source && s.name === source.name && s.detail === source.detail)
  )
    return [source.name, source.detail].join(" · ");
  const leaf = source.cwd.split(/[\\/]/).at(-1) || source.cwd;
  return [source.name, leaf].join(" · ");
}

export function TerminalPrompt({ m }: { m: TerminalModel }) {
  const { t } = useI18n();
  const { roots } = m;
  if (!m.hint || m.find.open || m.terminal.failed) return null;
  let instruction = t("terminal.sourceAlt");
  if (/mac/i.test(navigator.platform)) instruction = t("terminal.sourceMac");
  return (
    <div className="pointer-events-none absolute inset-x-4 bottom-3 top-[var(--terminal-hint-top,60px)] flex flex-col">
      <fieldset
        aria-label={t("terminal.sourceLabel")}
        className="pointer-events-auto flex w-fit min-w-0 max-w-full flex-col gap-3 overflow-y-auto text-sm leading-5 text-muted-foreground select-none"
      >
        <span>{t("terminal.sources")}</span>
        <div className="flex flex-col gap-1">
          {roots.map((root, i) => {
            const current = root.cwd === m.session.cwd;
            let location: "location" | undefined;
            if (current) location = "location";
            return (
              <button
                key={root.cwd}
                type="button"
                aria-current={location}
                title={root.cwd}
                className={cn(
                  "flex w-fit min-w-0 max-w-full cursor-pointer items-baseline gap-3 text-start underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring",
                  current && "underline"
                )}
                disabled={m.opening}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => m.openSource(root)}
              >
                <span className="w-4 shrink-0 text-end tabular-nums">{i + 1}</span>
                <span className="min-w-0 truncate">{sourceName(root, roots)}</span>
              </button>
            );
          })}
        </div>
        <span>{instruction}</span>
      </fieldset>
    </div>
  );
}

export function SourceWarning({ m }: { m: TerminalModel }) {
  const { t } = useI18n();
  const [dismissed, dismiss] = useState<string>();
  if (!m.outside || dismissed === m.session.sessionId) return null;
  return (
    <output className="m-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 p-2 text-xs">
      <span className="me-auto">{t("terminal.sourceLeft")}</span>
      <Button size="sm" variant="ghost" onClick={() => dismiss(m.session.sessionId)}>
        {t("terminal.dismiss")}
      </Button>
      <Button size="sm" onClick={m.launch}>
        {t("terminal.openNew")}
      </Button>
    </output>
  );
}
