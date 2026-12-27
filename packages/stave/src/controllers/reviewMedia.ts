import { reviewLimits } from "../types/toolOptions";
import { ClefOp, ProjectDiffRequestSchema, ProjectDiffResponseSchema } from "@solir/protocol";
import type { ReviewMedia, ReviewSnapshot } from "../state/toolViews";
import type { ControllerContext } from "./types";
import { sameVersion, selectReview } from "./reviewController";

const TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-icon",
]);
const LIMIT = 6 * 1024 * 1024;
const cacheBytes = 4 * LIMIT;

type Selected = NonNullable<ReturnType<typeof selectReview>>;

function validPreview(mime: string, before: Uint8Array, after: Uint8Array) {
  return (
    TYPES.has(mime) &&
    before.length + after.length > 0 &&
    before.length <= LIMIT &&
    after.length <= LIMIT
  );
}
async function read(
  ctx: ControllerContext,
  selected: Selected,
  path: string,
  id: string
): Promise<ReviewMedia> {
  const { projectId, sessionId, source, baseBranch, turnId, rootKey, commitSha } =
    selected.target.request;
  const result = await ctx.clef.call({
    op: ClefOp.PROJECT_DIFF,
    reqSchema: ProjectDiffRequestSchema,
    resSchema: ProjectDiffResponseSchema,
    reqInit: {
      projectId,
      sessionId,
      source,
      baseBranch,
      turnId,
      rootKey,
      commitSha,
      previewPath: path,
    },
  });
  const preview = result.preview;
  if (!sameVersion(selected.target.request, result) || preview?.path !== path)
    return { id, status: "failed" };
  const { before, after, mediaType: mime } = preview;
  if (!validPreview(mime, before, after)) return { id, status: "failed" };
  return { id, status: "ready", before, after, mime };
}

function withPreview(snapshot: ReviewSnapshot, path: string, item: ReviewMedia) {
  const media = new Map(snapshot.media);
  media.delete(path);
  media.set(path, item);
  let bytes = 0;
  let count = 0;
  for (const [key, value] of [...media].toReversed()) {
    if (value.status !== "ready") continue;
    count += 1;
    bytes += value.before.byteLength + value.after.byteLength;
    if (count > reviewLimits.cachedItems || bytes > cacheBytes)
      media.set(key, { id: value.id, status: "evicted" });
  }
  return { ...snapshot, media };
}

function canLoad({ media }: ReviewSnapshot, path: string) {
  const existing = media?.get(path);
  if (existing?.status === "loading" || existing?.status === "ready") return false;
  return (
    [...(media?.values() ?? [])].filter((x) => x.status === "loading").length <
    reviewLimits.concurrentLoads
  );
}

export async function loadMedia(ctx: ControllerContext, path: string) {
  const selected = selectReview(ctx, path);
  if (!selected || !canLoad(selected.snapshot, path)) return;
  const { state, snapshot } = selected;
  const id = globalThis.crypto.randomUUID();
  ctx.store.setState({ review: withPreview(snapshot, path, { id, status: "loading" }) });
  const finish = (preview: ReviewMedia) =>
    ctx.store.setState((current) => {
      const { review } = current;
      if (current.sessionViewKey !== state.sessionViewKey || review?.media?.get(path)?.id !== id)
        return current;
      return { review: withPreview(review, path, preview) };
    });
  try {
    finish(await read(ctx, selected, path, id));
  } catch {
    finish({ id, status: "failed" });
  }
}
