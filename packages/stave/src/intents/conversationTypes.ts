import type { JsonObject } from "../types/json";
export type ConversationAction =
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
