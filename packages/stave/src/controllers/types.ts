import type { SessionSummary } from "@solir/protocol";
import type { NativeModules } from "@solir/native-spec";
import type { I18nInstance } from "@solir/i18n";
import type { ClefClient } from "../clef/client";
import { createCodesTranslator, formatErrorForToast } from "../clef/errors";
import type { ViewStorage } from "../state/viewTypes";
import type { StaveStoreApi } from "../state/types";
import type { A2uiSurfaceHub } from "./a2uiSurfaceHub";
import type { SyncCoordinator } from "./syncController";

export interface ControllerContext {
  readonly store: StaveStoreApi;
  readonly viewStorage?: ViewStorage;
  readonly clef: ClefClient;
  readonly pendingSessions: Map<string, Promise<SessionSummary>>;
  readonly sync: SyncCoordinator;
  readonly a2uiHub: A2uiSurfaceHub;
  readonly native: NativeModules;
  readonly i18n: I18nInstance;
  readonly showToast: (message: string) => void;
}

export function showErrorToast(ctx: ControllerContext, err: unknown, fallback: string): void {
  ctx.showToast(formatErrorForToast(err, createCodesTranslator(ctx.i18n), fallback));
}

export async function runWithErrorToast(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  try {
    await task();
  } catch (err) {
    showErrorToast(ctx, err, fallback);
  }
}

export interface ReadContext {
  readonly clef: ClefClient;
  readonly getState: StaveStoreApi["getState"];
}

export function formatKnowledgeError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}
