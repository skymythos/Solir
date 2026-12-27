use super::{platform, stringify, Mode, Page, Result, Tab};
use serde::{Deserialize, Serialize};

const ORIGIN_LIMIT: usize = 2048;
const TARGET_ID_LIMIT: usize = 256;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    Browse,
    Download,
    Upload,
    Camera,
    Microphone,
    Tools,
    Debug,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Rule {
    Inherit,
    Block,
    Ask,
    Allow,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransferAction {
    Cancel,
    Pause,
    Resume,
    Reveal,
    Remove,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionAction {
    Enable,
    Disable,
    Pin,
    Unpin,
    Run,
    Remove,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Control {
    Inspect {},
    ChooseDirectory {},
    RevealDirectory {},
    AskLocation {
        enabled: bool,
    },
    SetPermission {
        origin: String,
        permission: Permission,
        value: Rule,
    },
    RemoveSite {
        origin: String,
    },
    Transfer {
        id: String,
        action: TransferAction,
    },
    ClearFinished {},
    AddExtension {},
    Extension {
        id: String,
        action: ExtensionAction,
    },
    ExtensionStore {},
}

fn admits(mode: Mode, page: &Page, command: &Control) -> bool {
    if mode != Mode::User || page.agent_controlled() {
        return false;
    }
    match command {
        Control::SetPermission { origin, .. } => origin.len() <= ORIGIN_LIMIT,
        Control::RemoveSite { origin } => !origin.is_empty() && origin.len() <= ORIGIN_LIMIT,
        Control::Transfer { id, .. } | Control::Extension { id, .. } => {
            !id.is_empty() && id.len() <= TARGET_ID_LIMIT
        }
        _ => true,
    }
}

impl Tab {
    pub(super) fn manage(&self, owner: &str, command: Control) -> Result<()> {
        {
            let page = self.page()?;
            if page.owner != owner || !admits(self.mode, &page, &command) {
                return Err("Browser settings require an active user tab".into());
            }
        }
        let message = serde_json::to_string(&command).map_err(stringify)?;
        platform::action(self.live()?, &format!("profile:{message}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn management_never_crosses_preview_or_agent_boundaries() {
        let mut page = Page::default();
        let command = Control::ChooseDirectory {};
        assert!(admits(Mode::User, &page, &command));
        assert!(!admits(Mode::Preview, &page, &command));
        page.agent_active = true;
        assert!(!admits(Mode::User, &page, &command));
        page.agent_active = false;
        page.agent_navigation = true;
        assert!(!admits(Mode::User, &page, &command));
        assert!(
            serde_json::from_str::<Control>(r#"{"kind":"chooseDirectory","path":"/tmp"}"#).is_err()
        );
        assert!(serde_json::from_str::<Control>(
            r#"{"kind":"transfer","action":"execute","id":"a"}"#
        )
        .is_err());
    }
}
