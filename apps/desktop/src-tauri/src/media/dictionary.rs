use super::message;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
const DICTIONARY_LIMIT: usize = 500;
const SPOKEN_LIMIT: usize = 256;
const REPLACEMENT_LIMIT: usize = 1024;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Entry {
    spoken: String,
    replacement: String,
}

pub(super) fn dictionary_file() -> PathBuf {
    crate::sidecar::resolve_solir_home().join("meta/dictation_dictionary.json")
}

pub(super) fn normalize(entries: Vec<Entry>) -> Vec<Entry> {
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
                && e.spoken.len() <= SPOKEN_LIMIT
                && e.replacement.len() <= REPLACEMENT_LIMIT
                && seen.insert(e.spoken.to_lowercase())
        })
        .take(DICTIONARY_LIMIT)
        .collect()
}

pub(super) fn read_dictionary(path: &Path) -> Vec<Entry> {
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

pub(super) fn save_dictionary(path: &Path, entries: &[Entry]) -> std::io::Result<()> {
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

pub(super) struct Dictionary(Vec<(Regex, String)>);

impl Dictionary {
    pub(super) fn compile(mut entries: Vec<Entry>) -> Result<Self, String> {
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

    pub(super) fn apply(&self, raw: &str) -> (String, usize) {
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
                if next.len() + hit.start() - end + replacement.len() > MAX_OUTPUT_BYTES {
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
