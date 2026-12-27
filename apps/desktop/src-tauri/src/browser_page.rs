use super::{platform, stringify, BrowserSlotState, Mode, Page, Result, Tab, Url};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const FIND_QUERY_LIMIT: usize = 4096;
const REQUEST_ID_LIMIT: usize = 64;

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    StopLoading {},
    ReloadFromOrigin {},
    Focus {},
    Zoom {
        factor: f64,
    },
    Find {
        request_id: String,
        query: String,
        backwards: bool,
        sensitive: bool,
    },
    ClearFind {},
    Print {
        url: String,
    },
    OpenExternal {
        url: String,
    },
    CopyScreenshot {},
    ClearCache {},
    PauseMedia {},
    ResumeMedia {},
    HideMarkers {},
    ShowMarkers {},
    PeekOriginal {},
    EndPeek {},
}

impl Action {
    fn validate(&self, user: bool, agent: bool) -> Result<()> {
        match self {
            Self::Zoom { factor } if !(0.25..=4.0).contains(factor) => {
                Err("Invalid zoom level".into())
            }
            Self::Find {
                request_id, query, ..
            } if query.is_empty()
                || query.len() > FIND_QUERY_LIMIT
                || request_id.len() > REQUEST_ID_LIMIT
                || request_id.is_empty() =>
            {
                Err("Invalid find request".into())
            }
            Self::Print { .. } | Self::OpenExternal { .. } if !user || agent => {
                Err("A user-controlled page is required".into())
            }
            Self::ClearCache {} if !user || agent => {
                Err("Browser cache requires a user-controlled tab".into())
            }
            Self::CopyScreenshot {} if agent => {
                Err("Screenshot requires a user-controlled tab".into())
            }
            _ => Ok(()),
        }
    }
}

impl Page {
    fn validate_document(&self, expected: &str) -> Result<()> {
        if self.agent_controlled()
            || self.loading
            || self.url != expected
            || expected.len() > super::PAGE_URL_LIMIT
        {
            return Err("The document has changed".into());
        }
        let url = Url::parse(&self.url).map_err(stringify)?;
        if !matches!(url.scheme(), "http" | "https") || !self.allows(&url) {
            return Err("Unsupported document".into());
        }
        Ok(())
    }
}

impl Tab {
    pub(super) fn page_action(&mut self, action: Action) -> Result<()> {
        {
            let page = self.page()?;
            action.validate(self.mode == Mode::User, page.agent_controlled())?;
            if let Action::Print { url } | Action::OpenExternal { url } = &action {
                page.validate_document(url)?;
            }
        }
        let view = self.live()?;
        match action {
            Action::Focus {} => view.set_focus().map_err(stringify)?,
            Action::Zoom { factor } => {
                view.set_zoom(factor * self.fit).map_err(stringify)?;
                self.zoom = factor;
            }
            _ => {
                let raw = serde_json::to_string(&action).map_err(stringify)?;
                platform::action(view, &format!("page:{raw}"))?;
                match action {
                    Action::PauseMedia {} => self.media_paused = true,
                    Action::ResumeMedia {} => self.media_paused = false,
                    _ => {}
                }
            }
        }
        Ok(())
    }
}

pub fn reload_visible(app: &AppHandle) -> bool {
    let Some(window) = app.get_focused_window() else {
        return false;
    };
    let state = app.state::<BrowserSlotState>();
    let Ok(browser) = state.0.try_lock() else {
        return true;
    };
    let Some(slot) = browser.windows.get(window.label()) else {
        return false;
    };
    if slot.bounds.width <= 0 || slot.bounds.height <= 0 {
        return false;
    }
    let Some(view) = browser.active_view(slot) else {
        return false;
    };
    if !slot.modal {
        if let Err(error) = view.reload() {
            eprintln!("Page reload failed: {error}");
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn actions_are_closed_and_bounded() {
        for value in [
            json!({"action":"evaluate","script":"x"}),
            json!({"action":"stopLoading","script":"x"}),
            json!({"action":"zoom","factor":"NaN"}),
        ] {
            assert!(serde_json::from_value::<Action>(value).is_err());
        }
        assert!(Action::Zoom { factor: 0.2 }.validate(true, false).is_err());
        assert!(Action::Zoom { factor: 1.25 }.validate(false, false).is_ok());
        assert!(Action::ClearCache {}.validate(false, false).is_err());
        assert!(Action::ClearCache {}.validate(true, true).is_err());
        assert!(Action::CopyScreenshot {}.validate(true, true).is_err());
    }

    #[test]
    fn only_the_active_user_document_can_be_opened_or_printed() {
        let url = "https://example.invalid/guide?view=1";
        let mut page = Page {
            url: url.into(),
            ..Default::default()
        };
        for action in ["openExternal", "print"] {
            let parsed =
                serde_json::from_value::<Action>(json!({"action":action,"url":url})).unwrap();
            assert!(parsed.validate(true, false).is_ok());
            assert!(parsed.validate(false, false).is_err());
            assert!(parsed.validate(true, true).is_err());
            assert!(serde_json::from_value::<Action>(
                json!({"action":action,"url":url,"app":"Other"})
            )
            .is_err());
        }
        assert!(page.validate_document(url).is_ok());
        assert!(page
            .validate_document("https://example.invalid/other")
            .is_err());
        page.loading = true;
        assert!(page.validate_document(url).is_err());
        page.loading = false;
        page.agent_navigation = true;
        assert!(page.validate_document(url).is_err());
        page.agent_navigation = false;
        for invalid in [
            "about:blank",
            "file:///tmp/example",
            "https://name:pass@example.invalid",
            "http://tauri.localhost/",
        ] {
            page.url = invalid.into();
            assert!(page.validate_document(invalid).is_err());
        }
    }

    #[test]
    fn find_is_only_data() {
        let action=serde_json::from_value::<Action>(json!({"action":"find","requestId":"a","backwards":true,"sensitive":false,"query":"query \""})).unwrap();
        assert!(action.validate(false, false).is_ok());
        assert_eq!(serde_json::to_value(action).unwrap()["requestId"], "a");
    }
}
