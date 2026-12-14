import { Bot } from "lucide-react";
import type { SubagentActivityItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { ScrollArea } from "../ui/primitives";
import {
  ChildThreadPreviewSection,
  SUBAGENT_STATUS_META,
  SubagentMetricsRow,
  SubagentToolTraceSection,
} from "./SubagentInspectorSections";

export { SUBAGENT_STATUS_META };

export function SubagentInspectorDrawer({
  item,
  onClose,
}: {
  readonly item: SubagentActivityItem | null;
  readonly onClose: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (!item) return null;

  const statusMeta = SUBAGENT_STATUS_META[item.status];
  const toolCalls = item.toolCalls ?? [];

  const handleOpenChildThread = (sessionId: string) => {
    void dispatch({ kind: "session.select", sessionId });
    onClose();
  };

  return (
    <Dialog
      open={Boolean(item)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        data-testid="solir-subagent-inspector-drawer"
        className="left-auto right-0 top-0 bottom-0 flex h-full w-full max-w-[480px] translate-x-0 translate-y-0 flex-col gap-0 rounded-none rounded-l-2xl border-y-0 border-r-0 p-0"
      >
        <DialogHeader className="border-b border-border/75 px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <Bot className="size-4 shrink-0 text-primary" />
            <DialogTitle className="text-base">{item.role}</DialogTitle>
            <Badge variant={statusMeta.variant} className="text-[10.5px]">
              {t(statusMeta.labelKey)}
            </Badge>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            {item.toolId && <Badge variant="secondary">{item.toolId}</Badge>}
            {item.model && <Badge variant="outline">{item.model}</Badge>}
          </div>
          <DialogDescription className="mt-1 text-xs">{t("subagent.drawerDesc")}</DialogDescription>
        </DialogHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-4 p-5">
            <SubagentMetricsRow item={item} />

            {item.prompt && (
              <section data-testid="solir-subagent-prompt" className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("subagent.promptLabel")}
                </div>
                <div className="rounded-xl border border-border/75 bg-secondary/40 px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
                  {item.prompt}
                </div>
              </section>
            )}

            {toolCalls.length > 0 && <SubagentToolTraceSection toolCalls={toolCalls} />}

            {item.summary && (
              <section data-testid="solir-subagent-summary" className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("subagent.summaryLabel")}
                </div>
                <p className="m-0 rounded-xl border border-border/75 bg-secondary/35 px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
                  {item.summary}
                </p>
              </section>
            )}

            {item.output && (
              <section data-testid="solir-subagent-output" className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("subagent.outputLabel")}
                </div>
                <pre className="m-0 max-h-56 overflow-auto rounded-xl border border-border/75 bg-background/80 px-3 py-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
                  {item.output}
                </pre>
              </section>
            )}

            {item.childSessionId && (
              <ChildThreadPreviewSection
                childSessionId={item.childSessionId}
                onOpenThread={handleOpenChildThread}
              />
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
