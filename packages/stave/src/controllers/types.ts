import type { NativeModules } from "@solir/native-spec";
import type { I18nInstance } from "@solir/i18n";
import type { ClefClient } from "../clef/client";
import { createCodesTranslator, formatErrorForToast } from "../clef/errors";
import type { StaveStoreApi } from "../state/store";
import type { SyncCoordinator } from "./syncController";

export interface ControllerContext {
  readonly store: StaveStoreApi;
  readonly clef: ClefClient;
  readonly sync: SyncCoordinator;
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
