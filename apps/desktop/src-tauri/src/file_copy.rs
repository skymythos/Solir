use tauri::ipc::{InvokeBody, Request};

const MAX_FILE: usize = 8 << 20;

fn suggested_name(encoded: &str) -> Option<String> {
    if encoded.len() > 512 {
        return None;
    }
    let name = String::from_utf8(hex::decode(encoded).ok()?).ok()?;
    if name.trim().is_empty()
        || matches!(name.as_str(), "." | "..")
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return None;
    }
    Some(name)
}

fn copy_bytes(body: &InvokeBody) -> Result<Vec<u8>, String> {
    match body {
        InvokeBody::Raw(raw) if raw.len() <= MAX_FILE => Ok(raw.clone()),
        _ => Err("Expected a bounded file snapshot".to_owned()),
    }
}

#[tauri::command]
pub async fn save_workspace_copy(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<bool, String> {
    let name = request
        .headers()
        .get("x-solir-filename")
        .and_then(|value| value.to_str().ok())
        .and_then(suggested_name)
        .ok_or("Invalid suggested filename")?;
    let bytes = copy_bytes(request.body())?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_can_create_directories(true)
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    file.write(&bytes).await.map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_a_single_file_name_hint() {
        for name in [
            "..",
            ".",
            "/etc/demo",
            "a/b",
            "a\\b",
            "a:b",
            "a\0b",
            "\n",
            " ",
        ] {
            assert!(suggested_name(&hex::encode(name)).is_none());
        }
        for name in ["Résumé.md", "2026 review.tar.gz", ".gitignore"] {
            assert_eq!(suggested_name(&hex::encode(name)).as_deref(), Some(name));
        }
        assert!(suggested_name("xx").is_none());
        assert!(suggested_name("ff").is_none());
    }

    #[test]
    fn transfers_raw_bytes_only_and_rejects_oversized_copies() {
        let data = vec![0, 255, 0, 65];
        assert_eq!(copy_bytes(&InvokeBody::Raw(data.clone())).unwrap(), data);
        assert!(copy_bytes(&InvokeBody::Raw(vec![0; MAX_FILE + 1])).is_err());
        assert!(copy_bytes(&InvokeBody::Json(serde_json::json!({}))).is_err());
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn finder_reveals_files_and_editors_open_them() {
    use super::{host_open_command, HostAppId, NonEmptyPath};
    let path = NonEmptyPath::parse("/workspace/path with spaces.sh").unwrap();
    for finder in [None, Some(HostAppId::Finder)] {
        let command = host_open_command(&path, finder);
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            ["-R", path.as_str()]
        );
    }
    let command = host_open_command(&path, Some(HostAppId::Vscode));
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["-a", "Visual Studio Code", path.as_str()]
    );
}
