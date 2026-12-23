import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
export function sessionHost(link: LinkModule) {
  const storageMap = new Map<string, string>();
  const cacheMap = new Map<string, ArrayBuffer>();
  const native: NativeModules = {
    cache: {
      async get(h) {
        return cacheMap.get(h) ?? null;
      },
      async put(h, b) {
        cacheMap.set(h, b);
      },
      async evict(h) {
        cacheMap.delete(h);
      },
    },
    storage: {
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => {
        storageMap.set(k, v);
      },
      remove: (k) => {
        storageMap.delete(k);
      },
    },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "11".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "11".repeat(32),
          signatureHex: "ab".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { native, capabilities };
}
