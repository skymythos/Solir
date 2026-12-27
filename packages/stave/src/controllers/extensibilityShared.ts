import { runWithErrorToast, type ControllerContext } from "./types";

export async function runWithExtensibilityLoading(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ extensibilityLoading: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ extensibilityLoading: false });
  }
}
