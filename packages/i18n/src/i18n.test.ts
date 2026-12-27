import { describe, expect, it } from "vite-plus/test";
import {
  buildNativeI18nSyncPacket,
  SOLIR_I18N_RESOURCES,
  createSolirI18n,
  getOrderedNativeStrings,
  NATIVE_I18N_ORDERED_KEYS,
  normalizeLocale,
  resolveLocale,
} from "./index";

describe("@solir/i18n single-source core", () => {
  it("isolates i18next instances per ObjectGraph (INV-02)", () => {
    const a = createSolirI18n("en-US");
    const b = createSolirI18n("zh-CN");
    expect(a.t("native:sidebar.newChat")).toBe("New Chat");
    expect(b.t("native:sidebar.newChat")).toBe(
      SOLIR_I18N_RESOURCES["zh-CN"].native["sidebar.newChat"]
    );
    void a.changeLanguage("zh-CN");
    expect(a.t("native:sidebar.newChat")).toBe(
      SOLIR_I18N_RESOURCES["zh-CN"].native["sidebar.newChat"]
    );
    expect(b.t("native:sidebar.newChat")).toBe(
      SOLIR_I18N_RESOURCES["zh-CN"].native["sidebar.newChat"]
    );
  });

  it("normalizes BCP-47 tags and builds index-aligned native sync packets", () => {
    expect(normalizeLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeLocale("ja-JP")).toBe("en-US");
    expect(resolveLocale("system", "zh-CN")).toBe("zh-CN");
    expect(resolveLocale("en-US", "zh-CN")).toBe("en-US");

    const pkt = buildNativeI18nSyncPacket({
      locale: "zh-CN",
      preference: "zh-CN",
      prefSeq: 3,
      otaEpoch: 2,
      includeStrings: true,
    });
    expect(pkt.op).toBe("i18n.sync");
    expect(pkt.strings?.length).toBe(NATIVE_I18N_ORDERED_KEYS.length);
    expect(getOrderedNativeStrings("zh-CN").every((s) => s.length > 0)).toBe(true);
  });
});
