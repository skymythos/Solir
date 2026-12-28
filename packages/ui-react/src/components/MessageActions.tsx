import { useDispatch, useSlice } from "../primitives/StaveContext";
import { openTurn } from "../lib/turnTab";
import { GitBranch, RefreshCw, CornerUpLeft, FileDiff } from "lucide-react";
import { AnswerFeedback } from "./NoteActions";
import { ResponseChoice } from "./ResponseChoice";
import { CopyButton } from "./CopyButton";
import { MessageSquarePlus, Pencil, Quote, RotateCcw } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { cn } from "../lib/utils";
import { ProjectDecisionAction } from "./ProjectDecisionAction";
import type { TranslateFn } from "../i18n";
import { Button } from "./ui/button";

type MessageProps = { readonly block: StreamBlock; readonly t: TranslateFn };
function ViewTurn({ block, t }: MessageProps) {
  const dispatch = useDispatch();
  const row = useSlice((s) => s.sessions.find((x) => x.id === block.sessionId));
  const user = block.role === "user";
  const turnId = block.meta?.turnId;
  const hasDiff = useSlice((s) =>
    s.blockDescriptorsBySession[block.sessionId]?.some(
      (entry) => entry.turnId === turnId && entry.kind === "diff"
    )
  );
  return (
    <>
      {" "}
      {turnId && !user && hasDiff && row?.projectId && (
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          title={t("review.viewTurn")}
          aria-label={t("review.viewTurn")}
          onClick={() => openTurn(dispatch, t, { id: turnId, sessionId: block.sessionId })}
        >
          <FileDiff />
        </Button>
      )}
    </>
  );
}
function HistoryActions({ block, t }: MessageProps) {
  const dispatch = useDispatch();
  const canFork = useSlice(
    (s) => !s.embeddedProjectThread && !s.sessions.find((x) => x.id === block.sessionId)?.sideChat
  );
  const user = block.role === "user";
  const local = useSlice((s) => {
    const session = s.sessions.find((x) => x.id === block.sessionId);
    return Boolean(
      session?.revision &&
      !session.archived &&
      !session.sshHostId &&
      session.executionEnv !== "remote" &&
      block.meta?.eventSeq
    );
  });
  const active = useSlice((s) => !!s.streamingBySession[block.sessionId]);
  return (
    <>
      {" "}
      {local && !user && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("history.rerun")}
          aria-label={t("history.rerun")}
          disabled={active}
          onClick={() =>
            void dispatch({ kind: "history.action", action: "retry", blockId: block.id })
          }
        >
          <RefreshCw />
        </Button>
      )}
      {local && canFork && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("history.forkFrom")}
          aria-label={t("history.forkFrom")}
          onClick={() =>
            void dispatch({ kind: "history.action", action: "fork", blockId: block.id })
          }
        >
          <GitBranch />
        </Button>
      )}
    </>
  );
}
function SideActions({
  block,
  t,
  onOpenSideChat,
}: MessageProps & { readonly onOpenSideChat?: () => void }) {
  const dispatch = useDispatch();
  const row = useSlice((s) => s.sessions.find((x) => x.id === block.sessionId));
  const embedded = useSlice((s) => s.embeddedProjectThread);
  if (embedded) return null;
  const user = block.role === "user";
  return (
    <>
      {" "}
      {onOpenSideChat && !row?.sideChat && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("stream.sideChatFollowup")}
          aria-label={t("stream.sideChatFollowup")}
          onClick={onOpenSideChat}
        >
          <MessageSquarePlus />
        </Button>
      )}
      {row?.sideChat && !user && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("sidechat.copyAnswer")}
          title={t("sidechat.copyAnswer")}
          onClick={() => void dispatch({ kind: "sidechat.append", blockId: block.id })}
        >
          <CornerUpLeft />
        </Button>
      )}
    </>
  );
}
function hasVersions(block: StreamBlock) {
  return block.role === "user" && (block.meta?.responseCount ?? 0) > 1;
}
export function MessageActions({
  block,
  t,
  onQuote,
  onEdit,
  onOpenSideChat,
  onRevert,
}: {
  readonly block: StreamBlock;
  readonly t: TranslateFn;
  readonly onQuote: () => void;
  readonly onEdit?: () => void;
  readonly onOpenSideChat?: () => void;
  readonly onRevert?: () => void;
}) {
  const user = block.role === "user";
  const variants = hasVersions(block);
  return (
    <div
      className={cn(
        "flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
        variants && "opacity-100",
        !user && "-ml-1.5"
      )}
    >
      {variants && <ResponseChoice block={block} />}
      <CopyButton content={block.content} />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title={t("stream.quote")}
        aria-label={t("stream.quote")}
        onClick={onQuote}
      >
        <Quote />
      </Button>
      <AnswerFeedback block={block} />
      <ProjectDecisionAction block={block} />
      {onEdit && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("stream.editMessage")}
          aria-label={t("stream.editMessage")}
          data-testid="solir-user-edit-btn"
          onClick={onEdit}
        >
          <Pencil />
        </Button>
      )}
      <ViewTurn block={block} t={t} />
      <HistoryActions block={block} t={t} />
      <SideActions block={block} t={t} onOpenSideChat={onOpenSideChat} />
      {onRevert && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={t("stream.revertCheckpoint")}
          aria-label={t("stream.revertCheckpoint")}
          data-testid="solir-user-revert-btn"
          onClick={onRevert}
        >
          <RotateCcw />
        </Button>
      )}
    </div>
  );
}
