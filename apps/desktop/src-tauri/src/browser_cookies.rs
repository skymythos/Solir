use super::{stringify, Result};
use cookie::{time::OffsetDateTime, Cookie, SameSite};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use tauri::{Url, Webview};

const DOMAIN_LIMIT: usize = 253;
const COOKIE_BYTES: usize = 4096;
const COOKIE_IMPORT_BYTES: usize = 4_194_304;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    value: String,
    domain: Option<String>,
    url: Option<String>,
    path: Option<String>,
    secure: Option<bool>,
    http_only: Option<bool>,
    same_site: Option<String>,
    #[serde(alias = "expires")]
    expiration_date: Option<f64>,
}

fn normalize(item: Value, filters: &[String]) -> Option<Cookie<'static>> {
    let entry: Entry = serde_json::from_value(item).ok()?;
    let host = entry
        .domain
        .or_else(|| Url::parse(&entry.url?).ok()?.host_str().map(str::to_owned))?;
    let domain = host.trim().trim_start_matches('.').to_ascii_lowercase();
    if domain.is_empty()
        || domain.len() > DOMAIN_LIMIT
        || domain.split('.').any(|label| {
            label.is_empty()
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return None;
    }
    if !filters.is_empty()
        && !filters
            .iter()
            .any(|f| f == &domain || domain.ends_with(&format!(".{f}")))
    {
        return None;
    }
    if entry.name.is_empty()
        || entry.name.len() + entry.value.len() > COOKIE_BYTES
        || entry.name.contains([';', '=', ',', ' '])
        || entry.name.chars().any(char::is_control)
        || entry.value.chars().any(char::is_control)
    {
        return None;
    }
    let mut path = entry.path.unwrap_or_default();
    if entry.name.starts_with("__Host-") {
        path = "/".into();
    }
    if !path.starts_with('/') {
        path.insert(0, '/');
    }
    if path.chars().any(char::is_control) {
        return None;
    }
    let same_site = match entry
        .same_site
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "none" | "no_restriction" => Some(SameSite::None),
        "strict" => Some(SameSite::Strict),
        "lax" => Some(SameSite::Lax),
        _ => None,
    };
    let secure = entry.secure.unwrap_or_default()
        || same_site == Some(SameSite::None)
        || entry.name.starts_with("__Host-")
        || entry.name.starts_with("__Secure-");
    let mut cookie = Cookie::new(entry.name, entry.value);
    cookie.set_domain(domain);
    cookie.set_path(path);
    cookie.set_secure(secure);
    cookie.set_http_only(entry.http_only);
    cookie.set_same_site(same_site);
    if let Some(seconds) = entry.expiration_date.filter(|v| *v > 0.) {
        let expires = OffsetDateTime::from_unix_timestamp(seconds as i64).ok()?;
        if expires <= OffsetDateTime::now_utc() {
            return None;
        }
        cookie.set_expires(expires);
    }
    Some(cookie)
}

pub(super) fn import(view: &Webview, raw: String, filter: Option<String>) -> Result<Value> {
    if raw.len() > COOKIE_IMPORT_BYTES {
        return Err("Cookie file too large".into());
    }
    let raw: Value = serde_json::from_str(&raw).map_err(|_| "Invalid cookie JSON")?;
    let values = match raw {
        Value::Array(values) => values,
        Value::Object(mut obj) => match obj.remove("cookies") {
            Some(Value::Array(values)) => values,
            _ => vec![Value::Object(obj)],
        },
        _ => return Err("Expected a JSON cookie list".into()),
    };
    let count = values.len();
    let filters = filter
        .unwrap_or_default()
        .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .map(|s| s.trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let mut domains = HashSet::new();
    let mut imported = 0;
    for cookie in values
        .into_iter()
        .filter_map(|item| normalize(item, &filters))
    {
        domains.insert(cookie.domain().unwrap_or_default().to_owned());
        view.set_cookie(cookie)
            .map_err(|_| "Could not import browser cookies")?;
        imported += 1;
    }
    if imported == 0 {
        return Err("No valid cookies matched the domain filter".into());
    }
    Ok(
        json!({"ok":true, "cookieImport":{"importedCount":imported,"skippedCount":count-imported,"domainsCount":domains.len()}}),
    )
}

pub(super) fn clear(view: &Webview) -> Result<()> {
    for cookie in view.cookies().map_err(stringify)? {
        view.delete_cookie(cookie)
            .map_err(|_| "Could not clear browser cookies")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_filters_match_domain_boundaries_and_reject_expired_entries() {
        let filters = vec!["example.com".into()];
        let mut entry = json!({"name":"__Host-theme","value":"dark","domain":".app.example.com","path":"/admin","httpOnly":true});
        let cookie = normalize(entry.clone(), &filters).unwrap();
        assert_eq!(cookie.path(), Some("/"));
        assert_eq!(cookie.secure(), Some(true));
        assert_eq!(cookie.http_only(), Some(true));
        entry["domain"] = json!("notexample.com");
        assert!(normalize(entry.clone(), &filters).is_none());
        entry["expirationDate"] = json!(100);
        assert!(normalize(entry, &[]).is_none());
    }
}
