use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl};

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
        self.selector.len() <= 8192
            && self.index > 0
            && self.page.as_ref().is_none_or(|url| url.len() <= 16384)
            && self.style.as_ref().is_none_or(|style| {
                style.len() <= 32 && style.iter().all(|(k, v)| k.len() <= 32 && v.len() <= 1024)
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
                    || a >= 224
                    || (a == 100 && (64..=127).contains(&b))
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

impl Tab {
    fn page(&self) -> Result<std::sync::MutexGuard<'_, Page>> {
        self.page.lock().map_err(stringify)
    }

    fn summary(&self) -> Result<Value> {
        let page = self.page()?;
        let partition = match self.mode {
            Mode::Preview => format!("solir-preview-{}", self.id),
            Mode::User => "persist:solir-browser".to_owned(),
        };
        Ok(
            json!({"tabId": self.id, "mode": self.mode, "url": page.url, "title": page.title,
            "canGoBack":page.can_go_back,"canGoForward":page.can_go_forward,"isLoading":page.loading,
            "webKit":cfg!(target_os="macos"),"zoom":self.zoom,"mediaPaused":self.media_paused,
            "suspended": self.view.is_none(), "agentActive": page.agent_active,
            "agentNavigation":page.agent_controlled(),"partition": partition}),
        )
    }

    fn mount(&mut self, main: &Webview) -> Result<()> {
        if let Some(view) = &self.view {
            if view.window().label() != main.label() {
                view.hide().map_err(stringify)?;
                view.reparent(&main.window()).map_err(stringify)?;
            }
            self.page()?.owner = main.label().into();
            return Ok(());
        }
        self.page()?.owner = main.label().into();
        let url = Url::parse(&self.page()?.url).map_err(stringify)?;
        let events = Arc::new(Events {
            #[cfg(target_os = "macos")]
            user_profile: self.mode == Mode::User,
            app: main.app_handle().clone(),
            id: self.id.clone(),
            page: self.page.clone(),
        });
        let guard = events.clone();
        let label = format!("solir-browser-{}", hex::encode(self.id.as_bytes()));
        let preview = self.mode == Mode::Preview;
        let mut initial = url.clone();
        if cfg!(target_os = "macos") && !preview {
            initial = Url::parse("about:blank").map_err(stringify)?;
        }
        let builder = WebviewBuilder::new(label, WebviewUrl::External(initial))
            .incognito(preview)
            .profile_identifier(crate::delight::profile("browser"))
            .devtools(!preview)
            .on_permission_request(|_, _| PermissionResponse::Deny)
            .on_download(|_, _| false)
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_navigation(move |url| {
                if guard.page.lock().is_ok_and(|page| page.allows(url)) {
                    return true;
                }
                guard.send(json!({"type":"blocked","url":url.as_str(),"reason":"Browser navigation blocked"}));
                false
            });
        #[cfg(target_os = "macos")]
        let builder = platform::configure(builder, preview)?;
        #[cfg(not(target_os = "macos"))]
        let builder = platform::observe(builder, events);
        #[cfg(target_os = "linux")]
        let builder = builder.data_directory(
            main.path()
                .app_data_dir()
                .map_err(stringify)?
                .join("browser"),
        );
        let view = main
            .window()
            .add_child(
                builder,
                LogicalPosition::new(-10, -10),
                LogicalSize::new(1, 1),
            )
            .map_err(stringify)?;
        view.hide().map_err(stringify)?;
        #[cfg(target_os = "macos")]
        {
            platform::observe(&view, events)?;
            if !preview {
                self.load(&view, url)?;
            }
        }
        self.fit = 1.0;
        if (self.zoom - 1.0).abs() > f64::EPSILON {
            view.set_zoom(self.zoom).map_err(stringify)?;
        }
        self.view = Some(view);
        if self.media_paused {
            self.page_action(page::Action::PauseMedia {})?;
        }
        if self.picking {
            self.render_picker()?;
        }
        Ok(())
    }

    fn load(&self, view: &Webview, url: Url) -> Result<()> {
        let restricted = self.page()?.agent_controlled();
        if restricted && view.is_devtools_open() {
            view.close_devtools();
        }
        #[cfg(target_os = "macos")]
        if restricted {
            platform::action(view, "restrict")?;
            let pending = self.page()?.pending_document;
            if let Some(token) = pending {
                return platform::action(view, &format!("userDocument:{token}:{url}"));
            }
        }
        view.navigate(url).map_err(stringify)
    }

    fn navigate(
        &self,
        url: String,
        actor: Option<Actor>,
        hosts: Option<Vec<String>>,
    ) -> Result<()> {
        let url = self.page()?.prepare(url, actor, hosts)?;
        if let Some(view) = &self.view {
            self.load(view, url)?;
        }
        Ok(())
    }

    fn close(&mut self) -> Result<()> {
        if let Some(view) = self.view.as_ref() {
            platform::action(view, "close")?;
            view.close().map_err(stringify)?;
            self.view = None;
        }
        Ok(())
    }

    fn live(&self) -> Result<&Webview> {
        self.view
            .as_ref()
            .ok_or_else(|| "Browser tab is suspended".into())
    }

    fn render_picker(&self) -> Result<()> {
        if !self.picking {
            return platform::action(self.live()?, "stopPicking");
        }
        let pins = serde_json::to_string(&self.pins).map_err(stringify)?;
        let picker = include_str!("../../native/browser-picker.js");
        let adjustments = include_str!("../../native/browser-adjustments.js");
        let can_adjust = !self.page()?.agent_controlled();
        platform::action(
            self.live()?,
            &format!("picker:{adjustments}\n{picker}\nsolirPickElements({pins},{can_adjust})"),
        )
    }

    fn toggle_devtools(&self) -> Result<()> {
        if self.mode != Mode::User || self.page()?.agent_controlled() {
            return Err("DevTools requires a user-controlled tab".into());
        }
        let view = self.live()?;
        if view.is_devtools_open() {
            view.close_devtools();
        } else {
            #[cfg(target_os = "macos")]
            platform::action(view, "requestDebug")?;
            #[cfg(not(target_os = "macos"))]
            view.open_devtools();
        }
        Ok(())
    }
}

impl Slot {
    fn tab(&mut self, id: &str) -> Result<&mut Tab> {
        self.tabs
            .iter_mut()
            .find(|tab| tab.id == id)
            .ok_or_else(|| "Unknown browser tab".into())
    }

    fn active_view(&self, slot: &Viewport) -> Option<&Webview> {
        self.tabs
            .iter()
            .find(|tab| Some(&tab.id) == slot.active.as_ref())?
            .view
            .as_ref()
    }

    fn sync(&mut self, slot: &Viewport) -> Result<()> {
        let Some(tab) = self
            .tabs
            .iter_mut()
            .find(|tab| Some(&tab.id) == slot.active.as_ref())
        else {
            return Ok(());
        };
        let Some(view) = tab.view.as_ref() else {
            return Ok(());
        };
        let Bounds {
            x,
            y,
            width,
            height,
            scale,
        } = slot.bounds;
        if slot.modal || width <= 0 || height <= 0 {
            return view.hide().map_err(stringify);
        }
        view.set_bounds(Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(width, height).into(),
        })
        .map_err(stringify)?;
        let fit = scale.unwrap_or(1.0);
        if (fit - tab.fit).abs() > f64::EPSILON {
            view.set_zoom(tab.zoom * fit).map_err(stringify)?;
            tab.fit = fit;
        }
        view.show().map_err(stringify)
    }

    fn activate(
        &mut self,
        slot: &mut Viewport,
        main: &Webview,
        id: String,
        bounds: Option<Bounds>,
    ) -> Result<()> {
        self.sequence += 1;
        let sequence = self.sequence;
        let tab = self.tab(&id)?;
        tab.mount(main)?;
        tab.last_used = sequence;
        if let Some(previous) = self.active_view(slot) {
            previous.hide().map_err(stringify)?;
        }
        for other in self.windows.values_mut() {
            if other.active.as_ref() == Some(&id) {
                other.active = None;
            }
        }
        slot.active = Some(id);
        if let Some(bounds) = bounds {
            slot.bounds = bounds;
        }
        self.sync(slot)?;
        if self.tabs.iter().filter(|t| t.view.is_some()).count() > 10 {
            let candidate = self
                .tabs
                .iter_mut()
                .filter(|t| {
                    t.view.is_some()
                        && !self
                            .windows
                            .values()
                            .any(|v| v.active.as_ref() == Some(&t.id))
                        && t.page.lock().is_ok_and(|p| !p.agent_active)
                })
                .min_by_key(|t| t.last_used);
            if let Some(tab) = candidate.filter(|t| t.last_used != sequence) {
                tab.close()?;
            }
        }
        Ok(())
    }

    fn user_view(&self, slot: &Viewport) -> Result<&Webview> {
        let tab = self
            .tabs
            .iter()
            .find(|t| t.mode == Mode::User && Some(&t.id) == slot.active.as_ref())
            .ok_or("Open a user browser tab first")?;
        if tab.page()?.agent_controlled() {
            return Err("Cookies require a user-controlled tab".into());
        }
        tab.live()
    }

    fn invoke(&mut self, slot: &mut Viewport, main: Webview, request: Request) -> Result<Value> {
        match request {
            Request::OpenTab {
                tab_id,
                url,
                mode,
                bounds,
                actor,
                allowed_hosts,
            } => {
                if tab_id.is_empty() || tab_id.len() > 256 {
                    return Err("Invalid browser tab id".into());
                }
                if let Ok(tab) = self.tab(&tab_id) {
                    if tab.mode != mode {
                        return Err("Browser partition mismatch".into());
                    }
                    tab.navigate(url, actor, allowed_hosts)?;
                } else {
                    let mut page = Page::default();
                    page.prepare(url, actor, allowed_hosts)?;
                    let mut tab = Tab {
                        id: tab_id.clone(),
                        mode,
                        view: None,
                        page: Arc::new(Mutex::new(page)),
                        last_used: 0,
                        zoom: 1.0,
                        fit: 1.0,
                        media_paused: false,
                        picking: false,
                        pins: Vec::new(),
                    };
                    tab.mount(&main)?;
                    self.tabs.push(tab);
                }
                self.activate(slot, &main, tab_id, bounds)?;
            }
            Request::ActivateTab { tab_id, bounds } => {
                self.activate(slot, &main, tab_id, bounds)?
            }
            Request::CloseTab { tab_id } => {
                if let Some(index) = self.tabs.iter().position(|t| t.id == tab_id) {
                    self.tabs[index].close()?;
                    self.tabs.remove(index);
                }
                if slot.active == Some(tab_id) {
                    slot.active = None;
                }
            }
            Request::Navigate {
                tab_id,
                url,
                actor,
                allowed_hosts,
            } => {
                self.tab(&tab_id)?.navigate(url, actor, allowed_hosts)?;
            }
            Request::SetBounds { bounds } => {
                slot.bounds = bounds;
                self.sync(slot)?;
                return Ok(json!({"ok": true}));
            }
            Request::SetModalVisible { visible } => {
                if slot.modal == visible {
                    return Ok(json!({"ok":true}));
                }
                slot.modal = visible;
                if let Some(view) = self.active_view(slot) {
                    platform::action(view, if visible { "cover" } else { "clearSnapshot" })?;
                }
                self.sync(slot)?;
                return Ok(json!({"ok": true}));
            }
            Request::SetAgentActive {
                tab_id,
                active,
                allowed_hosts,
            } => {
                let tab = self.tab(&tab_id)?;
                if active {
                    tab.mount(&main)?;
                }
                if let Some(view) = tab.view.as_ref().filter(|_| active) {
                    if view.is_devtools_open() {
                        view.close_devtools();
                    }
                }
                let mut page = tab.page()?;
                page.agent_active = active;
                page.agent_navigation |= active;
                if active {
                    page.pending_document = None;
                }
                if let Some(hosts) = allowed_hosts {
                    page.hosts = hosts.iter().map(|h| hostname(h)).collect();
                }
                drop(page);
                #[cfg(target_os = "macos")]
                if active {
                    platform::action(tab.live()?, "restrict")?;
                }
                if tab.picking && tab.view.is_some() {
                    tab.render_picker()?;
                }
            }
            Request::PageAction { tab_id, command } => {
                if slot.active.as_ref() != Some(&tab_id) {
                    return Err("Inactive browser tab".into());
                }
                self.tab(&tab_id)?.page_action(command)?;
            }
            Request::GoBack { tab_id } => platform::action(self.tab(&tab_id)?.live()?, "back")?,
            Request::GoForward { tab_id } => {
                platform::action(self.tab(&tab_id)?.live()?, "forward")?
            }
            Request::Reload { tab_id } => self.tab(&tab_id)?.live()?.reload().map_err(stringify)?,
            Request::ToggleDevTools { tab_id } => self.tab(&tab_id)?.toggle_devtools()?,
            Request::CaptureSnapshot { tab_id } => {
                platform::action(self.tab(&tab_id)?.live()?, "snapshot")?
            }
            Request::SetAnnotationMode { tab_id, enabled } => {
                let tab = self.tab(&tab_id)?;
                let previous = tab.picking;
                tab.picking = enabled;
                if let Err(error) = tab.render_picker() {
                    tab.picking = previous;
                    return Err(error);
                }
            }
            Request::SyncAnnotationPins { tab_id, pins } => {
                if pins.len() > 256 || pins.iter().any(|pin| !pin.bounded()) {
                    return Err("Annotation is too large".into());
                }
                let tab = self.tab(&tab_id)?;
                tab.pins = pins;
                if tab.picking {
                    tab.render_picker()?;
                }
            }
            Request::ImportJsonCookies {
                raw_payload,
                domain_filter,
            } => return cookies::import(self.user_view(slot)?, raw_payload, domain_filter),
            Request::ClearCookies => cookies::clear(self.user_view(slot)?)?,
            Request::Manage { tab_id, command } => {
                if slot.active.as_ref() != Some(&tab_id) {
                    return Err("Inactive browser tab".into());
                }
                self.tab(&tab_id)?.manage(main.label(), command)?;
                return Ok(json!({"ok":true}));
            }
            Request::ListTabs => {}
        }
        let tabs = self
            .tabs
            .iter()
            .map(Tab::summary)
            .collect::<Result<Vec<_>>>()?;
        Ok(json!({"ok":true,"tabs":tabs,"activeTabId":slot.active}))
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
    use tauri::webview::PageLoadEvent;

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
mod tests {
    use super::*;

    #[test]
    fn browser_url_guardrail_blocks_file_and_metadata_ips() {
        let page = Page::default();
        for raw in [
            "https://example.com",
            "http://127.0.0.1:5173/app",
            "about:blank",
        ] {
            assert!(page.allows(&Url::parse(raw).unwrap()));
        }
        for raw in [
            "file:///etc/passwd",
            "http://169.254.169.254/latest/meta-data",
            "http://metadata.google.internal./computeMetadata/v1/",
            "tauri://localhost",
            "http://tauri.localhost",
            "https://[::ffff:169.254.169.254]",
        ] {
            assert!(!page.allows(&Url::parse(raw).unwrap()));
        }
    }

    #[test]
    fn navigation_source_is_guarded_until_explicit_user_navigation() {
        let mut page = Page::default();
        let url = "https://example.com/guide".to_string();
        page.prepare(url.clone(), Some(Actor::Agent), None).unwrap();
        assert!(!page.agent_active && page.agent_controlled());
        assert!(page.prepare("file:///invalid".into(), None, None).is_err());
        assert!(page.agent_controlled());
        page.prepare(url.clone(), None, None).unwrap();
        #[cfg(target_os = "macos")]
        {
            assert!(page.agent_controlled());
            let superseded = page.pending_document.unwrap();
            page.prepare(url.clone(), None, None).unwrap();
            page.commit_document(superseded);
            assert!(page.agent_controlled());
            page.commit_document(page.pending_document.unwrap());
        }
        assert!(!page.agent_controlled());
        page.agent_active = true;
        page.prepare(url, None, None).unwrap();
        page.agent_active = false;
        assert!(page.agent_controlled());
    }

    #[test]
    fn agent_redirects_obey_the_same_host_rules() {
        let mut page = Page::default();
        page.prepare(
            "https://example.com".into(),
            Some(Actor::Agent),
            Some(vec!["LOCALHOST.".into()]),
        )
        .unwrap();
        assert!(page.allows(&Url::parse("http://localhost:3000").unwrap()));
        for raw in [
            "http://127.1",
            "http://[::1]",
            "http://[::ffff:127.0.0.1]",
            "http://a.internal",
            "http://10.0.0.1",
            "http://localhost.attacker.local",
        ] {
            assert!(!page.allows(&Url::parse(raw).unwrap()));
        }
    }

    #[test]
    fn viewport_scale_is_bounded_and_optional() {
        let parse = |scale: f64| {
            serde_json::from_value::<Bounds>(
                json!({"x":0,"y":10,"width":400,"height":300,"scale":scale}),
            )
        };
        for scale in [0.0, -1.0, 1.1] {
            assert!(parse(scale).is_err());
        }
        assert_eq!(parse(0.5).unwrap().scale, Some(0.5));
        let raw = json!({"x":0,"y":10,"width":400,"height":300});
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<Bounds>(raw.clone()).unwrap()).unwrap(),
            raw
        );
    }

    #[test]
    fn stave_bounds_and_activation_are_slot_scoped() {
        let _: Request = serde_json::from_value(
            json!({"op":"openTab","tabId":"t","url":"about:blank","mode":"preview"}),
        )
        .unwrap();
        let _: Request = serde_json::from_value(json!({"op":"activateTab","tabId":"t"})).unwrap();
        let _: Request = serde_json::from_value(
            json!({"op":"setBounds","bounds":{"x":0,"y":0,"width":0,"height":0}}),
        )
        .unwrap();
        let pin: Pin =
            serde_json::from_value(json!({"selector":"#id","index":1,"comment":"private"}))
                .unwrap();
        assert_eq!(
            serde_json::to_value(pin).unwrap(),
            json!({"selector":"#id","index":1})
        );
    }
}
