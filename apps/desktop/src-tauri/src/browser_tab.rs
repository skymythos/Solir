use super::{page, platform, stringify, Actor, Events, Mode, Page, Result, Tab};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::webview::{NewWindowResponse, PermissionResponse, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};

impl Tab {
    pub(super) fn page(&self) -> Result<std::sync::MutexGuard<'_, Page>> {
        self.page.lock().map_err(stringify)
    }

    pub(super) fn summary(&self) -> Result<Value> {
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

    pub(super) fn mount(&mut self, main: &Webview) -> Result<()> {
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

    pub(super) fn navigate(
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

    pub(super) fn close(&mut self) -> Result<()> {
        if let Some(view) = self.view.as_ref() {
            platform::action(view, "close")?;
            view.close().map_err(stringify)?;
            self.view = None;
        }
        Ok(())
    }

    pub(super) fn live(&self) -> Result<&Webview> {
        self.view
            .as_ref()
            .ok_or_else(|| "Browser tab is suspended".into())
    }

    pub(super) fn render_picker(&self) -> Result<()> {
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

    pub(super) fn toggle_devtools(&self) -> Result<()> {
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
