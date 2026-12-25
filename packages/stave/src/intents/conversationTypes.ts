import type { JsonObject } from "../types/json";
export type ConversationAction =
  | ({ readonly kind: "composer.ide"; readonly enabled?: boolean } & JsonObject)
  | ({
      readonly kind: "session.notes";
      readonly action:
        | "inspect"
        | "memory"
        | "feedback"
        | "reload"
        | "save"
        | "remove"
        | "summary"
        | "cancel";
      readonly rating?: "up" | "down";
      readonly blockId?: string;
      readonly detail?: string;
      readonly use?: boolean;
      readonly generate?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "conversation.open";
      readonly href: string;
      readonly window?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "conversation.export";
      readonly sessionId: string;
      readonly action: "save" | "copy" | "cancel";
    } & JsonObject)
  | ({
      readonly kind: "history.select";
      readonly blockId: string;
      readonly step: 1 | -1;
      readonly viewKey: string;
    } & JsonObject)
  | ({
      readonly kind: "composer.markup";
      readonly viewKey: string;
      readonly nonce: number;
      readonly path?: string;
      readonly name: string;
      readonly source: string;
      readonly rendered: string;
      readonly marks: readonly import("../state/viewTypes").ImageMark[];
    } & JsonObject)
  | ({
      readonly kind: "composer.prediction";
      readonly action: "request" | "dismiss" | "accept";
      readonly target: string;
    } & JsonObject)
  | ({
      readonly kind: "ui.showPredictions";
      readonly enabled: boolean;
    } & JsonObject)
  | ({
      readonly kind: "composer.references";
      readonly viewKey: string;
      readonly nonce: number;
      readonly text?: string;
      readonly references: readonly import("../state/composerReferences").ComposerReference[];
    } & JsonObject)
  | ({
      readonly kind: "session.processes";
      readonly action: "list" | "stop" | "stop-all" | "stop-agent";
      readonly sessionId: string;
      readonly processId?: string;
      readonly revision?: string;
    } & JsonObject)
  | ({
      readonly kind: "session.goal";
      readonly action:
        | "show"
        | "cancel"
        | "pause"
        | "resume"
        | "clear"
        | "complete"
        | "set"
        | "replace"
        | "edit";
      readonly sheet?: "edit" | "clear" | "resume" | "set";
      readonly objective?: string;
      readonly budget?: number;
      readonly version?: number;
    } & JsonObject)
  | ({
      readonly kind: "session.queueRecover";
      readonly action: "resume" | "retry" | "reconcile" | "dismiss";
      readonly itemId: string;
      readonly sessionId: string;
      readonly prompt: string;
      readonly runId?: string;
    } & JsonObject)
  | ({
      readonly kind: "githubPr.review";
      readonly action:
        | "load"
        | "files"
        | "edit"
        | "add"
        | "reply"
        | "resolve"
        | "reopen"
        | "cancel";
      readonly viewKey: string;
      readonly revision?: string;
      readonly body?: string;
      readonly threadId?: string;
      readonly reference?: import("../state/composerReferences").ComposerReference;
    } & JsonObject)
  | ({ readonly kind: "conversation.resources" } & JsonObject)
  | ({
      readonly kind: "conversation.find";
      readonly action: "open" | "close" | "move" | "jump" | "query" | "search" | "stale";
      readonly sessionId?: string;
      readonly blockId?: string;
      readonly eventSeq?: number;
      readonly epoch?: number;
      readonly query?: string;
      readonly caseSensitive?: boolean;
      readonly wholeWord?: boolean;
      readonly regex?: boolean;
      readonly step?: 1 | -1;
    } & JsonObject)
  | ({ readonly kind: "review.snapshot"; readonly tabId: string } & JsonObject)
  | ({
      readonly kind: "sidechat.close";
      readonly token: string;
      readonly discard: boolean;
      readonly skip?: boolean;
    } & JsonObject)
  | ({ readonly kind: "sidechat.append"; readonly blockId: string } & JsonObject)
  | ({
      readonly kind: "sidechat.open";
      readonly targetId?: string;
      readonly replaceTabId?: string;
      readonly blockId?: string;
      readonly quote?: string;
      readonly prompt?: string;
      readonly queueItemId?: string;
    } & JsonObject)
  | ({
      readonly kind: "history.action";
      readonly action:
        | "edit"
        | "retry"
        | "fork"
        | "change"
        | "send"
        | "cancel"
        | "followUp"
        | "reload"
        | "acceptNewer";
      readonly blockId?: string;
      readonly text?: string;
      readonly id?: string;
    } & JsonObject)
  | ({ readonly kind: "project.inspect"; readonly dir: string } & JsonObject)
  | ({
      readonly kind: "composer.setMode";
      readonly mode: "read" | "write" | "discuss" | "coordinate";
    } & JsonObject)
  | ({ readonly kind: "composer.setRole"; readonly agentProfileId: string } & JsonObject)
  | ({ readonly kind: "composer.cancelSend"; readonly id: string } & JsonObject)
  | ({
      readonly kind: "composer.confirmSend";
      readonly id: string;
      readonly handoff: string;
      readonly baseline: "head" | "current";
      readonly untracked: readonly string[];
    } & JsonObject);
