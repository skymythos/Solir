import type {
  ApprovalPrompt,
  LinkModule,
  NativeModules,
  ThemePreference,
} from "@solir/native-spec";
import {
  parseApprovalDecision,
  parseBooleanField,
  parseComputerUseHostStatus,
  parseOptionalStringField,
  parseStringField,
} from "./bridgeParsers";
import type { WebViewDomHelpers } from "./webviewDomHelpers";

type Invoke = (method: string, args?: Record<string, unknown>) => Promise<unknown>;

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function createDesktopModules(
  dom: WebViewDomHelpers,
  invoke: Invoke,
  link: LinkModule,
  cache: NativeModules["cache"]
): NativeModules {
  return {
    cache,
    storage: {
      getString: (key) => dom.storage.getString(key),
      setString: (key, value) => {
        dom.storage.setString(key, value);
        void invoke("storage.setString", { key, value }).catch(() => null);
      },
      remove: (key) => {
        dom.storage.remove(key);
        void invoke("storage.remove", { key }).catch(() => null);
      },
    },
    hostUI: {
      setColorScheme(pref: ThemePreference) {
        dom.hostUI.setColorScheme(pref);
        void invoke("hostUI.setColorScheme", { pref }).catch(() => null);
      },
      async copyToClipboard(text: string) {
        await invoke("hostUI.copyToClipboard", { text }).catch(() =>
          dom.hostUI.copyToClipboard(text)
        );
      },
      notify(title: string, body: string) {
        void invoke("hostUI.notify", { title, body }).catch(() => null);
      },
    },
    link,
    secureStorage: {
      async hasKey(key: string) {
        const raw = await invoke("secureStorage.hasKey", { key }).catch(() => null);
        return parseBooleanField(raw, "exists");
      },
      async setSecret(key: string, value: string) {
        await invoke("secureStorage.setSecret", { key, value });
      },
      async deleteSecret(key: string) {
        await invoke("secureStorage.deleteSecret", { key });
      },
    },
    trust: {
      async publicKey() {
        const raw = await invoke("trust.publicKey").catch(() => null);
        return parseStringField(raw, "publicKeyHex");
      },
      async authorize(prompt: ApprovalPrompt) {
        const raw = await invoke("trust.authorize", { prompt });
        return parseApprovalDecision(raw);
      },
    },
    desktop: {
      file: {
        async pickDirectory() {
          const raw = await invoke("file.pickDirectory").catch(() => null);
          return parseOptionalStringField(raw, "path");
        },
        async openInHost(path: string, app?: string) {
          const args: Record<string, unknown> = { path };
          if (app !== undefined) {
            args.app = app;
          }
          await invoke("file.openInHost", args).catch(() => null);
        },
      },
      computerUse: {
        async status() {
          const raw = await invoke("computerUse.status").catch(() => null);
          return parseComputerUseHostStatus(raw);
        },
        async setEnabled(enabled: boolean) {
          const raw = await invoke("computerUse.setEnabled", { enabled }).catch(() => null);
          return parseComputerUseHostStatus(raw);
        },
        async requestPermissions() {
          const raw = await invoke("computerUse.requestPermissions").catch(() => null);
          return parseComputerUseHostStatus(raw);
        },
      },
    },
  };
}
