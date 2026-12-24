import type {
  PbSessionSearchHit,
  RevertSessionResponse,
  SessionRevertResult,
  SessionSearchHitSummary,
} from "@solir/protocol";

export function mapSessionSearchHit(pb: PbSessionSearchHit): SessionSearchHitSummary {
  return {
    ...(pb.blockId && {
      blockId: pb.blockId,
      eventSeq: Number(pb.eventSeq),
      epoch: Number(pb.epoch),
    }),
    sessionId: pb.sessionId,
    title: pb.title,
    cli: pb.cli,
    snippet: pb.snippet,
    updatedAtUnix: Number(pb.updatedAtUnix),
  };
}

export function mapRevertSessionResponse(pb: RevertSessionResponse): SessionRevertResult {
  return {
    sessionId: pb.sessionId,
    revertedSeq: Number(pb.revertedSeq),
    restoredTreeSha: pb.restoredTreeSha,
    filesRestored: pb.filesRestored,
    restoredPrompt: pb.restoredPrompt,
    gitReverted: pb.gitReverted,
    chatReverted: pb.chatReverted,
  };
}
