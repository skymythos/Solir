use super::{stringify, Events, Result};
use crate::{i18n_gen::SolirTextKey, i18n_store::DesktopI18nStore};
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::Arc;
use tauri::Webview;

extern "C" {
    fn solir_browser_observe(
        view: *mut c_void,
        context: *const c_void,
        send: extern "C" fn(*const c_void, *const c_char),
        user_profile: bool,
        permitted: extern "C" fn(*const c_void, *const c_char, bool) -> bool,
    );
    fn solir_browser_prompts(strings: *const c_char);
    fn solir_browser_configuration(profile: *const u8) -> *mut c_void;
    fn solir_browser_action(view: *mut c_void, action: *const c_char);
}

pub(crate) fn localize(app: &tauri::AppHandle, i18n: &DesktopI18nStore) -> tauri::Result<()> {
    let prompts = serde_json::json!({
        "cancel": i18n.t(SolirTextKey::BrowserCancel),
        "allowOnce": i18n.t(SolirTextKey::ApprovalApproveButton),
        "browse": i18n.t(SolirTextKey::BrowserBrowsePrompt),
        "tools": i18n.t(SolirTextKey::BrowserToolsPrompt),
        "debug": i18n.t(SolirTextKey::BrowserDebugPrompt),
        "enablePrompt": i18n.t(SolirTextKey::BrowserEnablePrompt),
        "publisher": i18n.t(SolirTextKey::BrowserPublisher),
        "pageAccess": i18n.t(SolirTextKey::BrowserPageAccess),
        "enableExtension": i18n.t(SolirTextKey::BrowserEnableExtension),
    });
    let bytes = CString::new(prompts.to_string()).expect("Serialized JSON escapes null bytes");
    app.run_on_main_thread(move || unsafe {
        solir_browser_prompts(bytes.as_ptr());
    })
}

extern "C" fn send(context: *const c_void, payload: *const c_char) {
    if payload.is_null() {
        drop(unsafe { Arc::from_raw(context.cast::<Events>()) });
        return;
    }
    let bytes = unsafe { CStr::from_ptr(payload) }.to_bytes();
    if let Ok(event) = serde_json::from_slice(bytes) {
        unsafe { &*context.cast::<Events>() }.send(event);
    }
}

pub(super) fn observe(view: &Webview, events: Arc<Events>) -> Result<()> {
    view.with_webview(move |web| unsafe {
        let user_profile = events.user_profile;
        solir_browser_observe(
            web.inner(),
            Arc::into_raw(events).cast(),
            send,
            user_profile,
            permitted,
        );
    })
    .map_err(stringify)
}

pub(super) fn action(view: &Webview, action: &str) -> Result<()> {
    let action = CString::new(action).map_err(stringify)?;
    view.with_webview(move |web| unsafe {
        solir_browser_action(web.inner(), action.as_ptr());
    })
    .map_err(stringify)
}

extern "C" fn permitted(context: *const c_void, url: *const c_char, navigation: bool) -> bool {
    let events = unsafe { &*context.cast::<Events>() };
    let Ok(page) = events.page.lock() else {
        return false;
    };
    if url.is_null() {
        return events.user_profile
            && !page.agent_active
            && !page.agent_navigation
            && (navigation || !page.agent_controlled());
    }
    if !navigation && (!events.user_profile || page.agent_controlled()) {
        return false;
    }
    let Some(value) = unsafe { CStr::from_ptr(url) }
        .to_str()
        .ok()
        .and_then(|s| tauri::Url::parse(s).ok())
    else {
        return false;
    };
    page.allows(&value) && matches!(value.scheme(), "http" | "https")
}

pub(super) fn configure(
    builder: tauri::webview::WebviewBuilder<tauri::Wry>,
    preview: bool,
) -> Result<tauri::webview::WebviewBuilder<tauri::Wry>> {
    if preview {
        return Ok(builder);
    }
    let id = crate::delight::profile("browser");
    let config = unsafe {
        objc2::rc::Retained::<objc2_web_kit::WKWebViewConfiguration>::from_raw(
            solir_browser_configuration(id.as_ptr()).cast(),
        )
    }
    .ok_or_else(|| "Cannot create browser profile".to_string())?;
    Ok(builder.with_webview_configuration(config))
}
