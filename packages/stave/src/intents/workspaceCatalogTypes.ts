import type { AutomationTriggerKindName } from "@solir/protocol";
import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type WorkspaceCatalogAppIntent =
  | ({
      readonly kind: "profile.upsert";
      readonly id?: string;
      readonly name: string;
      readonly role?: string;
      readonly description?: string;
      readonly defaultModelId?: string;
      readonly systemPrompt?: string;
    } & JsonObject)
  | ({ readonly kind: "profile.delete"; readonly profileId: string } & JsonObject)
  | ({
      readonly kind: "automation.upsert";
      readonly id?: string;
      readonly name: string;
      readonly projectId?: string;
      readonly toolId?: string;
      readonly prompt: string;
      readonly schedule?: string;
      readonly enabled?: boolean;
      readonly triggerKind?: AutomationTriggerKindName;
      readonly precheckCmd?: string;
      readonly maxConcurrency?: number;
      readonly wakeSettleSec?: number;
      readonly triggerFilter?: string;
    } & JsonObject)
  | ({ readonly kind: "automation.delete"; readonly automationId: string } & JsonObject)
  | ({ readonly kind: "automation.run"; readonly automationId: string } & JsonObject)
  | ({
      readonly kind: "ui.setEmployeeEditor";
      readonly open: boolean;
      readonly employeeId?: string | null;
    } & JsonObject)
  | ({
      readonly kind: "ui.setAutomationEditor";
      readonly open: boolean;
      readonly automationId?: string | null;
    } & JsonObject)
  | ({
      readonly kind: "composer.seedDraft";
      readonly text: string;
      readonly switchToChat?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "composer.setQuote";
      readonly blockId: string;
      readonly role: "user" | "assistant";
      readonly sourceLabel?: string;
      readonly text: string;
    } & JsonObject)
  | ({ readonly kind: "composer.clearQuote" } & JsonObject);

export type WorkspaceCatalogParsedOverrides = {
  readonly "profile.upsert": {
    readonly kind: "profile.upsert";
    readonly id?: NonEmptyTrimmedString;
    readonly name: NonEmptyTrimmedString;
    readonly role?: NonEmptyTrimmedString;
    readonly description?: NonEmptyTrimmedString;
    readonly defaultModelId: NonEmptyTrimmedString;
    readonly systemPrompt?: NonEmptyTrimmedString;
  };
  readonly "profile.delete": {
    readonly kind: "profile.delete";
    readonly profileId: NonEmptyTrimmedString;
  };
  readonly "automation.upsert": {
    readonly kind: "automation.upsert";
    readonly id?: NonEmptyTrimmedString;
    readonly name: NonEmptyTrimmedString;
    readonly projectId?: NonEmptyTrimmedString;
    readonly toolId: NonEmptyTrimmedString;
    readonly prompt: NonEmptyTrimmedString;
    readonly schedule: NonEmptyTrimmedString;
    readonly enabled: boolean;
    readonly triggerKind?: AutomationTriggerKindName;
    readonly precheckCmd?: NonEmptyTrimmedString;
    readonly maxConcurrency?: number;
    readonly wakeSettleSec?: number;
    readonly triggerFilter?: NonEmptyTrimmedString;
  };
  readonly "automation.delete": {
    readonly kind: "automation.delete";
    readonly automationId: NonEmptyTrimmedString;
  };
  readonly "automation.run": {
    readonly kind: "automation.run";
    readonly automationId: NonEmptyTrimmedString;
  };
  readonly "composer.seedDraft": {
    readonly kind: "composer.seedDraft";
    readonly text: NonEmptyTrimmedString;
    readonly switchToChat: boolean;
  };
  readonly "composer.setQuote": {
    readonly kind: "composer.setQuote";
    readonly blockId: NonEmptyTrimmedString;
    readonly role: "user" | "assistant";
    readonly sourceLabel?: NonEmptyTrimmedString;
    readonly text: NonEmptyTrimmedString;
  };
};

export type ComposerAppIntent =
  | ({
      readonly kind: "composer.edit";
      readonly sideChat?: boolean;
      readonly viewKey: string;
      readonly text: string;
    } & JsonObject)
  | ({ readonly kind: "composer.addAttachment"; readonly path: string } & JsonObject)
  | ({ readonly kind: "composer.removeAttachment"; readonly path: string } & JsonObject)
  | ({
      readonly kind: "composer.uploadAttachment";
      readonly viewKey?: string;
      readonly mediaType?: string;
      readonly filename: string;
      readonly contentBase64: string;
    } & JsonObject)
  | ({ readonly kind: "composer.toggleSkill"; readonly name: string } & JsonObject)
  | ({ readonly kind: "composer.toggleMcp"; readonly name: string } & JsonObject);
