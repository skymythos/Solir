mod dictionary;
use dictionary::{dictionary_file, normalize, read_dictionary, save_dictionary, Dictionary, Entry};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
};
use tauri::{State, Webview};

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Screenshot,
    AxTree,
    Both,
}

#[cfg(target_os = "macos")]
fn capture(mode: Mode, title: &str) -> Result<Value, String> {
    use std::ffi::{c_char, CStr, CString};
    use std::sync::mpsc;
    extern "C" {
        fn solir_capture_media(
            mode: *const c_char,
            target: *const c_char,
            context: usize,
            callback: extern "C" fn(usize, *const c_char),
        );
    }
    extern "C" fn receive(context: usize, result: *const c_char) {
        let sender = unsafe { Box::from_raw(context as *mut mpsc::Sender<Vec<u8>>) };
        let bytes = unsafe { CStr::from_ptr(result).to_bytes() };
        let _ = sender.send(bytes.to_vec());
    }
    let name = match mode {
        Mode::AxTree => c"ax_tree",
        Mode::Screenshot => c"screenshot",
        Mode::Both => c"both",
    };
    let target = CString::new(title).map_err(message)?;
    let (sender, receiver) = mpsc::channel::<Vec<u8>>();
    let context = Box::into_raw(Box::new(sender)) as usize;
    unsafe { solir_capture_media(name.as_ptr(), target.as_ptr(), context, receive) };
    let bytes = crate::native_wait::Receipt::Capture
        .receive(receiver)
        .map_err(message)?;
    serde_json::from_slice(&bytes).map_err(message)
}

#[cfg(not(target_os = "macos"))]
fn capture(_: Mode, _: &str) -> Result<Value, String> {
    Err("window_capture_unavailable".into())
}

fn appshot(mode: Mode, title: &str, raw: Value) -> Value {
    let tree = raw["axTreeSummary"]
        .as_str()
        .map(|s| &s[..s.floor_char_boundary(4096)]);
    let screenshot = raw["screenshotDataUrl"].as_str();
    let mut payload = json!({
        "ok": screenshot.is_some() || tree.is_some(),
        "mode": mode,
        "windowTitle": raw["windowTitle"].as_str().unwrap_or(title),
        "screenshotDataUrl": screenshot,
        "axTreeSummary": tree,
        "capturedAtUnixMs": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(),
        "localOnlyGuaranteed": true
    });
    if let Some(error) = raw["error"].as_str() {
        payload["error"] = json!(error);
    }
    payload
}

#[tauri::command]
pub async fn capture_appshot(mode: Mode, target_title: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let title = target_title.as_deref().unwrap_or_default().trim();
        let result = capture(mode, title).unwrap_or_else(|error| json!({"error":error}));
        appshot(mode, title, result)
    })
    .await
    .map_err(message)
}

fn speech_helper() -> Option<PathBuf> {
    std::env::var_os("SOLIR_SPEECH_BIN")
        .map(PathBuf::from)
        .or_else(|| Some(std::env::current_exe().ok()?.parent()?.join("solir-speech")))
        .filter(|p| p.is_absolute() && p.is_file())
}

fn engine() -> (&'static str, Option<PathBuf>) {
    let path = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path).chain([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]) {
        if !dir.is_absolute() {
            continue;
        }
        for name in ["whisper-cli", "whisper"] {
            let path = dir
                .join(name)
                .with_extension(std::env::consts::EXE_EXTENSION);
            if path.is_file() {
                return ("whisper-local", Some(path));
            }
        }
    }
    if let Some(helper) = speech_helper() {
        return ("apple-sf-speech", Some(helper));
    }
    ("dictionary-only", None)
}

#[tauri::command]
pub fn dictation_status() -> Value {
    let (engine, binary) = engine();
    let path = dictionary_file();
    json!({"available": binary.is_some(), "engine": engine, "binaryPath": binary,
        "offlineGuaranteed":true, "cloudUploadBlocked":true, "dictionaryPath": path,
        "dictionary": read_dictionary(&path)})
}

#[tauri::command]
pub fn dictation_dictionary(entries: Vec<Entry>) -> Result<Vec<Entry>, String> {
    let entries = normalize(entries);
    save_dictionary(&dictionary_file(), &entries).map_err(message)?;
    Ok(entries)
}

fn run_audio(binary: &Path, input: &str, engine: &str) -> Result<String, String> {
    let mut cmd = Command::new(binary);
    if engine == "whisper-local" {
        cmd.args(["-f", input, "--no-timestamps"]);
    } else {
        cmd.args(["transcribe", "--wav", input]);
    }
    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(message)?;
    let data = crate::native_wait::audio_output(child)?;
    if engine == "whisper-local" {
        return String::from_utf8(data).map_err(message);
    }
    speech_text(&data)
}

fn speech_text(data: &[u8]) -> Result<String, String> {
    let output: Value = serde_json::from_slice(data).map_err(message)?;
    if output["ok"] != true {
        return Err("speech_transcription_failed".into());
    }
    output["text"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "speech_transcription_failed".into())
}

#[tauri::command]
pub async fn dictation_transcribe(text_or_wav_path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (engine, binary) = engine();
        let input = text_or_wav_path.trim();
        let mut raw = input.to_string();
        if input.to_lowercase().ends_with(".wav") && Path::new(input).is_file() {
            let binary = binary.ok_or("speech_unavailable")?;
            let path = fs::canonicalize(input).map_err(message)?;
            raw = run_audio(&binary, path.to_str().ok_or("invalid_wav_path")?, engine)?
                .trim()
                .to_string();
        }
        let (text, count) = Dictionary::compile(read_dictionary(&dictionary_file()))?.apply(&raw);
        Ok(
            json!({"rawText": raw, "text": text, "engine": engine, "substitutionsApplied": count,
            "offlineGuaranteed":true,"cloudUploadBlocked":true}),
        )
    })
    .await
    .map_err(message)?
}

struct Session {
    label: String,
    id: u64,
    child: Child,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default, Clone)]
pub struct MediaState(Arc<Mutex<Option<Session>>>);

impl MediaState {
    pub fn stop(&self, label: &str) {
        if let Ok(mut current) = self.0.lock() {
            current.take_if(|s| s.label == label);
        }
    }

    pub fn stop_all(&self) {
        if let Ok(mut current) = self.0.lock() {
            current.take();
        }
    }
}

fn event(line: &str, dictionary: &Dictionary) -> Option<Value> {
    let value: Value = serde_json::from_str(line).ok()?;
    match value["type"].as_str()? {
        "ready" | "stopped" => Some(json!({"type":value["type"]})),
        "partial" | "final" => {
            let raw = value["text"].as_str()?;
            Some(json!({"type":value["type"], "rawText":raw, "text": dictionary.apply(raw).0}))
        }
        "error" => Some(
            json!({"type":"error","error":value["error"].as_str().unwrap_or("speech_helper_error")}),
        ),
        _ => None,
    }
}

fn emit(view: &Webview, value: Value) -> tauri::Result<()> {
    view.eval(format!(
        "window.dispatchEvent(new CustomEvent('solir:dictation',{{detail:{value}}}))"
    ))
}

fn listen(view: Webview, state: MediaState, id: u64, dictionary: Dictionary, reader: impl BufRead) {
    for line in reader.lines().map_while(Result::ok) {
        let Some(value) = event(&line, &dictionary) else {
            continue;
        };
        let Ok(current) = state.0.lock() else { return };
        if current.as_ref().map(|s| s.id) != Some(id) {
            return;
        }
        drop(current);
        if value["type"] == "stopped" || emit(&view, value).is_err() {
            break;
        }
    }
    let finished = state
        .0
        .lock()
        .ok()
        .and_then(|mut current| current.take_if(|s| s.id == id));
    if finished.is_some() {
        let _ = emit(&view, json!({"type":"stopped"}));
    }
}

#[tauri::command]
pub fn dictation_start(
    webview: Webview,
    state: State<'_, MediaState>,
    locale: Option<String>,
) -> Result<Value, String> {
    let Some(bin) = speech_helper() else {
        return Ok(
            json!({"ok":false, "engine":"dictionary-only", "error":"solir_speech_not_found"}),
        );
    };
    let dictionary = Dictionary::compile(read_dictionary(&dictionary_file()))?;
    let mut current = state.0.lock().map_err(message)?;
    if current.as_ref().is_some_and(|s| s.label != webview.label()) {
        return Ok(json!({"ok":false, "engine":"apple-sf-speech", "error":"microphone_busy"}));
    }
    current.take();
    let mut cmd = Command::new(bin);
    cmd.arg("listen");
    if let Some(loc) = locale.filter(|l| !l.trim().is_empty()) {
        cmd.args(["--locale", loc.trim()]);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(message)?;
    let reader = BufReader::new(child.stdout.take().expect("piped stdout"));
    let id = rand::random();
    *current = Some(Session {
        label: webview.label().to_string(),
        id,
        child,
    });
    let owned = state.inner().clone();
    thread::spawn(move || listen(webview, owned, id, dictionary, reader));
    Ok(json!({"ok":true,"engine":"apple-sf-speech"}))
}

#[tauri::command]
pub fn dictation_stop(webview: Webview, state: State<'_, MediaState>) {
    state.stop(webview.label());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transcription_requires_an_explicit_final_receipt() {
        assert!(speech_text(br#"{"text":"pending"}"#).is_err());
        assert!(speech_text(br#"{"ok":false,"text":"partial","error":"timeout"}"#).is_err());
        assert_eq!(
            speech_text(br#"{"ok":true,"text":"final"}"#).unwrap(),
            "final"
        );
    }

    #[test]
    fn normalized_phrases_respect_word_boundaries_and_literal_replacements() {
        let entries = normalize(
            serde_json::from_value(json!([
                {"spoken":"work", "replacement":"$1"},
                {"spoken":" work tree ", "replacement":"worktree"},
                {"spoken":" Work tree ", "replacement":"incorrect"},
                {"spoken":" ", "replacement":"skip"}
            ]))
            .unwrap(),
        );
        assert_eq!(entries.len(), 2);
        let dictionary = Dictionary::compile(entries).unwrap();
        assert_eq!(
            dictionary.apply("WORK  tree coworker work"),
            ("worktree coworker $1".to_string(), 2)
        );
        assert_eq!(
            event(r#"{"type":"final","text":"work tree"}"#, &dictionary),
            Some(json!({"type":"final","rawText":"work tree","text":"worktree"}))
        );
        assert!(event(r#"{"type":"secret","text":"hidden"}"#, &dictionary).is_none());
    }

    #[test]
    fn screenshots_preserve_partial_results_and_limit_tree_bytes() {
        let raw = json!({"windowTitle":"Solir","axTreeSummary":"x".repeat(4095)+"€"});
        let packet = appshot(Mode::AxTree, "", raw);
        assert_eq!(packet["axTreeSummary"].as_str().unwrap().len(), 4095);
        assert_eq!(packet["screenshotDataUrl"], Value::Null);
        assert_eq!(packet["ok"], true);
        assert_eq!(packet["mode"], "ax_tree");
        assert_eq!(packet["localOnlyGuaranteed"], true);
        let error = appshot(Mode::Both, "Target", json!({"error":"window_unavailable"}));
        assert_eq!(error["ok"], false);
        assert_eq!(error["windowTitle"], "Target");
    }

    #[test]
    #[cfg(unix)]
    fn microphone_belongs_to_the_requesting_view() {
        let state = MediaState::default();
        let child = Command::new("/bin/cat")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        *state.0.lock().unwrap() = Some(Session {
            label: "main".to_string(),
            id: 4,
            child,
        });
        state.stop("detached");
        assert!(state.0.lock().unwrap().is_some());
        state.stop("main");
        assert!(state.0.lock().unwrap().is_none());
        state.stop_all();
    }

    #[test]
    fn private_dictionary_replacement_preserves_an_explicit_empty_list() {
        let dir = std::env::temp_dir().join(format!("solir-dict-{}", rand::random::<u64>()));
        let path = dir.join("dict.json");
        let defaults = read_dictionary(&path);
        assert_eq!(defaults.len(), 4);
        save_dictionary(&path, &defaults).unwrap();
        assert_eq!(read_dictionary(&path), defaults);
        save_dictionary(&path, &[]).unwrap();
        assert!(read_dictionary(&path).is_empty());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
