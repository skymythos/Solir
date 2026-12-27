import { useTranslation } from "react-i18next";
import { SOLIR_I18N_RESOURCES } from "@solir/i18n";

export type MessageKey = keyof (typeof SOLIR_I18N_RESOURCES)["en-US"]["web"];
export type MessageVars = Readonly<Record<string, string | number>>;
export type TranslateFn = (key: MessageKey, vars?: MessageVars) => string;

export function useI18n() {
  const { t, i18n } = useTranslation("web");
  const isZh = i18n.language.toLowerCase().startsWith("zh");
  const translate: TranslateFn = (key, vars) => {
    if (vars) return t(key, vars);
    return t(key);
  };
  return {
    t: translate,
    locale: i18n.language,
    isZh,
  };
}

export function resolveDynamicText(
  t: TranslateFn,
  rawKey: string | undefined,
  fallback: string
): string {
  if (!rawKey) return fallback;
  const catalog = SOLIR_I18N_RESOURCES["en-US"].web;
  if (Object.hasOwn(catalog, rawKey)) return t(rawKey as MessageKey);
  return rawKey;
}
