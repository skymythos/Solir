import type {
  CollaborationModeName,
  ConversationDetailMode,
  FollowUpQueueMode,
  QueueMutationKindName,
  TrustEntryKindName,
  TurnForkWorktreeMode,
} from "@solir/protocol";
import type { JsonObject } from "../types/json";
import type {
  OrchestrationReviewAppIntent,
  OrchestrationReviewParsedOverrides,
} from "./orchestrationReviewTypes";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type OrchestrationAppIntent =
  | ({
      readonly kind: "session.steer";
      readonly queueItemId?: string;
      readonly expectedRunId?: string;
      readonly fromComposer?: boolean;
      readonly sessionId: string;
      readonly prompt: string;
      readonly idempotencyKey?: string;
    } & JsonObject)
  | ({
      readonly kind: "session.queueUpsert";
      readonly expectedRunId?: string;
      readonly fromComposer?: boolean;
      readonly sessionId: string;
      readonly mutation: QueueMutationKindName;
      readonly itemId?: string;
      readonly prompt?: string;
      readonly model?: string;
      readonly effort?: string;
      readonly orderedIds?: readonly string[];
    } & JsonObject)
  | ({ readonly kind: "session.queueList"; readonly sessionId: string } & JsonObject)
  | ({
      readonly kind: "session.setPinned";
      readonly sessionId: string;
      readonly pinned: boolean;
    } & JsonObject)
  | ({
      readonly kind: "session.takeoverLocal";
      readonly sessionId: string;
    } & JsonObject)
  | ({
      readonly kind: "session.forkAtTurn";
      readonly sessionId: string;
      readonly upToSeq?: number;
      readonly worktreeMode?: TurnForkWorktreeMode;
    } & JsonObject)
  | ({
      readonly kind: "session.search";
      readonly query: string;
      readonly limit?: number;
    } & JsonObject)
  | ({ readonly kind: "orchestration.dagRefresh"; readonly projectId: string } & JsonObject)
  | ({
      readonly kind: "orchestration.dagDispatch";
      readonly projectId: string;
      readonly taskId?: string;
      readonly title: string;
      readonly prompt: string;
      readonly toolId?: string;
      readonly dependsOn?: readonly string[];
      readonly gateId?: string;
      readonly allowStaleBase?: boolean;
      readonly useWorktree?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "orchestration.gateCreate";
      readonly projectId: string;
      readonly gateId?: string;
      readonly title: string;
      readonly prompt?: string;
    } & JsonObject)
  | ({
      readonly kind: "orchestration.gateResolve";
      readonly projectId: string;
      readonly gateId: string;
      readonly approved: boolean;
      readonly comment?: string;
    } & JsonObject)
  | ({ readonly kind: "governance.refreshTrustLedger" } & JsonObject)
  | ({
      readonly kind: "governance.setTrustEntry";
      readonly id: string;
      readonly entryKind: TrustEntryKindName;
      readonly subjectPath: string;
      readonly contentSha256: string;
      readonly trusted: boolean;
      readonly capabilities?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "governance.refreshAudit";
      readonly limit?: number;
      readonly sessionId?: string;
    } & JsonObject)
  | ({
      readonly kind: "governance.setAgentPermission";
      readonly toolId: string;
      readonly sessionId?: string;
      readonly mode: "auto" | "ask" | "full" | "inherit";
      readonly confirmFull: boolean;
      readonly revision: number;
    } & JsonObject)
  | ({
      readonly kind: "governance.setGuardianPolicy";
      readonly enabled: boolean;
      readonly allowLowRiskWorkspaceReads: boolean;
      readonly allowLowRiskWorkspaceWrites: boolean;
    } & JsonObject)
  | ({
      readonly kind: "governance.overrideReceipt";
      readonly receiptId: string;
      readonly comment?: string;
    } & JsonObject)
  | OrchestrationReviewAppIntent
  | ({ readonly kind: "worktree.dismissRecoveryNotice" } & JsonObject)
  | ({
      readonly kind: "portal.respondUserInput";
      readonly sessionId: string;
      readonly requestId: string;
      readonly dismissed: boolean;
      readonly answers: Readonly<Record<string, readonly string[]>>;
    } & JsonObject)
  | ({ readonly kind: "portal.dismissPlanCta"; readonly blockId: string } & JsonObject)
  | ({
      readonly kind: "composer.setCollaborationMode";
      readonly mode: CollaborationModeName;
    } & JsonObject)
  | ({ readonly kind: "session.compact"; readonly sessionId: string } & JsonObject)
  | ({
      readonly kind: "ui.setConversationDetailMode";
      readonly mode: ConversationDetailMode;
    } & JsonObject)
  | ({
      readonly kind: "ui.setFollowUpQueueMode";
      readonly mode: FollowUpQueueMode;
    } & JsonObject);

export type OrchestrationParsedOverrides = OrchestrationReviewParsedOverrides & {
  readonly "session.steer": {
    readonly kind: "session.steer";
    readonly queueItemId?: NonEmptyTrimmedString;
    readonly expectedRunId?: NonEmptyTrimmedString;
    readonly fromComposer?: boolean;
    readonly sessionId: NonEmptyTrimmedString;
    readonly prompt: NonEmptyTrimmedString;
    readonly idempotencyKey?: NonEmptyTrimmedString;
  };
  readonly "session.queueUpsert": {
    readonly kind: "session.queueUpsert";
    readonly expectedRunId?: NonEmptyTrimmedString;
    readonly fromComposer?: boolean;
    readonly sessionId: NonEmptyTrimmedString;
    readonly mutation: QueueMutationKindName;
    readonly itemId?: NonEmptyTrimmedString;
    readonly prompt?: NonEmptyTrimmedString;
    readonly model?: NonEmptyTrimmedString;
    readonly effort?: NonEmptyTrimmedString;
    readonly orderedIds?: readonly NonEmptyTrimmedString[];
  };
  readonly "session.queueList": {
    readonly kind: "session.queueList";
    readonly sessionId: NonEmptyTrimmedString;
  };
  readonly "session.setPinned": {
    readonly kind: "session.setPinned";
    readonly sessionId: NonEmptyTrimmedString;
    readonly pinned: boolean;
  };
  readonly "session.takeoverLocal": {
    readonly kind: "session.takeoverLocal";
    readonly sessionId: NonEmptyTrimmedString;
  };
  readonly "session.forkAtTurn": {
    readonly kind: "session.forkAtTurn";
    readonly sessionId: NonEmptyTrimmedString;
    readonly upToSeq: number;
    readonly worktreeMode: TurnForkWorktreeMode;
  };
  readonly "session.search": {
    readonly kind: "session.search";
    readonly query: string;
    readonly limit: number;
  };
  readonly "orchestration.dagRefresh": {
    readonly kind: "orchestration.dagRefresh";
    readonly projectId: NonEmptyTrimmedString;
  };
  readonly "orchestration.dagDispatch": {
    readonly kind: "orchestration.dagDispatch";
    readonly projectId: NonEmptyTrimmedString;
    readonly taskId?: NonEmptyTrimmedString;
    readonly title: NonEmptyTrimmedString;
    readonly prompt: NonEmptyTrimmedString;
    readonly toolId?: NonEmptyTrimmedString;
    readonly dependsOn?: readonly NonEmptyTrimmedString[];
    readonly gateId?: NonEmptyTrimmedString;
    readonly allowStaleBase: boolean;
    readonly useWorktree: boolean;
  };
  readonly "orchestration.gateCreate": {
    readonly kind: "orchestration.gateCreate";
    readonly projectId: NonEmptyTrimmedString;
    readonly gateId?: NonEmptyTrimmedString;
    readonly title: NonEmptyTrimmedString;
    readonly prompt?: NonEmptyTrimmedString;
  };
  readonly "orchestration.gateResolve": {
    readonly kind: "orchestration.gateResolve";
    readonly projectId: NonEmptyTrimmedString;
    readonly gateId: NonEmptyTrimmedString;
    readonly approved: boolean;
    readonly comment?: NonEmptyTrimmedString;
  };
  readonly "governance.setTrustEntry": {
    readonly kind: "governance.setTrustEntry";
    readonly id: NonEmptyTrimmedString;
    readonly entryKind: TrustEntryKindName;
    readonly subjectPath: NonEmptyTrimmedString;
    readonly contentSha256: NonEmptyTrimmedString;
    readonly trusted: boolean;
    readonly capabilities?: readonly NonEmptyTrimmedString[];
  };
  readonly "governance.refreshAudit": {
    readonly kind: "governance.refreshAudit";
    readonly limit: number;
    readonly sessionId?: NonEmptyTrimmedString;
  };
  readonly "governance.overrideReceipt": {
    readonly kind: "governance.overrideReceipt";
    readonly receiptId: NonEmptyTrimmedString;
    readonly comment?: NonEmptyTrimmedString;
  };
};
