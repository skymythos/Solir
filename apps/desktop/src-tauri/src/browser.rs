use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

const SELECTOR_LIMIT: usize = 8192;
const PAGE_URL_LIMIT: usize = 16384;
const STYLE_ENTRIES: usize = 32;
const STYLE_NAME_LIMIT: usize = 32;
const STYLE_VALUE_LIMIT: usize = 1024;
const RESERVED_IPV4_START: u8 = 224;
const CARRIER_PREFIX: u8 = 100;
const CARRIER_SECOND_OCTET: std::ops::RangeInclusive<u8> = 64..=127;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url, Webview};

#[path = "browser_slot.rs"]
mod slot;
#[path = "browser_tab.rs"]
mod tab;

#[path = "browser_management.rs"]
mod management;
#[path = "browser_page.rs"]
mod page;
pub use page::reload_visible;
#[path = "browser_cookies.rs"]
mod cookies;
#[cfg(target_os = "macos")]
#[path = "browser_macos.rs"]
mod platform;
#[cfg(target_os = "macos")]
pub(crate) use platform::localize;

type Result<T> = std::result::Result<T, String>;

#[derive(Default, Deserialize, Serialize, Clone, Copy)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "fit_scale"
    )]
    scale: Option<f64>,
}

fn fit_scale<'de, D: serde::Deserializer<'de>>(
    raw: D,
) -> std::result::Result<Option<f64>, D::Error> {
    let scale = Option::<f64>::deserialize(raw)?;
    if scale.is_some_and(|n| !(0.001..=1.0).contains(&n)) {
        return Err(serde::de::Error::custom("Invalid viewport scale"));
    }
    Ok(scale)
}

#[derive(Deserialize, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Preview,
    User,
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Actor {
    Agent,
    #[default]
    User,
}

#[derive(Deserialize, Serialize)]
pub struct Pin {
    selector: String,
    index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    area: Option<Bounds>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    editing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    style: Option<HashMap<String, String>>,
}

impl Pin {
    fn bounded(&self) -> bool {
        self.selector.len() <= SELECTOR_LIMIT
            && self.index > 0
            && self
                .page
                .as_ref()
                .is_none_or(|url| url.len() <= PAGE_URL_LIMIT)
            && self.style.as_ref().is_none_or(|style| {
                style.len() <= STYLE_ENTRIES
                    && style
                        .iter()
                        .all(|(k, v)| k.len() <= STYLE_NAME_LIMIT && v.len() <= STYLE_VALUE_LIMIT)
            })
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Request {
    OpenTab {
        tab_id: String,
        url: String,
        mode: Mode,
        bounds: Option<Bounds>,
        actor: Option<Actor>,
        allowed_hosts: Option<Vec<String>>,
    },
    ActivateTab {
        tab_id: String,
        bounds: Option<Bounds>,
    },
    CloseTab {
        tab_id: String,
    },
    Navigate {
        tab_id: String,
        url: String,
        actor: Option<Actor>,
        allowed_hosts: Option<Vec<String>>,
    },
    PageAction {
        tab_id: String,
        command: page::Action,
    },
    GoBack {
        tab_id: String,
    },
    GoForward {
        tab_id: String,
    },
    Reload {
        tab_id: String,
    },
    ToggleDevTools {
        tab_id: String,
    },
    SetBounds {
        bounds: Bounds,
    },
    SetModalVisible {
        visible: bool,
    },
    SetAgentActive {
        tab_id: String,
        active: bool,
        allowed_hosts: Option<Vec<String>>,
    },
    Manage {
        tab_id: String,
        command: management::Control,
    },
    ListTabs,
    ImportJsonCookies {
        raw_payload: String,
        domain_filter: Option<String>,
    },
    ClearCookies,
    SetAnnotationMode {
        tab_id: String,
        enabled: bool,
    },
    SyncAnnotationPins {
        tab_id: String,
        pins: Vec<Pin>,
    },
    CaptureSnapshot {
        tab_id: String,
    },
}

#[derive(Default)]
pub struct BrowserSlotState(Mutex<Slot>);

#[derive(Default)]
struct Slot {
    tabs: Vec<Tab>,
    windows: HashMap<String, Viewport>,
    sequence: u64,
}

#[derive(Default)]
struct Viewport {
    active: Option<String>,
    bounds: Bounds,
    modal: bool,
}

struct Tab {
    id: String,
    mode: Mode,
    view: Option<Webview>,
    page: Arc<Mutex<Page>>,
    last_used: u64,
    zoom: f64,
    fit: f64,
    media_paused: bool,
    picking: bool,
    pins: Vec<Pin>,
}

#[derive(Default)]
struct Page {
    owner: String,
    url: String,
    title: String,
    agent_active: bool,
    can_go_back: bool,
    can_go_forward: bool,
    loading: bool,
    agent_navigation: bool,
    pending_document: Option<u64>,
    hosts: Vec<String>,
}

fn hostname(host: &str) -> String {
    host.trim()
        .trim_end_matches('.')
        .trim_matches(['[', ']'])
        .to_ascii_lowercase()
}

fn restricted_host(host: &str) -> bool {
    if let Ok(address) = host.parse::<IpAddr>() {
        return match address.to_canonical() {
            IpAddr::V4(ip) => {
                let [a, b, _, _] = ip.octets();
                ip.is_private()
                    || ip.is_loopback()
                    || ip.is_link_local()
                    || a == 0
                    || a >= RESERVED_IPV4_START
                    || (a == CARRIER_PREFIX && CARRIER_SECOND_OCTET.contains(&b))
            }
            IpAddr::V6(ip) => {
                ip.is_loopback()
                    || ip.is_unspecified()
                    || ip.is_unique_local()
                    || ip.is_unicast_link_local()
                    || ip.is_multicast()
            }
        };
    }
    !host.contains('.')
        || [".localhost", ".local", ".internal"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
}

impl Page {
    fn agent_controlled(&self) -> bool {
        self.agent_active || self.agent_navigation || self.pending_document.is_some()
    }

    fn commit_document(&mut self, token: u64) {
        if self.pending_document == Some(token) && !self.agent_active && !self.agent_navigation {
            self.pending_document = None;
        }
    }

    fn allows(&self, url: &Url) -> bool {
        let agent = self.agent_active || self.agent_navigation;
        if url.as_str() == "about:blank" {
            return !agent;
        }
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return false;
        }
        let Some(raw) = url.host_str() else {
            return false;
        };
        let host = hostname(raw);
        if matches!(
            host.as_str(),
            "169.254.169.254"
                | "metadata.google.internal"
                | "tauri.localhost"
                | "ipc.localhost"
                | "solir.localhost"
        ) {
            return false;
        }
        if host
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.to_canonical().to_string() == "169.254.169.254")
        {
            return false;
        }
        !agent || self.hosts.contains(&host) || !restricted_host(&host)
    }

    fn prepare(
        &mut self,
        raw: String,
        actor: Option<Actor>,
        hosts: Option<Vec<String>>,
    ) -> Result<Url> {
        let url = Url::parse(raw.trim()).map_err(stringify)?;
        let restricted = self.agent_controlled();
        let previous = self.agent_navigation;
        self.agent_navigation = self.agent_active || actor == Some(Actor::Agent);
        let previous_hosts = self.hosts.clone();
        if let Some(hosts) = hosts {
            self.hosts = hosts.iter().map(|h| hostname(h)).collect();
        }
        if !self.allows(&url) {
            self.agent_navigation = previous;
            self.hosts = previous_hosts;
            return Err("Browser navigation blocked".into());
        }
        self.pending_document =
            (cfg!(target_os = "macos") && restricted && !self.agent_navigation).then(rand::random);
        self.url = url.to_string();
        Ok(url)
    }
}

fn stringify(error: impl std::fmt::Display) -> String {
    error.to_string()
}

struct Events {
    #[cfg(target_os = "macos")]
    user_profile: bool,
    app: AppHandle,
    id: String,
    page: Arc<Mutex<Page>>,
}

impl Events {
    fn send(&self, mut event: Value) {
        let owner = {
            let Ok(mut page) = self.page.lock() else {
                return;
            };
            match event["type"].as_str() {
                Some("userDocument") => {
                    if let Some(token) = event["token"].as_u64() {
                        page.commit_document(token);
                    }
                    return;
                }
                Some("navigation") => {
                    event["agentNavigation"] = json!(page.agent_controlled());
                    page.loading = event["isLoading"].as_bool().unwrap_or(false);
                    page.can_go_back = event["canGoBack"].as_bool().unwrap_or(false);
                    page.can_go_forward = event["canGoForward"].as_bool().unwrap_or(false);
                    if let Some(url) = event["url"].as_str() {
                        page.url = url.to_owned();
                    }
                }
                Some("loadFailed") => {
                    event["agent"] = json!(page.agent_controlled());
                }
                Some("title") => {
                    page.title = event["title"].as_str().unwrap_or_default().to_owned()
                }
                _ => {}
            }
            page.owner.clone()
        };
        if matches!(event["type"].as_str(), Some("debugOn" | "debugOff")) {
            let label = format!("solir-browser-{}", hex::encode(self.id.as_bytes()));
            if let Some(view) = self.app.get_webview(&label) {
                if event["type"] == "debugOff" && view.is_devtools_open() {
                    view.close_devtools();
                }
                if event["type"] == "debugOn"
                    && self.page.lock().is_ok_and(|p| !p.agent_controlled())
                {
                    view.open_devtools();
                }
            }
            return;
        }
        let Some(main) = self.app.get_webview(&owner) else {
            return;
        };
        if event["type"] == "shortcut"
            && matches!(event["key"].as_str(), Some("l" | "d" | "f" | "." | "j"))
        {
            if let Err(error) = main.set_focus() {
                eprintln!("Cannot focus browser controls: {error}");
                return;
            }
        }
        event["tabId"] = json!(self.id);
        if let Err(error) = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('solir:browser-event',{{detail:{event}}}))"
        )) {
            eprintln!("browser event failed: {error}");
        }
    }
}

#[tauri::command]
pub async fn browser_invoke(
    webview: Webview,
    state: tauri::State<'_, BrowserSlotState>,
    request: Request,
) -> Result<Value> {
    let label = webview.label().to_owned();
    if label != "main" && !label.starts_with("detached-") {
        return Err("Untrusted browser client".into());
    }
    let mut browser = state.0.lock().map_err(stringify)?;
    let mut slot = browser.windows.remove(&label).unwrap_or_default();
    browser
        .windows
        .retain(|id, _| webview.get_window(id).is_some());
    let response = browser.invoke(&mut slot, webview, request);
    browser.windows.insert(label, slot);
    response
}

pub fn redock(app: &AppHandle, label: &str) -> Result<()> {
    if !label.starts_with("detached-") {
        return Ok(());
    }
    let Some(source) = app.get_window(label) else {
        return Ok(());
    };
    let main = app.get_window("main").ok_or("Main window unavailable")?;
    for view in source
        .webviews()
        .into_iter()
        .filter(|v| v.label().starts_with("solir-browser-"))
    {
        view.hide().map_err(stringify)?;
        view.reparent(&main).map_err(stringify)?;
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::*;
    use tauri::webview::{PageLoadEvent, WebviewBuilder};

    pub(super) fn observe(
        builder: WebviewBuilder<tauri::Wry>,
        events: Arc<Events>,
    ) -> WebviewBuilder<tauri::Wry> {
        let title = events.clone();
        builder.on_document_title_changed(move |_, value| {
            title.send(json!({"type":"title","title":value}));
        }).on_page_load(move |view, page| {
            let nav = events.clone();
            let url = page.url().to_string();
            let loading = matches!(page.event(), PageLoadEvent::Started);
            if let Err(error) = view.eval_with_callback(
                "[window.navigation?.canGoBack ?? (history.length > 1), window.navigation?.canGoForward ?? false]",
                move |raw| {
                    let [back,forward] = serde_json::from_str::<[bool;2]>(&raw).unwrap_or_default();
                    nav.send(json!({"type":"navigation","url":url,"isLoading":loading,
                        "canGoBack":back,"canGoForward":forward}));
                }
            ) { eprintln!("browser history unavailable: {error}"); }
        })
    }

    pub(super) fn action(view: &Webview, command: &str) -> Result<()> {
        let script = match command {
            "page:{\"action\":\"stopLoading\"}" => "window.stop()",
            "page:{\"action\":\"reloadFromOrigin\"}" => "location.reload()",
            "forward" => "history.forward()",
            "back" => "history.back()",
            "close" | "cover" | "snapshot" | "clearSnapshot" | "stopPicking" => return Ok(()),
            _ => return Err("Element selection requires WebKit on macOS".into()),
        };
        view.eval(script).map_err(stringify)
    }
}

#[cfg(test)]
#[path = "browser_tests.rs"]
mod tests;
