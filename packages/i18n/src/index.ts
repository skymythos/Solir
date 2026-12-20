// @solir/i18n — Per-ObjectGraph i18next Factory & Single-Source Native Sync Builder (INV-02)
import { createInstance, type i18n as I18nInstance, type Resource } from "i18next";
import enNative from "../locales/en-US/native.json";
import zhNative from "../locales/zh-CN/native.json";
import enWeb from "../locales/en-US/web.json";
import zhWeb from "../locales/zh-CN/web.json";
import enCodes from "../locales/en-US/codes.json";
import zhCodes from "../locales/zh-CN/codes.json";
import enIm from "../locales/en-US/im.json";
import zhIm from "../locales/zh-CN/im.json";
import {
  NATIVE_I18N_BUNDLED_SEQ,
  NATIVE_I18N_ORDERED_KEYS,
  NATIVE_I18N_REVISION,
  NATIVE_I18N_SCHEMA_HASH,
  type NativeI18nKey,
} from "./generated/native-index.gen";
import type { LocalePreference, SolirResources, SupportedLocale } from "./types";

export {
  NATIVE_I18N_BUNDLED_SEQ,
  NATIVE_I18N_ORDERED_KEYS,
  NATIVE_I18N_REVISION,
  NATIVE_I18N_SCHEMA_HASH,
  type NativeI18nKey,
};
export type { I18nInstance };
export * from "./types";

export const LOCALE_STORAGE_KEY = "solir.i18n.preference";

export const SOLIR_I18N_RESOURCES: Readonly<Record<SupportedLocale, SolirResources>> = {
  "en-US": { native: enNative, web: enWeb, codes: enCodes, im: enIm },
  "zh-CN": { native: zhNative, web: zhWeb, codes: zhCodes, im: zhIm },
};

export function normalizeLocale(raw: string | null | undefined): SupportedLocale {
  if (!raw) return "en-US";
  if (raw.trim().toLowerCase().startsWith("zh")) return "zh-CN";
  return "en-US";
}

export function detectSystemLocale(): SupportedLocale {
  if (typeof navigator === "undefined") return "en-US";
  const primary = navigator.languages?.[0] ?? navigator.language;
  return normalizeLocale(primary);
}

export function resolveLocale(
  preference: LocalePreference,
  systemLocale: SupportedLocale = detectSystemLocale()
): SupportedLocale {
  if (preference === "system") return systemLocale;
  return preference;
}

export function parseLocalePreference(raw: string | null | undefined): LocalePreference {
  if (raw === "en-US" || raw === "zh-CN" || raw === "system") {
    return raw;
  }
  return "system";
}

/**
 * INV-02 Compliant Factory: creates a fresh, isolated i18next instance per Stave ObjectGraph
 * (zero global singleton mutation across tests or multi-window hosts).
 */
export function createSolirI18n(initialLocale: SupportedLocale = "en-US"): I18nInstance {
  const instance = createInstance();
  void instance.init({
    lng: initialLocale,
    fallbackLng: "en-US",
    defaultNS: "web",
    ns: ["web", "native", "codes", "im"],
    resources: SOLIR_I18N_RESOURCES as unknown as Resource,
    interpolation: { escapeValue: false },
    initAsync: false,
  });
  return instance;
}

/**
 * Returns an index-aligned flat array matching `SolirTextKey.rawValue` across Swift/Kotlin/Rust.
 */
export function getOrderedNativeStrings(locale: SupportedLocale): readonly string[] {
  const dict = SOLIR_I18N_RESOURCES[locale].native;
  return NATIVE_I18N_ORDERED_KEYS.map((key) => dict[key]);
}

export interface BuildNativeSyncInput {
  readonly locale: SupportedLocale;
  readonly preference: LocalePreference;
  readonly prefSeq: number;
  readonly otaEpoch: number;
  readonly manifestSeq?: number;
  readonly includeStrings?: boolean;
}

export interface NativeI18nPacket {
  readonly op: "i18n.sync";
  readonly locale: SupportedLocale;
  readonly preference: LocalePreference;
  readonly prefSeq: number;
  readonly otaEpoch: number;
  readonly manifestSeq: number;
  readonly schemaPrefixHash: string;
  readonly revision: string;
  readonly strings?: readonly string[];
}

export function buildNativeI18nSyncPacket(input: BuildNativeSyncInput): NativeI18nPacket {
  const manifestSeq = input.manifestSeq ?? NATIVE_I18N_BUNDLED_SEQ;
  const base: NativeI18nPacket = {
    op: "i18n.sync",
    locale: input.locale,
    preference: input.preference,
    prefSeq: input.prefSeq,
    otaEpoch: input.otaEpoch,
    manifestSeq,
    schemaPrefixHash: NATIVE_I18N_SCHEMA_HASH,
    revision: NATIVE_I18N_REVISION,
  };
  if (input.includeStrings) {
    return { ...base, strings: getOrderedNativeStrings(input.locale) };
  }
  return base;
}
