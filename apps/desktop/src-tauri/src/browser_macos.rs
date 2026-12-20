use super::{stringify, Events, Result};
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::Arc;
use tauri::Webview;

extern "C" {
    fn solir_browser_observe(
        view: *mut c_void,
        context: *const c_void,
        send: extern "C" fn(*const c_void, *const c_char),
    );
    fn solir_browser_action(view: *mut c_void, action: *const c_char);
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
        solir_browser_observe(web.inner(), Arc::into_raw(events).cast(), send);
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
