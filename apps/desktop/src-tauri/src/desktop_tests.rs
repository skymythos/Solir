use super::*;
use crate::i18n_gen::SolirTextKey;

#[test]
fn desktop_i18n_store_enforces_orthogonal_clocks_and_redb_persistence() {
    let home = tempfile::tempdir().unwrap();
    let rt = DesktopShellRuntime::for_test(&home, DesktopTargetOS::MacOS, None);
    let mut store = DesktopI18nStore::hydrate(&rt, 1);
    assert_eq!(store.t(SolirTextKey::TrayQuit), "Quit Solir");

    let pkt_zh = NativeI18nSyncPacket {
        op: "i18n.sync".into(),
        locale: "zh-CN".into(),
        preference: "zh-CN".into(),
        pref_seq: 2,
        ota_epoch: 1,
        manifest_seq: i18n_gen::NATIVE_I18N_BUNDLED_SEQ,
        schema_prefix_hash: i18n_gen::NATIVE_I18N_SCHEMA_HASH.into(),
        revision: i18n_gen::NATIVE_I18N_REVISION.into(),
        strings: None,
    };
    assert!(store.apply_sync(&rt, &pkt_zh));
    assert_eq!(
        store.t(SolirTextKey::TrayQuit),
        i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayQuit as usize]
    );

    let pkt_stale_pref = NativeI18nSyncPacket {
        op: "i18n.sync".into(),
        locale: "en-US".into(),
        preference: "en-US".into(),
        pref_seq: 1,
        ota_epoch: 2,
        manifest_seq: i18n_gen::NATIVE_I18N_BUNDLED_SEQ + 1,
        schema_prefix_hash: i18n_gen::NATIVE_I18N_SCHEMA_HASH.into(),
        revision: "ota-v2".into(),
        strings: Some(
            i18n_gen::EN_US_TABLE
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
        ),
    };
    assert!(store.apply_sync(&rt, &pkt_stale_pref));
    assert_eq!(store.locale, i18n_store::LocaleCode::ZhCN);
    assert_eq!(
        store.t(SolirTextKey::TrayQuit),
        i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayQuit as usize]
    );
    drop(rt);
    let reopened = DesktopShellRuntime::for_test(&home, DesktopTargetOS::MacOS, None);
    let restored = DesktopI18nStore::hydrate(&reopened, 2);
    assert_eq!(restored.locale, i18n_store::LocaleCode::ZhCN);
    assert_eq!(
        restored.t(SolirTextKey::TrayQuit),
        store.t(SolirTextKey::TrayQuit)
    );

    let fresh_home = tempfile::tempdir().unwrap();
    let fresh = DesktopShellRuntime::for_test(&fresh_home, DesktopTargetOS::MacOS, None);
    let defaults = DesktopI18nStore::hydrate(&fresh, 2);
    assert_eq!(defaults.t(SolirTextKey::TrayQuit), "Quit Solir");
}

#[test]
fn macos_tray_template_and_bundle_icons_remain_transparent_and_monochrome() {
    let tray_icon = MACOS_TRAY_TEMPLATE_ICON;
    assert_eq!(tray_icon.width(), 36);
    assert_eq!(tray_icon.height(), 44);
    let rgba = tray_icon.rgba();
    let stride = 36 * 4;
    for (x, y) in [(0, 0), (35, 0), (0, 43), (35, 43)] {
        assert_eq!(rgba[y * stride + x * 4 + 3], 0);
    }
    let mut opaque_count = 0usize;
    let mut transparent_count = 0usize;
    for px in rgba.as_chunks::<4>().0 {
        assert_eq!((px[0], px[1], px[2]), (0, 0, 0));
        if px[3] == 255 {
            opaque_count += 1;
        }
        if px[3] == 0 {
            transparent_count += 1;
        }
    }
    assert!(opaque_count >= 200);
    assert!(transparent_count >= 800);

    const BUNDLE_ICON_32: tauri::image::Image<'static> = tauri::include_image!("icons/32x32.png");
    assert_eq!(BUNDLE_ICON_32.width(), 32);
    assert_eq!(BUNDLE_ICON_32.height(), 32);
    assert_eq!(BUNDLE_ICON_32.rgba()[3], 0);
}
