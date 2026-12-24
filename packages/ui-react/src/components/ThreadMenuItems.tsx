import { Copy, Download, ExternalLink, Link2, X } from "lucide-react";
import { threadLink } from "@solir/stave";
import type { SessionSummary } from "@solir/protocol";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu";

export function ThreadMenuItems({ session }: { session: SessionSummary }) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const sessionId = session.id;
  const href = threadLink(sessionId);
  if (session.sshHostId || session.executionEnv === "remote" || session.sideChat) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {graph.desktop.detachTab && (
        <DropdownMenuItem
          onSelect={() => void dispatch({ kind: "conversation.open", href, window: true })}
        >
          <ExternalLink />
          {t("transcript.window")}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        onSelect={() => void dispatch({ kind: "ui.copyText", text: href, label: session.title })}
      >
        <Link2 />
        {t("transcript.link")}
      </DropdownMenuItem>
      {session.revision && session.eventCount > 0 && <TranscriptItems sessionId={sessionId} />}
    </>
  );
}

function TranscriptItems({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const { desktop } = useStaveGraph();
  const dispatch = useDispatch();
  const progress = useSlice((s) => s.transcript);
  const busy = useSlice((s) => !!s.streamingBySession[sessionId]);
  const issue = (action: "save" | "copy" | "cancel") =>
    void dispatch({ kind: "conversation.export", sessionId, action });
  if (progress?.id === sessionId && !progress.delivering)
    return (
      <DropdownMenuItem onSelect={() => issue("cancel")}>
        <X />
        {t("transcript.cancel")}
      </DropdownMenuItem>
    );
  return (
    <>
      <DropdownMenuItem disabled={busy || !!progress} onSelect={() => issue("copy")}>
        <Copy />
        {t("transcript.copy")}
      </DropdownMenuItem>
      {desktop.file?.saveCopy && (
        <DropdownMenuItem disabled={busy || !!progress} onSelect={() => issue("save")}>
          <Download />
          {t("transcript.save")}
        </DropdownMenuItem>
      )}
    </>
  );
}
