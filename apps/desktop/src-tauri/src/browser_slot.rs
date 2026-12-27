use super::{
    cookies, hostname, platform, stringify, Bounds, Mode, Page, Request, Result, Slot, Tab,
    Viewport,
};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{LogicalPosition, LogicalSize, Rect, Webview};

const LIVE_TAB_LIMIT: usize = 10;
const TAB_ID_LIMIT: usize = 256;
const PIN_LIMIT: usize = 256;

impl Slot {
    fn tab(&mut self, id: &str) -> Result<&mut Tab> {
        self.tabs
            .iter_mut()
            .find(|tab| tab.id == id)
            .ok_or_else(|| "Unknown browser tab".into())
    }

    pub(super) fn active_view(&self, slot: &Viewport) -> Option<&Webview> {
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
        if self.tabs.iter().filter(|t| t.view.is_some()).count() > LIVE_TAB_LIMIT {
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

    pub(super) fn invoke(
        &mut self,
        slot: &mut Viewport,
        main: Webview,
        request: Request,
    ) -> Result<Value> {
        match request {
            Request::OpenTab {
                tab_id,
                url,
                mode,
                bounds,
                actor,
                allowed_hosts,
            } => {
                if tab_id.is_empty() || tab_id.len() > TAB_ID_LIMIT {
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
                if pins.len() > PIN_LIMIT || pins.iter().any(|pin| !pin.bounded()) {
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
