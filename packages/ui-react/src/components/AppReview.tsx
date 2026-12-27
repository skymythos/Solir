import { useBrowserLink } from "../primitives/useBrowserLink";
import type { StreamBlock } from "@solir/protocol";
import { useState } from "react";
import type { AppRequest } from "../lib/appProtocol";
import { useStaveGraph } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";

const maximumMessageChars = 32_768;
const labels = {
  link: "appFrame.link",
  message: "appFrame.followup",
  context: "appFrame.context",
} as const;
export function AppReview({
  block,
  request,
  clear,
}: {
  block: StreamBlock;
  request: AppRequest;
  clear: () => void;
}) {
  const { t } = useI18n();
  const { text, edit, busy, failed, link, finish, confirm } = useAppReview({
    block,
    request,
    clear,
  });
  return (
    <div className="flex flex-col gap-2 border-t border-border bg-secondary/40 p-3 text-xs">
      <label className="font-medium">
        {t(labels[request.kind])}
        <textarea
          className="solir-thin-scroll mt-1 w-full resize-y rounded-lg border border-border bg-background p-2 font-normal"
          rows={3}
          readOnly={link}
          value={text}
          onChange={(e) => edit(e.target.value)}
          maxLength={maximumMessageChars}
        />
      </label>
      {failed && (
        <p role="alert" className="text-destructive">
          {t((link && "appFrame.linkFailed") || "appFrame.edited")}
        </p>
      )}
      <div className="flex items-center justify-end gap-1">
        {!link && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => edit(request.text)}
          >
            {t("appFrame.reset")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => finish(false)}
        >
          {t("appFrame.dismiss")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy || !text.trim()}
          onClick={() => void confirm()}
        >
          {(link && t("appFrame.openLink")) || t("appFrame.draft")}
        </Button>
      </div>
    </div>
  );
}
function useAppReview({
  block,
  request,
  clear,
}: {
  block: StreamBlock;
  request: AppRequest;
  clear: () => void;
}) {
  const graph = useStaveGraph();
  const [text, edit] = useState(request.text);
  const [owner] = useState(() => graph.getState().sessionViewKey);
  const [revision] = useState(() => graph.getState().composerDraftNonce);
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const link = request.kind === "link";
  function finish(accepted: boolean) {
    request.finish(accepted);
    clear();
  }
  const openBrowser = useBrowserLink();
  async function openLink() {
    if (!(await openBrowser(request.text))) return fail(true);
    finish(true);
  }
  function canReview(state: ReturnType<typeof graph.getState>) {
    return (
      !busy &&
      state.sessionViewKey === owner &&
      state.activeSessionId === block.sessionId &&
      state.composerDraftNonce === revision &&
      !state.composerSending &&
      !state.composerReview
    );
  }
  async function confirm() {
    const state = graph.getState();
    if (!canReview(state)) return fail(true);
    wait(true);
    try {
      if (link) return await openLink();
      const draft = [state.composerDraft, text.trim()].filter(Boolean).join("\n\n");
      await graph.dispatcher.dispatch({
        kind: "composer.references",
        viewKey: owner,
        nonce: state.composerDraftNonce,
        references: state.composerReferences,
        text: draft,
      });
      const next = graph.getState();
      if (next.sessionViewKey !== owner || next.composerDraft !== draft) return fail(true);
      finish(true);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return { text, edit, busy, failed, link, finish, confirm };
}
