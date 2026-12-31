import { ApprovalDock } from "../portal/ThreadApproval";
import { useMemo, type ReactNode } from "react";
import { LoaderCircle, MessageSquareDashed, MessageSquarePlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkspaceTabDescriptor } from "@solir/stave";
import { useI18n } from "../../i18n";
import { StaveProvider, useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ComposerDock } from "../ComposerDock";
import { ConversationSurface } from "./ConversationSurface";
import { SideChatMenu } from "./SideChatSummary";
import { TabAccessory } from "../ui/TabAccessory";

const EMPTY: readonly string[] = [];

function EmptySideChat({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-4 text-center select-none">
      <MessageSquareDashed className="mb-1 size-7 text-muted-foreground" strokeWidth={1.5} />
      <h3 className="text-[15px] font-medium">{title}</h3>
      <p className="max-w-72 text-[13px] leading-5 text-muted-foreground">{hint}</p>
      {children}
    </div>
  );
}

export function SideChatBody({ project }: { readonly project?: boolean } = {}) {
  const { t } = useI18n();
  const source = useSlice(
    (s) => s.sessions.find((c) => c.id === s.activeSessionId)?.parentSessionId
  );
  const parent = useSlice((s) => s.sessions.find((p) => p.id === source));
  let title = t("tabs.sideChat");
  if (parent?.title) title = t("sidechat.from", { title: parent.title });
  let hint = t("sidechat.prompt");
  if (project) {
    title = t("threads.list");
    hint = t("threads.detailHint");
  }
  const ids = useSlice((s) => s.blockIdsBySession[s.activeSessionId] ?? EMPTY);
  return (
    <>
      <ConversationSurface blockIds={ids} empty={<EmptySideChat title={title} hint={hint} />} />
      <ApprovalDock inspector={project} />
      <ComposerDock side project={project} />
    </>
  );
}

function StartSideChat({ tab }: { readonly tab: WorkspaceTabDescriptor }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const ready = useSlice((s) =>
    s.sessions.some(
      (row) =>
        row.id === s.activeSessionId &&
        !row.archived &&
        !row.sideChat &&
        !row.sshHostId &&
        row.executionEnv !== "remote"
    )
  );
  const draft = useSlice((s) => s.sideChatDraft);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const submit = () =>
    void dispatch({ kind: "sidechat.open", replaceTabId: tab.id, prompt: draft });
  if (tab.sideStatus === "opening")
    return (
      <output className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 motion-safe:animate-spin" />
        {t("sidechat.opening")}
      </output>
    );
  if (tab.targetId || tab.sideStatus === "failed") {
    let hint = t("sidechat.expired");
    if (tab.sideStatus === "failed") hint = t("sidechat.failed");
    return (
      <EmptySideChat title={t("sidechat.expiredTitle")} hint={hint}>
        {ready && (
          <Button type="button" size="sm" className="mt-2 rounded-full" onClick={submit}>
            {t("sidechat.start")}
          </Button>
        )}
      </EmptySideChat>
    );
  }
  let hint = t("sidechat.empty");
  if (!ready) hint = t("sidechat.needsChat");
  return (
    <>
      <EmptySideChat title={t("tabs.sideChat")} hint={hint} />
      <form
        className="m-3 flex items-end gap-2 rounded-[20px] border border-border bg-card p-3 shadow-sm"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <textarea
          id="solir-sidechat-input"
          aria-label={t("sidechat.inputLabel")}
          rows={1}
          placeholder={t("sidechat.placeholder")}
          disabled={!ready}
          value={draft}
          className="max-h-44 min-h-9 min-w-0 flex-1 resize-none field-sizing-content bg-transparent px-1 py-1.5 text-sm outline-none"
          onChange={(e) =>
            void dispatch({ kind: "composer.edit", text: e.target.value, sideChat: true, viewKey })
          }
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== "Enter" || e.shiftKey)
              return;
            e.preventDefault();
            if (!e.repeat) submit();
          }}
        />
        <Button
          type="submit"
          className="rounded-full"
          size="icon"
          disabled={!ready}
          aria-label={t("sidechat.start")}
        >
          <MessageSquarePlus />
        </Button>
      </form>
    </>
  );
}

export function SideChatPanel({ tab }: { readonly tab: WorkspaceTabDescriptor }) {
  const graph = useStaveGraph();
  const { t } = useTranslation("native");
  const id = useSlice(
    (s) =>
      s.sessions.find(
        (row) =>
          row.id === tab.targetId &&
          row.sideChat &&
          !row.archived &&
          row.parentSessionId === s.activeSessionId
      )?.id
  );
  const child = useMemo(() => id && graph.sideChat?.(id), [id, graph]);
  return (
    <div
      data-testid="solir-side-chat"
      aria-label={t("toolbar.sideChatAria")}
      className="@container flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden [&_.solir-thread-column]:px-3"
    >
      <TabAccessory>
        <SideChatMenu />
      </TabAccessory>
      {child && (
        <StaveProvider key={id} graph={child}>
          <SideChatBody />
        </StaveProvider>
      )}
      {!child && <StartSideChat tab={tab} />}
    </div>
  );
}
