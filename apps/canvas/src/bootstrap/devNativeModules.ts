// DEV/DEMO ONLY — 100% tree-shaken (0 bytes) out of production `build:embed` via `@solir/dev-host-modules`.
// Allows Vite HMR UI iteration without a running native macOS/Tauri shell.
import type { ApprovalDecision, ApprovalPrompt, NativeModules } from "@solir/native-spec";
import { createMockClefLink } from "./mockLink";
import type { WebViewDomHelpers } from "./webviewDomHelpers";

export function createDevNativeModules(dom: WebViewDomHelpers): NativeModules {
  const link = createMockClefLink();
  const memoryCache = new Map<string, ArrayBuffer>();
  const devSecrets = new Set<string>();

  return {
    cache: {
      async get(handle) {
        return memoryCache.get(handle) ?? null;
      },
      async put(handle, bytes) {
        memoryCache.set(handle, bytes);
      },
      async evict(handle) {
        memoryCache.delete(handle);
      },
    },
    storage: dom.storage,
    hostUI: {
      setColorScheme: (pref) => dom.hostUI.setColorScheme(pref),
      copyToClipboard: (text) => dom.hostUI.copyToClipboard(text),
      notify() {},
    },
    link,
    secureStorage: {
      async hasKey(key) {
        return devSecrets.has(key);
      },
      async setSecret(key) {
        devSecrets.add(key);
      },
      async deleteSecret(key) {
        devSecrets.delete(key);
      },
    },
    trust: {
      async publicKey() {
        return "de".repeat(32);
      },
      async authorize(prompt: ApprovalPrompt): Promise<ApprovalDecision> {
        let grantScope: "once" | "project" = "once";
        if (prompt.allowRememberForProject) {
          grantScope = "project";
        }
        return {
          grantScope,
          publicKeyHex: "de".repeat(32),
          signatureHex: "ab".repeat(64),
          actor: "Vite Dev Preview",
        };
      },
    },
    desktop: {},
  };
}
