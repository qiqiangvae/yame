//! Workspace Cookie Jar (module: cookies).
//!
//! One implementation of RFC 6265 parsing, matching and header assembly, kept
//! free of HTTP and UI concerns so both the app and the CLI share it. The jar
//! lives in `<workspace>/.cookies.yaml`, is never committed and is written
//! with 0600 permissions.

use crate::models::{CookieWrite, CookiesConfig};
use crate::state::AppState;
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::MutexGuard,
    time::SystemTime,
};
use url::Url;

pub const JAR_FILE: &str = ".cookies.yaml";
const MAX_COOKIE_BYTES: usize = 4096;

/* ------------------------------------------------------------------ */
/* model                                                               */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieOrigin {
    pub request_id: Option<String>,
    pub request_name: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieRecord {
    pub name: String,
    pub value: String,
    /// Lowercase, no leading dot.
    pub domain: String,
    /// True when no `Domain` attribute was sent (host-only cookie).
    pub host_only: bool,
    pub path: String,
    pub expires_at: Option<String>,
    pub http_only: bool,
    pub secure: bool,
    /// `strict` | `lax` | `none`; `None` when the server did not say.
    pub same_site: Option<String>,
    /// UI masking preference; derived from `httpOnly` when captured.
    pub secret: bool,
    /// `response` | `manual` | `import`
    pub source: String,
    pub created_at: String,
    pub last_used_at: String,
    pub origin: Option<CookieOrigin>,
}

impl CookieRecord {
    pub fn key(&self) -> CookieKey {
        CookieKey {
            name: self.name.clone(),
            domain: self.domain.clone(),
            path: self.path.clone(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieKey {
    pub name: String,
    pub domain: String,
    pub path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieJarFile {
    pub version: u32,
    pub updated_at: Option<String>,
    pub cookies: Vec<CookieRecord>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(dead_code)] // `Ephemeral` is used by tests and the e2e harness only.
pub enum CookieScope {
    Workspace(String),
    /// In-memory only: tests and the file-driven e2e suite never touch disk.
    Ephemeral,
    Off,
}

/* ------------------------------------------------------------------ */
/* reasons                                                             */
/* ------------------------------------------------------------------ */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RejectReason {
    Invalid,
    DomainMismatch,
    PublicSuffix,
    TooLarge,
}

impl RejectReason {
    pub fn as_str(self) -> &'static str {
        match self {
            RejectReason::Invalid => "invalid",
            RejectReason::DomainMismatch => "domain-mismatch",
            RejectReason::PublicSuffix => "public-suffix",
            RejectReason::TooLarge => "too-large",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExcludeReason {
    Domain,
    Path,
    Secure,
    Expired,
    InvalidChar,
}

impl ExcludeReason {
    pub fn as_str(self) -> &'static str {
        match self {
            ExcludeReason::Domain => "domain",
            ExcludeReason::Path => "path",
            ExcludeReason::Secure => "secure",
            ExcludeReason::Expired => "expired",
            ExcludeReason::InvalidChar => "invalid-char",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WriteAction {
    Stored,
    Updated,
    Removed,
}

impl WriteAction {
    pub fn as_str(self) -> &'static str {
        match self {
            WriteAction::Stored => "stored",
            WriteAction::Updated => "updated",
            WriteAction::Removed => "removed",
        }
    }
}

/* ------------------------------------------------------------------ */
/* time helpers                                                        */
/* ------------------------------------------------------------------ */

pub fn now_string(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn parse_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .map(|time| time.with_timezone(&Utc))
        .ok()
}

fn is_expired(record: &CookieRecord, now: DateTime<Utc>) -> bool {
    record
        .expires_at
        .as_deref()
        .and_then(parse_time)
        .map(|expires| expires <= now)
        .unwrap_or(false)
}

fn parse_http_date(value: &str) -> Option<DateTime<Utc>> {
    let value = value.trim();
    if let Ok(date) = DateTime::parse_from_rfc2822(value) {
        return Some(date.with_timezone(&Utc));
    }
    // RFC 850: Sunday, 06-Nov-94 08:49:37 GMT
    for format in ["%A, %d-%b-%y %H:%M:%S GMT", "%a %b %e %H:%M:%S %Y"] {
        if let Ok(date) = chrono::NaiveDateTime::parse_from_str(value, format) {
            return Some(date.and_utc());
        }
    }
    None
}

/* ------------------------------------------------------------------ */
/* parsing                                                             */
/* ------------------------------------------------------------------ */

#[derive(Clone, Debug)]
pub struct SetContext {
    pub host: String,
    pub default_path: String,
    pub now: DateTime<Utc>,
    pub origin: Option<CookieOrigin>,
}

impl SetContext {
    pub fn new(url: &Url, now: DateTime<Utc>, origin: Option<CookieOrigin>) -> Self {
        Self {
            host: url.host_str().unwrap_or_default().to_ascii_lowercase(),
            default_path: default_path(url.path()),
            now,
            origin,
        }
    }
}

/// RFC 6265 §5.1.4 default-path.
fn default_path(path: &str) -> String {
    if !path.starts_with('/') {
        return "/".into();
    }
    match path.rfind('/') {
        Some(0) | None => "/".into(),
        Some(index) => path[..index].to_string(),
    }
}

fn normalize_domain(raw: &str) -> String {
    raw.trim().trim_start_matches('.').to_ascii_lowercase()
}

fn domain_matches(host: &str, domain: &str, host_only: bool) -> bool {
    let host = host.to_ascii_lowercase();
    if host_only {
        return host == domain;
    }
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn path_matches(request_path: &str, cookie_path: &str) -> bool {
    if request_path == cookie_path {
        return true;
    }
    if !request_path.starts_with(cookie_path) {
        return false;
    }
    cookie_path.ends_with('/')
        || request_path.as_bytes().get(cookie_path.len()) == Some(&b'/')
}

pub fn parse_set_cookie(raw: &str, ctx: &SetContext) -> Result<CookieRecord, RejectReason> {
    let mut parts = raw.split(';');
    let pair = parts.next().unwrap_or_default();
    let (name, value) = match pair.split_once('=') {
        Some((name, value)) => (name.trim(), value.trim()),
        None => return Err(RejectReason::Invalid),
    };
    if name.is_empty() {
        return Err(RejectReason::Invalid);
    }
    if format!("{name}={value}").len() > MAX_COOKIE_BYTES {
        return Err(RejectReason::TooLarge);
    }

    let mut domain_attr: Option<String> = None;
    let mut path_attr: Option<String> = None;
    let mut expires_at: Option<DateTime<Utc>> = None;
    let mut max_age: Option<i64> = None;
    let mut http_only = false;
    let mut secure = false;
    let mut same_site: Option<String> = None;

    for part in parts {
        let (key, attr_value) = match part.split_once('=') {
            Some((key, value)) => (key.trim().to_ascii_lowercase(), value.trim()),
            None => (part.trim().to_ascii_lowercase(), ""),
        };
        match key.as_str() {
            "domain" if !attr_value.is_empty() => domain_attr = Some(attr_value.to_string()),
            "path" => path_attr = Some(attr_value.to_string()),
            "expires" => {
                if let Some(date) = parse_http_date(attr_value) {
                    expires_at = Some(date);
                }
            }
            "max-age" => {
                if let Ok(seconds) = attr_value.parse::<i64>() {
                    max_age = Some(seconds);
                }
            }
            "httponly" => http_only = true,
            "secure" => secure = true,
            "samesite" => {
                let value = attr_value.to_ascii_lowercase();
                if matches!(value.as_str(), "strict" | "lax" | "none") {
                    same_site = Some(value);
                }
            }
            _ => {}
        }
    }

    let host = ctx.host.to_ascii_lowercase();
    let (domain, host_only) = match domain_attr {
        Some(raw_domain) => {
            let domain = normalize_domain(&raw_domain);
            if domain.is_empty() {
                return Err(RejectReason::Invalid);
            }
            if !domain_matches(&host, &domain, false) {
                return Err(RejectReason::DomainMismatch);
            }
            // TLD-level guard instead of a full public-suffix list.
            if !domain.contains('.') && domain != host {
                return Err(RejectReason::PublicSuffix);
            }
            (domain, false)
        }
        None => (host, true),
    };

    let path = match path_attr {
        Some(path) if path.starts_with('/') => path,
        _ => ctx.default_path.clone(),
    };

    let (expires_at, expired_now) = match max_age {
        // Max-Age wins over Expires (RFC 6265 §5.3).
        Some(seconds) => (
            Some(ctx.now + Duration::seconds(seconds)),
            seconds <= 0,
        ),
        None => (expires_at, false),
    };
    let expires_at = expires_at.map(|date| {
        if expired_now {
            now_string(ctx.now - Duration::seconds(1))
        } else {
            now_string(date)
        }
    });

    Ok(CookieRecord {
        name: name.to_string(),
        value: value.to_string(),
        domain,
        host_only,
        path,
        expires_at,
        http_only,
        secure,
        same_site,
        secret: http_only,
        source: "response".into(),
        created_at: now_string(ctx.now),
        last_used_at: now_string(ctx.now),
        origin: ctx.origin.clone(),
    })
}

/* ------------------------------------------------------------------ */
/* matching + header assembly                                          */
/* ------------------------------------------------------------------ */

fn is_loopback(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1"
}

pub fn matches(record: &CookieRecord, url: &Url, now: DateTime<Utc>) -> Result<(), ExcludeReason> {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    if !domain_matches(&host, &record.domain, record.host_only) {
        return Err(ExcludeReason::Domain);
    }
    if !path_matches(url.path(), &record.path) {
        return Err(ExcludeReason::Path);
    }
    if record.secure && !(url.scheme() == "https" || (url.scheme() == "http" && is_loopback(&host)))
    {
        return Err(ExcludeReason::Secure);
    }
    if is_expired(record, now) {
        return Err(ExcludeReason::Expired);
    }
    Ok(())
}

fn has_invalid_header_char(value: &str) -> bool {
    value
        .chars()
        .any(|ch| ch == ';' || ch == ',' || ch == ' ' || ch.is_control())
}

#[derive(Clone, Debug)]
pub struct BuildOptions {
    pub max_bytes: usize,
    pub now: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct ExcludedCookie {
    pub record: CookieRecord,
    pub reason: ExcludeReason,
}

#[derive(Clone, Debug, Default)]
pub struct BuiltHeader {
    pub header: Option<String>,
    pub matched: Vec<CookieRecord>,
    pub excluded: Vec<ExcludedCookie>,
    pub truncated: bool,
}

pub fn build_header(records: &[CookieRecord], url: &Url, opts: &BuildOptions) -> BuiltHeader {
    let mut matched = Vec::new();
    let mut excluded = Vec::new();
    for record in records {
        match matches(record, url, opts.now) {
            Ok(()) => matched.push(record.clone()),
            Err(reason) => excluded.push(ExcludedCookie {
                record: record.clone(),
                reason,
            }),
        }
    }
    // Longer paths first; among equals, the older cookie first (RFC 6265 §5.4).
    matched.sort_by(|a, b| {
        b.path
            .len()
            .cmp(&a.path.len())
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.name.cmp(&b.name))
    });

    let mut pieces: Vec<String> = Vec::new();
    let mut used = 0usize;
    let mut truncated = false;
    let mut sent = Vec::new();
    for record in matched {
        if has_invalid_header_char(&record.name) || has_invalid_header_char(&record.value) {
            excluded.push(ExcludedCookie {
                record,
                reason: ExcludeReason::InvalidChar,
            });
            continue;
        }
        let piece = format!("{}={}", record.name, record.value);
        let extra = piece.len() + if pieces.is_empty() { 0 } else { 2 };
        if used + extra > opts.max_bytes {
            truncated = true;
            continue;
        }
        used += extra;
        pieces.push(piece);
        sent.push(record);
    }

    BuiltHeader {
        header: if pieces.is_empty() {
            None
        } else {
            Some(pieces.join("; "))
        },
        matched: sent,
        excluded,
        truncated,
    }
}

/* ------------------------------------------------------------------ */
/* upsert                                                              */
/* ------------------------------------------------------------------ */

pub fn upsert(
    jar: &mut Vec<CookieRecord>,
    record: CookieRecord,
    now: DateTime<Utc>,
) -> WriteAction {
    let index = jar.iter().position(|item| {
        item.name == record.name && item.domain == record.domain && item.path == record.path
    });
    if is_expired(&record, now) {
        if let Some(index) = index {
            jar.remove(index);
        }
        return WriteAction::Removed;
    }
    match index {
        Some(index) => {
            let created_at = jar[index].created_at.clone();
            jar[index] = record;
            jar[index].created_at = created_at;
            WriteAction::Updated
        }
        None => {
            jar.push(record);
            WriteAction::Stored
        }
    }
}

/// One request chain's working set: the jar it matches against plus the exact
/// writes to merge on disk when the chain ends.
#[derive(Default)]
pub struct JarSession {
    pub records: Vec<CookieRecord>,
    pub writes: Vec<CookieRecord>,
    /// Per-Set-Cookie outcome for the response report.
    pub reports: Vec<CookieWrite>,
    pub removed: Vec<CookieKey>,
    pub touched: bool,
}

impl JarSession {
    pub fn new(records: Vec<CookieRecord>) -> Self {
        Self {
            records,
            ..Default::default()
        }
    }

    pub fn capture(&mut self, raw: &str, ctx: &SetContext) -> CookieWrite {
        match parse_set_cookie(raw, ctx) {
            Ok(record) => {
                let key = record.key();
                let action = upsert(&mut self.records, record.clone(), ctx.now);
                self.touched = true;
                if action == WriteAction::Removed {
                    self.removed.push(key);
                } else {
                    self.writes.push(record.clone());
                }
                let report = CookieWrite {
                    name: record.name,
                    domain: record.domain,
                    path: record.path,
                    action: action.as_str().into(),
                    reason: None,
                };
                self.reports.push(report.clone());
                report
            }
            Err(reason) => {
                self.touched = true;
                let name = raw.split('=').next().unwrap_or_default().trim().to_string();
                let report = CookieWrite {
                    name,
                    domain: ctx.host.clone(),
                    path: ctx.default_path.clone(),
                    action: "rejected".into(),
                    reason: Some(reason.as_str().into()),
                };
                self.reports.push(report.clone());
                report
            }
        }
    }
}

/* ------------------------------------------------------------------ */
/* persistence                                                         */
/* ------------------------------------------------------------------ */

pub fn jar_path(ws_dir: &Path) -> PathBuf {
    ws_dir.join(JAR_FILE)
}

pub fn read_jar_file(path: &Path) -> Result<CookieJarFile, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(CookieJarFile::default())
        }
        Err(error) => return Err(format!("Failed to read {}: {error}", path.display())),
    };
    if text.trim().is_empty() {
        return Ok(CookieJarFile::default());
    }
    serde_yaml::from_str(&text)
        .map_err(|error| format!("Invalid YAML in {}: {error}", path.display()))
}

/// A corrupt file is moved aside so the next write starts clean; the bad file
/// stays available for inspection instead of being silently dropped.
fn quarantine(path: &Path) -> Option<PathBuf> {
    let stamp = Utc::now().format("%Y%m%d%H%M%S");
    let target = path.with_file_name(format!("{JAR_FILE}.corrupt-{stamp}"));
    fs::rename(path, &target).ok().map(|_| target)
}

fn load_disk_jar(dir: &Path, warning: &mut Option<String>) -> CookieJarFile {
    let path = jar_path(dir);
    match read_jar_file(&path) {
        Ok(mut jar) => {
            if jar.version == 0 {
                jar.version = 1;
            }
            jar
        }
        Err(error) => {
            let moved = quarantine(&path);
            *warning = Some(match moved {
                Some(target) => format!(
                    "{error}; moved to {}",
                    target
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default()
                ),
                None => error,
            });
            CookieJarFile {
                version: 1,
                ..Default::default()
            }
        }
    }
}

pub fn canonical_sort(cookies: &mut [CookieRecord]) {
    cookies.sort_by(|a, b| {
        a.domain
            .cmp(&b.domain)
            .then_with(|| a.path.cmp(&b.path))
            .then_with(|| a.name.cmp(&b.name))
    });
}

fn write_jar(dir: &Path, cookies: &[CookieRecord], now: DateTime<Utc>) -> Result<(), String> {
    let mut records = cookies.to_vec();
    canonical_sort(&mut records);
    let jar = CookieJarFile {
        version: 1,
        updated_at: Some(now_string(now)),
        cookies: records,
    };
    let text = serde_yaml::to_string(&jar)
        .map_err(|error| format!("Failed to serialize cookie jar: {error}"))?;
    let path = jar_path(dir);
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid cookie jar path".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = parent.join(format!(
        ".{JAR_FILE}.{}.{}.tmp",
        std::process::id(),
        sequence
    ));
    let write_result = (|| -> std::io::Result<()> {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp)?
        };
        #[cfg(not(unix))]
        let mut file = fs::File::create(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to save {}: {error}", path.display()));
    }
    crate::storage::remember_written(&path, &text);
    Ok(())
}

fn file_mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).and_then(|meta| meta.modified()).ok()
}

fn lock_cache(
    state: &AppState,
) -> MutexGuard<'_, std::collections::HashMap<String, crate::state::CachedJar>> {
    match state.cookies.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn cache_key(scope: &CookieScope) -> Option<String> {
    match scope {
        CookieScope::Workspace(id) => Some(id.clone()),
        CookieScope::Ephemeral => Some("\u{0}ephemeral".into()),
        CookieScope::Off => None,
    }
}

/// Records this request may match against. Expired entries are filtered out of
/// the returned copy; they disappear from disk on the next write.
pub fn load_records(
    state: &AppState,
    scope: &CookieScope,
    now: DateTime<Utc>,
) -> (Vec<CookieRecord>, Option<String>) {
    let Some(key) = cache_key(scope) else {
        return (Vec::new(), None);
    };
    let dir = match scope {
        CookieScope::Workspace(id) => match crate::storage::workspace_dir(state, id) {
            Ok(dir) => Some(dir),
            Err(error) => return (Vec::new(), Some(error)),
        },
        _ => None,
    };
    let disk_mtime = dir.as_deref().map(|dir| file_mtime(&jar_path(dir)));
    let mut cache = lock_cache(state);
    let fresh = cache
        .get(&key)
        .map(|cached| cached.mtime == disk_mtime.flatten())
        .unwrap_or(false);
    if !fresh {
        let mut warning = None;
        let jar = match &dir {
            Some(dir) => load_disk_jar(dir, &mut warning),
            None => CookieJarFile {
                version: 1,
                ..Default::default()
            },
        };
        cache.insert(
            key.clone(),
            crate::state::CachedJar {
                jar,
                mtime: disk_mtime.flatten(),
            },
        );
        let entry = cache.get(&key);
        let mut records: Vec<CookieRecord> = entry
            .map(|cached| cached.jar.cookies.clone())
            .unwrap_or_default();
        records.retain(|record| !is_expired(record, now));
        return (records, warning);
    }
    let mut records: Vec<CookieRecord> = cache
        .get(&key)
        .map(|cached| cached.jar.cookies.clone())
        .unwrap_or_default();
    records.retain(|record| !is_expired(record, now));
    (records, None)
}

fn cookies_config(state: &AppState) -> CookiesConfig {
    state.config().cookies
}

/// Merge-on-write: re-read what is on disk, apply this chain's writes, then
/// replace the file atomically and refresh the cache.
pub fn persist(
    state: &AppState,
    scope: &CookieScope,
    writes: &[CookieRecord],
    removed: &[CookieKey],
    now: DateTime<Utc>,
) -> Result<(), String> {
    let Some(key) = cache_key(scope) else {
        return Ok(());
    };
    if writes.is_empty() && removed.is_empty() {
        return Ok(());
    }
    // Read-modify-write of a shared file: another process must not slip
    // between the read below and the write further down.
    let _guard = crate::storage::write_guard(&state.root)?;
    let dir = match scope {
        CookieScope::Workspace(id) => Some(crate::storage::workspace_dir(state, id)?),
        _ => None,
    };
    let config = cookies_config(state);
    let mut warning = None;
    let mut merged = match &dir {
        Some(dir) => load_disk_jar(dir, &mut warning),
        None => CookieJarFile {
            version: 1,
            ..Default::default()
        },
    }
    .cookies;
    for key in removed {
        merged.retain(|record| {
            !(record.name == key.name && record.domain == key.domain && record.path == key.path)
        });
    }
    for record in writes {
        upsert(&mut merged, record.clone(), now);
    }
    merged.retain(|record| !is_expired(record, now));
    let limit = config.limit_per_workspace as usize;
    // shortcut: eviction is silent, only the count is bounded; surface it in
    // the jar report if users ask why a cookie vanished.
    if limit > 0 && merged.len() > limit {
        merged.sort_by(|a, b| b.last_used_at.cmp(&a.last_used_at));
        merged.truncate(limit);
    }

    if let Some(dir) = &dir {
        write_jar(dir, &merged, now)?;
    }
    canonical_sort(&mut merged);
    let mut cache = lock_cache(state);
    cache.insert(
        key,
        crate::state::CachedJar {
            jar: CookieJarFile {
                version: 1,
                updated_at: Some(now_string(now)),
                cookies: merged,
            },
            mtime: dir.as_deref().and_then(|dir| file_mtime(&jar_path(dir))),
        },
    );
    Ok(())
}

/* ------------------------------------------------------------------ */
/* management                                                          */
/* ------------------------------------------------------------------ */

/// Full jar as stored (expired rows included) for the management UI.
pub fn list_records(state: &AppState, workspace_id: &str) -> Result<Vec<CookieRecord>, String> {
    let dir = crate::storage::workspace_dir(state, workspace_id)?;
    let mut warning = None;
    let mut records = load_disk_jar(&dir, &mut warning).cookies;
    if let Some(warning) = warning {
        eprintln!("[yame] cookie jar: {warning}");
    }
    canonical_sort(&mut records);
    Ok(records)
}

fn mutate<F, T>(state: &AppState, workspace_id: &str, apply: F) -> Result<T, String>
where
    F: FnOnce(&mut Vec<CookieRecord>) -> T,
{
    crate::storage::with_write_lock(state, || {
        let dir = crate::storage::workspace_dir(state, workspace_id)?;
        let now = Utc::now();
        let mut warning = None;
        let mut records = load_disk_jar(&dir, &mut warning).cookies;
        let outcome = apply(&mut records);
        canonical_sort(&mut records);
        write_jar(&dir, &records, now)?;
        let mut cache = lock_cache(state);
        cache.insert(
            workspace_id.to_string(),
            crate::state::CachedJar {
                jar: CookieJarFile {
                    version: 1,
                    updated_at: Some(now_string(now)),
                    cookies: records,
                },
                mtime: file_mtime(&jar_path(&dir)),
            },
        );
        Ok(outcome)
    })
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieInput {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub host_only: bool,
    pub path: String,
    pub expires_at: Option<String>,
    pub http_only: bool,
    pub secure: bool,
    pub same_site: Option<String>,
    pub secret: bool,
    pub source: String,
    pub created_at: Option<String>,
    pub origin: Option<CookieOrigin>,
    pub old_key: Option<CookieKey>,
}

impl Default for CookieInput {
    fn default() -> Self {
        Self {
            name: String::new(),
            value: String::new(),
            domain: String::new(),
            host_only: true,
            path: "/".into(),
            expires_at: None,
            http_only: false,
            secure: false,
            same_site: None,
            secret: false,
            source: "manual".into(),
            created_at: None,
            origin: None,
            old_key: None,
        }
    }
}

pub fn save_input(state: &AppState, workspace_id: &str, input: CookieInput) -> Result<CookieRecord, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Cookie name cannot be empty".into());
    }
    let domain = normalize_domain(&input.domain);
    if domain.is_empty() || !domain.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_')) {
        return Err("Invalid cookie domain".into());
    }
    let path = if input.path.trim().is_empty() {
        "/".to_string()
    } else {
        input.path.trim().to_string()
    };
    if !path.starts_with('/') {
        return Err("Cookie path must start with /".into());
    }
    let now = now_string(Utc::now());
    let record = CookieRecord {
        name,
        value: input.value,
        domain,
        host_only: input.host_only,
        path,
        expires_at: input.expires_at,
        http_only: input.http_only,
        secure: input.secure,
        same_site: input.same_site.map(|value| value.to_ascii_lowercase()),
        secret: input.secret,
        source: if input.source.is_empty() {
            "manual".into()
        } else {
            input.source
        },
        created_at: input.created_at.unwrap_or_else(|| now.clone()),
        last_used_at: now,
        origin: input.origin,
    };
    let record_for_cache = record.clone();
    mutate(state, workspace_id, move |records| {
        if let Some(old) = input.old_key {
            records.retain(|item| {
                !(item.name == old.name && item.domain == old.domain && item.path == old.path)
            });
        }
        upsert(records, record, Utc::now());
    })?;
    Ok(record_for_cache)
}

pub fn delete_records(state: &AppState, workspace_id: &str, keys: &[CookieKey]) -> Result<(), String> {
    mutate(state, workspace_id, |records| {
        records.retain(|item| {
            !keys.iter().any(|key| {
                item.name == key.name && item.domain == key.domain && item.path == key.path
            })
        });
    })
}

pub fn clear_records(state: &AppState, workspace_id: &str, domain: Option<&str>) -> Result<u32, String> {
    mutate(state, workspace_id, |records| {
        let before = records.len();
        match domain {
            Some(domain) => records.retain(|item| item.domain != normalize_domain(domain)),
            None => records.clear(),
        }
        (before - records.len()) as u32
    })
}

pub fn forget_workspace(state: &AppState, workspace_id: &str) {
    let mut cache = lock_cache(state);
    cache.remove(workspace_id);
}

/// `clearOnQuit`: session cookies are dropped when the app starts.
pub fn apply_session_policy(state: &AppState) {
    let config = cookies_config(state);
    if config.session_policy != "clearOnQuit" {
        return;
    }
    let records = match crate::storage::list_workspace_dirs(state) {
        Ok(records) => records,
        Err(_) => return,
    };
    let now = Utc::now();
    for (id, dir) in records {
        let mut warning = None;
        let jar = load_disk_jar(&dir, &mut warning);
        let before = jar.cookies.len();
        let kept: Vec<CookieRecord> = jar
            .cookies
            .into_iter()
            .filter(|record| record.expires_at.is_some() && !is_expired(record, now))
            .collect();
        if kept.len() != before && write_jar(&dir, &kept, now).is_ok() {
            let mut cache = lock_cache(state);
            cache.remove(&id);
        }
    }
}

/* ------------------------------------------------------------------ */
/* preview                                                             */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CookiePreviewItem {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub expires_at: Option<String>,
    pub http_only: bool,
    pub secure: bool,
    pub same_site: Option<String>,
    pub secret: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CookiePreviewExcluded {
    pub name: String,
    pub domain: String,
    pub path: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CookiePreview {
    pub header: Option<String>,
    pub items: Vec<CookiePreviewItem>,
    pub excluded: Vec<CookiePreviewExcluded>,
    pub truncated: bool,
}

pub fn preview(
    state: &AppState,
    workspace_id: &str,
    raw_url: &str,
    manual_cookie_header: bool,
) -> Result<CookiePreview, String> {
    let url = Url::parse(raw_url.trim()).map_err(|error| format!("Invalid URL: {error}"))?;
    if manual_cookie_header {
        return Ok(CookiePreview::default());
    }
    let now = Utc::now();
    let (records, _) = load_records(state, &CookieScope::Workspace(workspace_id.to_string()), now);
    let built = build_header(
        &records,
        &url,
        &BuildOptions {
            max_bytes: cookies_config(state).max_header_bytes as usize,
            now,
        },
    );
    Ok(CookiePreview {
        header: built.header,
        items: built
            .matched
            .into_iter()
            .map(|record| CookiePreviewItem {
                name: record.name,
                value: record.value,
                domain: record.domain,
                path: record.path,
                expires_at: record.expires_at,
                http_only: record.http_only,
                secure: record.secure,
                same_site: record.same_site,
                secret: record.secret,
            })
            .collect(),
        excluded: built
            .excluded
            .into_iter()
            .map(|excluded| CookiePreviewExcluded {
                name: excluded.record.name,
                domain: excluded.record.domain,
                path: excluded.record.path,
                reason: excluded.reason.as_str().into(),
            })
            .collect(),
        truncated: built.truncated,
    })
}

/* ------------------------------------------------------------------ */
/* report                                                              */
/* ------------------------------------------------------------------ */

pub fn scope_label(scope: &CookieScope) -> String {
    match scope {
        CookieScope::Workspace(id) => id.clone(),
        CookieScope::Ephemeral => "ephemeral".into(),
        CookieScope::Off => "off".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(url: &str) -> SetContext {
        let url = Url::parse(url).unwrap();
        SetContext::new(&url, Utc::now(), None)
    }

    fn record(name: &str, domain: &str, path: &str, expires_at: Option<&str>) -> CookieRecord {
        CookieRecord {
            name: name.into(),
            value: "v".into(),
            domain: domain.into(),
            host_only: true,
            path: path.into(),
            expires_at: expires_at.map(str::to_string),
            http_only: false,
            secure: false,
            same_site: None,
            secret: false,
            source: "response".into(),
            created_at: now_string(Utc::now()),
            last_used_at: now_string(Utc::now()),
            origin: None,
        }
    }

    #[test]
    fn parses_attributes_and_defaults() {
        let parsed = parse_set_cookie(
            "sessionid=abc; Path=/v1; Domain=.Example.COM; Secure; HttpOnly; SameSite=Lax",
            &ctx("https://api.example.com/v1/items"),
        )
        .unwrap();
        assert_eq!(parsed.name, "sessionid");
        assert_eq!(parsed.value, "abc");
        assert_eq!(parsed.domain, "example.com");
        assert!(!parsed.host_only);
        assert_eq!(parsed.path, "/v1");
        assert!(parsed.secure);
        assert!(parsed.http_only);
        assert!(parsed.secret);
        assert_eq!(parsed.same_site.as_deref(), Some("lax"));
        assert_eq!(parsed.source, "response");
    }

    #[test]
    fn host_only_domain_and_default_path() {
        let parsed = parse_set_cookie("a=b", &ctx("https://sub.example.com/a/b/c?x=1")).unwrap();
        assert!(parsed.host_only);
        assert_eq!(parsed.domain, "sub.example.com");
        assert_eq!(parsed.path, "/a/b");

        let root = parse_set_cookie("a=b", &ctx("https://example.com/a")).unwrap();
        assert_eq!(root.path, "/");

        let relative = parse_set_cookie("a=b; Path=rel", &ctx("https://example.com/a/b")).unwrap();
        assert_eq!(relative.path, "/a");
    }

    #[test]
    fn rejects_bad_domains_and_empty_names() {
        assert_eq!(
            parse_set_cookie("a=b; Domain=other.com", &ctx("https://example.com/"))
                .unwrap_err(),
            RejectReason::DomainMismatch
        );
        assert_eq!(
            parse_set_cookie("a=b; Domain=com", &ctx("https://example.com/")).unwrap_err(),
            RejectReason::PublicSuffix
        );
        assert_eq!(
            parse_set_cookie("=v", &ctx("https://example.com/")).unwrap_err(),
            RejectReason::Invalid
        );
        let huge = "x".repeat(MAX_COOKIE_BYTES);
        assert_eq!(
            parse_set_cookie(&format!("a={huge}"), &ctx("https://example.com/")).unwrap_err(),
            RejectReason::TooLarge
        );
    }

    #[test]
    fn max_age_wins_over_expires_and_zero_deletes() {
        let now = Utc::now();
        let mut context = ctx("https://example.com/");
        context.now = now;
        let parsed =
            parse_set_cookie("a=b; Max-Age=60; Expires=Wed, 21 Oct 2015 07:28:00 GMT", &context)
                .unwrap();
        let expires = parse_time(parsed.expires_at.as_deref().unwrap()).unwrap();
        assert!(expires > now);

        let gone = parse_set_cookie("a=b; Max-Age=0", &context).unwrap();
        assert!(is_expired(&gone, now));

        let unparseable = parse_set_cookie("a=b; Expires=not a date", &context).unwrap();
        assert!(unparseable.expires_at.is_none());
    }

    #[test]
    fn matching_follows_rfc_rules() {
        let now = Utc::now();
        let host = record("a", "example.com", "/api", None);
        let url = |raw: &str| Url::parse(raw).unwrap();
        assert!(matches(&host, &url("https://example.com/api/x"), now).is_ok());
        assert!(matches(&host, &url("https://example.com/api"), now).is_ok());
        assert_eq!(
            matches(&host, &url("https://example.com/apix"), now).unwrap_err(),
            ExcludeReason::Path
        );
        assert_eq!(
            matches(&host, &url("https://other.com/api"), now).unwrap_err(),
            ExcludeReason::Domain
        );

        let mut shared = host.clone();
        shared.host_only = false;
        assert!(matches(&shared, &url("https://sub.example.com/api"), now).is_ok());
        assert_eq!(
            matches(&shared, &url("https://notexample.com/api"), now).unwrap_err(),
            ExcludeReason::Domain
        );

        let mut secure = record("s", "example.com", "/", None);
        secure.secure = true;
        assert!(matches(&secure, &url("https://example.com/"), now).is_ok());
        assert_eq!(
            matches(&secure, &url("http://example.com/"), now).unwrap_err(),
            ExcludeReason::Secure
        );
        // Loopback origins are secure contexts.
        let local = record("l", "localhost", "/", None);
        let mut local_secure = local.clone();
        local_secure.secure = true;
        assert!(matches(&local_secure, &url("http://localhost:8080/"), now).is_ok());
        let mut ip = record("ip", "127.0.0.1", "/", None);
        ip.secure = true;
        assert!(matches(&ip, &url("http://127.0.0.1:3000/"), now).is_ok());

        let expired = record("e", "example.com", "/", Some(&now_string(now - Duration::seconds(5))));
        assert_eq!(
            matches(&expired, &url("https://example.com/"), now).unwrap_err(),
            ExcludeReason::Expired
        );
    }

    #[test]
    fn header_orders_longest_path_first_and_joins_with_semicolons() {
        let now = Utc::now();
        let mut early = record("early", "example.com", "/", None);
        early.created_at = "2026-01-01T00:00:00Z".into();
        let mut late = record("late", "example.com", "/v1", None);
        late.created_at = "2026-01-02T00:00:00Z".into();
        let mut tie = record("tie", "example.com", "/v1", None);
        tie.created_at = "2026-01-01T00:00:00Z".into();
        let built = build_header(
            &[early, late, tie],
            &Url::parse("https://example.com/v1/x").unwrap(),
            &BuildOptions {
                max_bytes: 8192,
                now,
            },
        );
        assert_eq!(built.header.as_deref(), Some("tie=v; late=v; early=v"));
    }

    #[test]
    fn header_skips_invalid_chars_and_truncates() {
        let now = Utc::now();
        let mut bad = record("bad", "example.com", "/", None);
        bad.value = "a;b".into();
        let one = record("one", "example.com", "/", None);
        let two = record("two", "example.com", "/", None);
        let built = build_header(
            &[bad, one.clone(), two],
            &Url::parse("https://example.com/").unwrap(),
            &BuildOptions {
                max_bytes: "one=v".len(),
                now,
            },
        );
        assert_eq!(built.header.as_deref(), Some("one=v"));
        assert!(built.truncated);
        assert!(built
            .excluded
            .iter()
            .any(|excluded| excluded.reason == ExcludeReason::InvalidChar));

        let empty = build_header(
            &[],
            &Url::parse("https://example.com/").unwrap(),
            &BuildOptions {
                max_bytes: 8192,
                now,
            },
        );
        assert!(empty.header.is_none());
    }

    #[test]
    fn upsert_keeps_created_at_and_removes_on_zero_age() {
        let now = Utc::now();
        let mut jar = vec![record("a", "example.com", "/", None)];
        let created = jar[0].created_at.clone();
        let mut updated = record("a", "example.com", "/", None);
        updated.value = "next".into();
        updated.created_at = "2020-01-01T00:00:00Z".into();
        assert_eq!(upsert(&mut jar, updated, now), WriteAction::Updated);
        assert_eq!(jar.len(), 1);
        assert_eq!(jar[0].value, "next");
        assert_eq!(jar[0].created_at, created);

        let expired = record(
            "a",
            "example.com",
            "/",
            Some(&now_string(now - Duration::seconds(1))),
        );
        assert_eq!(upsert(&mut jar, expired, now), WriteAction::Removed);
        assert!(jar.is_empty());
        // Removing a key that is not there stays harmless.
        let again = record(
            "ghost",
            "example.com",
            "/",
            Some(&now_string(now - Duration::seconds(1))),
        );
        assert_eq!(upsert(&mut jar, again, now), WriteAction::Removed);
    }

    #[test]
    fn session_capture_records_actions() {
        let mut session = JarSession::new(Vec::new());
        let context = ctx("https://example.com/login");
        let stored = session.capture("sid=1", &context);
        assert_eq!(stored.action, "stored");
        let updated = session.capture("sid=2", &context);
        assert_eq!(updated.action, "updated");
        let removed = session.capture("sid=x; Max-Age=0", &context);
        assert_eq!(removed.action, "removed");
        assert!(session.records.is_empty());
        let rejected = session.capture("=bad", &context);
        assert_eq!(rejected.action, "rejected");
        assert_eq!(rejected.reason.as_deref(), Some("invalid"));
    }

    #[test]
    fn workspace_jar_round_trips_and_is_visible_to_a_second_process() {
        use crate::models::AppConfig;
        use std::collections::HashMap;

        let root = std::env::temp_dir().join(format!(
            "yame-cookies-ws-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&root).unwrap();
        let make_state = || AppState {
            root: root.clone(),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        };

        let state = make_state();
        crate::storage::init(&state).unwrap();
        let boot = crate::storage::bootstrap(&state).unwrap();
        crate::git::ensure_repo(&state).unwrap();
        let workspace_id = boot.active_workspace.unwrap().workspace.id;
        let scope = CookieScope::Workspace(workspace_id.clone());

        let sid = record("sid", "api.example.com", "/", None);
        persist(&state, &scope, std::slice::from_ref(&sid), &[], Utc::now()).unwrap();

        let dir = crate::storage::workspace_dir(&state, &workspace_id).unwrap();
        assert!(jar_path(&dir).is_file());
        let gitignore = fs::read_to_string(dir.join(".gitignore")).unwrap_or_default();
        assert!(gitignore.contains("**/.cookies.yaml"));

        // A different AppState (same shape as a CLI process) sees the file.
        let other = make_state();
        let (records, warning) = load_records(&other, &scope, Utc::now());
        assert!(warning.is_none());
        assert_eq!(records, vec![sid.clone()]);

        let built = preview(
            &state,
            &workspace_id,
            "https://api.example.com/v1/x",
            false,
        )
        .unwrap();
        assert_eq!(built.header.as_deref(), Some("sid=v"));
        assert_eq!(built.items.len(), 1);
        let manual = preview(&state, &workspace_id, "https://api.example.com/", true).unwrap();
        assert!(manual.header.is_none());
        assert!(manual.items.is_empty());

        // Merge-on-write keeps the old key when removing another one.
        persist(
            &other,
            &scope,
            &[record("theme", "api.example.com", "/", None)],
            &[],
            Utc::now(),
        )
        .unwrap();
        persist(&other, &scope, &[], &[sid.key()], Utc::now()).unwrap();
        let (records, _) = load_records(&make_state(), &scope, Utc::now());
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].name, "theme");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn writing_uses_private_permissions_and_sorts() {
        let dir = std::env::temp_dir().join(format!(
            "yame-cookies-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let now = Utc::now();
        let records = vec![
            record("b", "b.com", "/", None),
            record("a", "a.com", "/z", None),
            record("a", "a.com", "/a", None),
        ];
        write_jar(&dir, &records, now).unwrap();
        let loaded = read_jar_file(&jar_path(&dir)).unwrap();
        let keys: Vec<(String, String)> = loaded
            .cookies
            .iter()
            .map(|item| (item.domain.clone(), item.path.clone()))
            .collect();
        assert_eq!(
            keys,
            vec![
                ("a.com".into(), "/a".into()),
                ("a.com".into(), "/z".into()),
                ("b.com".into(), "/".into())
            ]
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(jar_path(&dir)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        // A corrupt file is quarantined rather than crashing the reader.
        fs::write(jar_path(&dir), "cookies: [unclosed").unwrap();
        let mut warning = None;
        let jar = load_disk_jar(&dir, &mut warning);
        assert!(jar.cookies.is_empty());
        assert!(warning.is_some());
        assert!(fs::read_dir(&dir).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains(".corrupt-")
        }));

        let _ = fs::remove_dir_all(&dir);
    }
}