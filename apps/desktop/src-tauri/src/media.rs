use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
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
    let bytes = receiver
        .recv_timeout(Duration::from_secs(15))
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

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Entry {
    spoken: String,
    replacement: String,
}

fn dictionary_file() -> PathBuf {
    crate::sidecar::resolve_solir_home().join("meta/dictation_dictionary.json")
}

fn normalize(entries: Vec<Entry>) -> Vec<Entry> {
    let mut seen = HashSet::new();
    entries
        .into_iter()
        .map(|e| Entry {
            spoken: e.spoken.split_whitespace().collect::<Vec<_>>().join(" "),
            replacement: e.replacement.trim().to_string(),
        })
        .filter(|e| {
            !e.spoken.is_empty()
                && !e.replacement.is_empty()
                && e.spoken.len() <= 256
                && e.replacement.len() <= 1024
                && seen.insert(e.spoken.to_lowercase())
        })
        .take(500)
        .collect()
}

fn read_dictionary(path: &Path) -> Vec<Entry> {
    if let Some(entries) = fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
    {
        return normalize(entries);
    }
    [
        ("so leer", "Solir"),
        ("proto buf", "Protobuf"),
        ("work tree", "worktree"),
        ("clef", "Clef"),
    ]
    .into_iter()
    .map(|(spoken, replacement)| Entry {
        spoken: spoken.into(),
        replacement: replacement.into(),
    })
    .collect()
}

fn save_dictionary(path: &Path, entries: &[Entry]) -> std::io::Result<()> {
    let bytes = serde_json::to_vec_pretty(entries)?;
    fs::create_dir_all(path.parent().expect("dictionary directory"))?;
    let tmp = path.with_extension(format!("{}.tmp", rand::random::<u64>()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let result = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    result
        .and_then(|_| fs::rename(&tmp, path))
        .inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })
}

struct Dictionary(Vec<(Regex, String)>);

impl Dictionary {
    fn compile(mut entries: Vec<Entry>) -> Result<Self, String> {
        entries.sort_by_key(|e| std::cmp::Reverse(e.spoken.len()));
        let mut rules = Vec::new();
        for entry in entries {
            let pattern = entry
                .spoken
                .split_whitespace()
                .map(regex::escape)
                .collect::<Vec<_>>()
                .join(r"\s+");
            rules.push((
                Regex::new(&format!("(?i){pattern}")).map_err(message)?,
                entry.replacement,
            ));
        }
        Ok(Self(rules))
    }

    fn apply(&self, raw: &str) -> (String, usize) {
        let mut text = raw.to_string();
        let mut count = 0;
        for (pattern, replacement) in &self.0 {
            let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
            let mut end = 0;
            let mut next = String::new();
            for hit in pattern.find_iter(&text) {
                if text[..hit.start()].chars().next_back().is_some_and(is_word)
                    || text[hit.end()..].chars().next().is_some_and(is_word)
                {
                    continue;
                }
                if next.len() + hit.start() - end + replacement.len() > 1024 * 1024 {
                    break;
                }
                next.push_str(&text[end..hit.start()]);
                next.push_str(replacement);
                count += 1;
                end = hit.end();
            }
            if end > 0 {
                next.push_str(&text[end..]);
                text = next;
            }
        }
        (text, count)
    }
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
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(message)?;
    let stdout = child.stdout.take().expect("piped stdout");
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .take(256 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = tx.send(result);
    });
    let limit = Duration::from_secs(60);
    let started = std::time::Instant::now();
    let result = rx.recv_timeout(limit);
    let usable = matches!(&result, Ok(Ok(bytes)) if bytes.len() <= 256 * 1024);
    while usable && started.elapsed() < limit {
        if child.try_wait().map_err(message)?.is_some() {
            break;
        }
        thread::park_timeout(Duration::from_millis(10));
    }
    if !usable || started.elapsed() >= limit {
        let _ = child.kill();
    }
    let status = child.wait().map_err(message)?;
    let data = result.map_err(message)?.map_err(message)?;
    if !status.success() || !usable {
        return Err("audio_transcription_failed".into());
    }
    if engine == "whisper-local" {
        return String::from_utf8(data).map_err(message);
    }
    let output: Value = serde_json::from_slice(&data).map_err(message)?;
    output["text"]
        .as_str()
        .map(str::to_owned)
        .ok_or("speech_transcription_failed".into())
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
