import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

type SecretsHandlers = Pick<
  ParsedIntentRegistry,
  "secrets.check" | "secrets.set" | "secrets.delete"
>;

export async function saveSecret(ctx: ControllerContext, key: string, value: string) {
  await ctx.native.secureStorage.setSecret(key, value);
  ctx.store.setState((s) => ({
    configuredSecrets: { ...s.configuredSecrets, [key]: true },
  }));
}

export function createSecretsHandlers(ctx: ControllerContext): SecretsHandlers {
  return {
    "secrets.check": (intent) =>
      runWithErrorToast(ctx, "Failed to check saved secrets", async () => {
        const next: Record<string, boolean> = { ...ctx.store.getState().configuredSecrets };
        for (const key of intent.keys) {
          next[key] = await ctx.native.secureStorage.hasKey(key);
        }
        ctx.store.setState({ configuredSecrets: next });
      }),

    "secrets.set": (intent) =>
      runWithErrorToast(ctx, `Failed to save ${intent.key} to OS Keychain`, async () => {
        await saveSecret(ctx, intent.key, intent.value);
        ctx.showToast(`Saved ${intent.key} to OS Keychain`);
      }),

    "secrets.delete": (intent) =>
      runWithErrorToast(ctx, `Failed to remove ${intent.key} from OS Keychain`, async () => {
        await ctx.native.secureStorage.deleteSecret(intent.key);
        ctx.store.setState((s) => ({
          configuredSecrets: { ...s.configuredSecrets, [intent.key]: false },
        }));
        ctx.showToast(`Removed ${intent.key} from OS Keychain`);
      }),
  };
}
