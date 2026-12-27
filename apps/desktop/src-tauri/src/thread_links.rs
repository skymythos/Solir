use std::sync::Mutex;
use tauri::{Manager, Webview};

pub(crate) const SESSION_ID_LIMIT: usize = 255;
#[cfg(any(test, target_os = "macos"))]
const FRAGMENT_LIMIT: usize = 1024;

#[derive(Default)]
pub struct Pending(Mutex<Option<String>>);

#[cfg(any(test, target_os = "macos"))]
fn accepted(url: &tauri::Url) -> bool {
    if url.scheme() != "solir"
        || url.host_str() != Some("thread")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
    {
        return false;
    }
    let id = url.path().strip_prefix('/').unwrap_or_default();
    if id.is_empty()
        || id.len() > SESSION_ID_LIMIT
        || id.contains("..")
        || id.starts_with('.')
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    {
        return false;
    }
    url.fragment().is_none_or(|part| {
        !part.is_empty()
            && part.len() <= FRAGMENT_LIMIT
            && part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_:.%".contains(&c))
    })
}

#[cfg(target_os = "macos")]
pub fn opened(app: &tauri::AppHandle, urls: &[tauri::Url]) {
    let Some(link) = urls.iter().rev().find(|url| accepted(url)) else {
        return;
    };
    if let Ok(mut pending) = app.state::<Pending>().0.lock() {
        *pending = Some(link.to_string());
    }
    if let Some(main) = app.get_webview_window("main") {
        if let Err(error) = main.eval("window.dispatchEvent(new Event('solir:thread-link'))") {
            eprintln!("Conversation link: {error}")
        }
        if let Err(error) = main
            .show()
            .and_then(|()| main.unminimize())
            .and_then(|()| main.set_focus())
        {
            eprintln!("Show conversation: {error}")
        }
    }
}

#[tauri::command]
pub fn take_thread_link(
    webview: Webview,
    pending: tauri::State<'_, Pending>,
) -> Result<Option<String>, String> {
    if webview.label() != "main" {
        return Err("Main window required".into());
    }
    Ok(pending.0.lock().map_err(|err| err.to_string())?.take())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thread_links_reject_commands_and_foreign_targets() {
        for url in [
            "solir://thread/sess-1",
            "solir://thread/sess-23#blk-a-5",
            "solir://thread/sess-foo#assistant%3A1",
        ] {
            assert!(accepted(&tauri::Url::parse(url).unwrap()), "{url}");
        }
        for url in [
            "solir://thread/",
            "solir://thread/sess-1?send=1",
            "solir://user@thread/sess",
            "solir://thread/%2e%2e%2fhome",
            "solir://thread/id/other",
            "solir://attachments/secret",
            "https://thread/sess",
        ] {
            assert!(!accepted(&tauri::Url::parse(url).unwrap()), "{url}");
        }
    }
}
