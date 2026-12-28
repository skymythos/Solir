import { createSolirI18n } from "@solir/i18n";
import {
  AgentCapabilitiesSchema,
  create,
  type QueuedMessageItem,
  type StreamBlock,
} from "@solir/protocol";
import type { StaveState } from "@solir/stave";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { HistoryDialog } from "../components/dialogs/HistoryDialog";
import { ComposerQueueTray } from "../components/ComposerQueueTray";
import { SentMessageEditor } from "../components/SentMessageEditor";
import { TooltipProvider } from "../components/ui/tooltip";

const block: StreamBlock = {
  sessionId: "chat",
  id: "prompt",
  role: "user",
  kind: "text",
  content: "Review",
  createdAt: "",
  meta: { eventSeq: 1 },
};
const initial = { model: "base", effort: "low" };
const alternate = { model: "new", effort: "high" };
const available = create(AgentCapabilitiesSchema, {
  modelOptions: [
    { model: "base", displayName: "Base", effortLevels: ["low", "high"] },
    { model: "new", displayName: "New", effortLevels: ["high"] },
  ],
});
type Review = StaveState["historyActions"][string];
function fixture() {
  const review: Review = {
    id: "review",
    sessionId: block.sessionId,
    blockId: block.id,
    toolId: "codex",
    mode: "retry",
    text: block.content,
    revision: "version",
    epoch: 1,
    eventSeq: 1,
    retrySelection: initial,
  };
  return {
    activeSessionId: block.sessionId,
    connected: true,
    connector: { activeClusterId: "" },
    isStreaming: false,
    selectedCli: review.toolId,
    selectedModel: initial.model,
    selectedEffort: initial.effort,
    composerReview: null,
    composerSending: false,
    sessions: [
      {
        id: block.sessionId,
        cli: review.toolId,
        revision: review.revision,
        eventCount: 1,
        agentCapabilities: available,
        ...initial,
      },
    ],
    clis: [
      {
        id: "codex",
        found: true,
        enabled: true,
        models: [],
        modelEffortLevels: {},
        effortLevels: [],
      },
    ],
    historyActions: { chat: review },
    blocksById: { prompt: block },
    streamingBySession: {},
    queuedBySession: { chat: [] as QueuedMessageItem[] },
    pendingReceipts: {},
  };
}
let state = fixture();
const dispatch = vi.fn();
vi.mock("../primitives/StaveContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../primitives/StaveContext")>()),
  useDispatch: () => dispatch,
  useSlice: (read: (s: typeof state) => unknown) => read(state),
  useComposerSelection: () => state,
}));
const i18n = createSolirI18n("en-US");
function reviewPage() {
  const item = state.historyActions.chat;
  return (
    <I18nextProvider i18n={i18n}>
      <TooltipProvider>
        <HistoryDialog />
        {item.mode === "edit" && <SentMessageEditor item={item} block={block} />}
      </TooltipProvider>
    </I18nextProvider>
  );
}
function choose(value: string) {
  const picker = screen.getByRole("button", { name: /Select model/ });
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("menuitemradio", { name: value }));
}
beforeEach(() => {
  state = fixture();
  dispatch.mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Reviewing model choices", () => {
  it("binds both selectors to the current retry and cancels without a navigation or send", () => {
    const view = render(reviewPage());
    choose("High");
    const action = { kind: "history.action", action: "model", id: "review" };
    expect(dispatch).toHaveBeenCalledWith({ ...action, model: "base", effort: "high" });
    state.historyActions.chat = {
      ...state.historyActions.chat,
      retrySelection: { model: "base", effort: "high" },
    };
    view.rerender(reviewPage());
    choose("New");
    expect(dispatch).toHaveBeenLastCalledWith({ ...action, ...alternate });
    state.historyActions.chat = { ...state.historyActions.chat, retrySelection: alternate };
    view.rerender(reviewPage());
    expect(screen.getByRole("button", { name: /Select model.*New.*High/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(dispatch).toHaveBeenLastCalledWith({
      kind: "history.action",
      action: "cancel",
      id: "review",
    });
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it("blocks an invalid review but leaves model correction accessible", () => {
    state.historyActions.chat = {
      ...state.historyActions.chat,
      retrySelection: { model: "new", effort: "low" },
    };
    const view = render(reviewPage());
    expect(screen.getByText(/reasoning level is unavailable/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled")).toBe(true);
    choose("High");
    expect(dispatch).toHaveBeenCalledWith({
      kind: "history.action",
      action: "model",
      id: "review",
      ...alternate,
    });
    state.historyActions.chat = { ...state.historyActions.chat, retrySelection: alternate };
    view.rerender(reviewPage());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(dispatch).toHaveBeenLastCalledWith({
      kind: "history.action",
      action: "send",
      id: "review",
    });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("presents the original runtime read-only when the composer points elsewhere", () => {
    state.historyActions.chat = { ...state.historyActions.chat, retrySelection: alternate };
    state.selectedCli = "claude";
    state.selectedModel = "foreign";
    render(reviewPage());
    expect(screen.queryByRole("button", { name: /Select model/ })).toBeNull();
    expect(screen.getByText("Base · Low")).toBeTruthy();
    expect(screen.queryByText("foreign")).toBeNull();
  });

  it("shows the editor's live model and blocks Enter and Send for an invalid pair", () => {
    state.historyActions.chat = {
      ...state.historyActions.chat,
      mode: "edit",
      retrySelection: undefined,
    };
    state.selectedModel = alternate.model;
    const view = render(reviewPage());
    expect(screen.getByText("codex · New · Low")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("reasoning level is unavailable");
    const input = screen.getByRole("textbox", { name: "Edit" });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(dispatch).not.toHaveBeenCalled();
    state.selectedEffort = alternate.effort;
    view.rerender(reviewPage());
    expect(screen.getByText("codex · New · High")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "history.action",
      action: "send",
      id: "review",
    });
  });
});

function queuePage() {
  return (
    <I18nextProvider i18n={i18n}>
      <ComposerQueueTray />
    </I18nextProvider>
  );
}

describe("Queued model previews", () => {
  const message: QueuedMessageItem = {
    id: "queued",
    sessionId: block.sessionId,
    prompt: "Review the data layer",
    model: "gpt-long-model-id",
    effort: "high",
    attachments: [],
    position: 1,
    createdAt: "",
  };
  it("offers a readable proposal preview and no direct or side delivery controls", () => {
    state.queuedBySession.chat = [{ ...message, workspaceMode: "propose" }];
    render(queuePage());
    expect(screen.queryByRole("button", { name: "Open in side chat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Review the data layer/ }));
    const dialog = screen.getByRole("dialog", { name: "Queued message" });
    expect(dialog.textContent).toContain(message.prompt);
    expect(dialog.textContent).toContain("GPT-long-model-id · High");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("uses only the queued provider and session to name a pending model", () => {
    const next = { ...message, ...alternate, toolId: "codex" };
    state.queuedBySession.chat = [next];
    state.selectedCli = "claude";
    const view = render(queuePage());
    expect(screen.getByText("New · High")).toBeTruthy();
    state.queuedBySession.chat = [{ ...next, toolId: "another" }];
    view.rerender(queuePage());
    expect(screen.getByText("new · High")).toBeTruthy();
    expect(screen.queryByText("New · High")).toBeNull();
  });

  it("retains direct delivery and side chat on an ordinary queued follow-up", () => {
    const view = render(queuePage());
    expect(screen.queryByTestId("solir-composer-queue-tray")).toBeNull();
    state.queuedBySession.chat = [{ ...message, workspaceMode: "read" }];
    view.rerender(queuePage());
    expect(screen.getByRole("button", { name: "Send now" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Open in side chat" }));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "sidechat.open",
      queueItemId: message.id,
    });
  });
});
