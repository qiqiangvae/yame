//! REST execution engine (module 02).
//!
//! Accepts a fully-resolved wire request from the frontend, executes it with
//! `reqwest` and reports every failure through `HttpResponse::error`. Nothing
//! in this module should panic.

use crate::cookies::{self, BuildOptions, CookieScope, JarSession, SetContext};
use crate::models::{
    CookieHop, CookieJarReport, FormField, HttpError, HttpResponse, KeyValue, SendRequestInput,
    WireBody,
};
use crate::state::AppState;
use chrono::Utc;
use base64::Engine as _;
use encoding_rs::Encoding;
use reqwest::{
    header::{
        HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, COOKIE,
        HOST, LOCATION, TRANSFER_ENCODING, USER_AGENT,
    },
    redirect::Policy,
    Method, StatusCode, Url, Version,
};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio_util::sync::CancellationToken;

const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;
const DEFAULT_USER_AGENT: &str = "Yame/0.1";
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 300_000;

/* ------------------------------------------------------------------ */
/* request preparation                                                 */
/* ------------------------------------------------------------------ */

#[derive(Debug)]
enum PreparedBody {
    None,
    Bytes(Vec<u8>),
    Multipart(reqwest::multipart::Form),
}

#[derive(Debug)]
struct PreparedRequest {
    method: Method,
    url: Url,
    headers: HeaderMap,
    body: PreparedBody,
    /// Kept so a 307/308 hop can rebuild a body that cannot be cloned
    /// (multipart forms own a generator that is consumed by `send`).
    wire_body: WireBody,
    timeout: Duration,
    timeout_ms: u64,
    follow_redirects: bool,
    max_redirects: u32,
    verify_tls: bool,
}

fn prepare(input: &SendRequestInput) -> Result<PreparedRequest, HttpError> {
    let url = validate_url(&input.url)?;
    let method = parse_method(&input.method);
    let (body, default_content_type) = build_body(&input.body)?;
    let is_multipart = matches!(&body, PreparedBody::Multipart(_));
    let headers = build_headers(
        &input.headers,
        default_content_type.as_deref(),
        is_multipart,
    )?;

    let timeout_ms = input.timeout_ms.clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);

    Ok(PreparedRequest {
        method,
        url,
        headers,
        body,
        wire_body: input.body.clone(),
        timeout: Duration::from_millis(timeout_ms),
        timeout_ms,
        follow_redirects: input.follow_redirects,
        max_redirects: input.max_redirects,
        verify_tls: input.verify_tls,
    })
}

fn parse_method(raw: &str) -> Method {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return Method::GET;
    }
    Method::from_bytes(upper.as_bytes()).unwrap_or(Method::GET)
}

fn validate_url(raw: &str) -> Result<Url, HttpError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid("URL cannot be empty"));
    }
    if trimmed.contains("{{") {
        return Err(invalid("URL contains unresolved environment variables"));
    }
    let url = Url::parse(trimmed).map_err(|e| invalid(format!("Invalid URL: {e}")))?;
    match url.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(invalid(format!(
                "Invalid URL: only http:// and https:// are supported (got {scheme})"
            )));
        }
    }
    match url.host_str() {
        Some(host) if !host.is_empty() => {}
        _ => return Err(invalid("Invalid URL: missing host")),
    }
    Ok(url)
}

fn build_headers(
    raw_headers: &[KeyValue],
    default_content_type: Option<&str>,
    is_multipart: bool,
) -> Result<HeaderMap, HttpError> {
    let mut headers = HeaderMap::new();

    for item in raw_headers {
        if !item.enabled {
            continue;
        }
        let key = item.key.trim();
        if key.is_empty() {
            continue;
        }
        // reqwest generates the multipart boundary; a caller-supplied
        // Content-Type would be missing that boundary and collide with the
        // generated one.
        if is_multipart && key.eq_ignore_ascii_case("content-type") {
            continue;
        }
        let name = HeaderName::from_bytes(key.as_bytes())
            .map_err(|_| invalid(format!("Invalid header name: {key}")))?;
        let value = HeaderValue::from_bytes(item.value.as_bytes())
            .map_err(|_| invalid(format!("Invalid value for header {key}")))?;
        headers.append(name, value);
    }

    if let Some(content_type) = default_content_type {
        if !headers.contains_key(CONTENT_TYPE) {
            if let Ok(value) = HeaderValue::from_str(content_type) {
                headers.insert(CONTENT_TYPE, value);
            }
        }
    }

    if !headers.contains_key(USER_AGENT) {
        headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_USER_AGENT));
    }

    Ok(headers)
}

fn build_body(body: &WireBody) -> Result<(PreparedBody, Option<String>), HttpError> {
    let kind = body.kind.trim().to_ascii_lowercase();
    match kind.as_str() {
        "" | "none" => Ok((PreparedBody::None, None)),
        "json" => Ok((
            PreparedBody::Bytes(raw_bytes(body)),
            Some("application/json".into()),
        )),
        "text" => Ok((
            PreparedBody::Bytes(raw_bytes(body)),
            Some("text/plain".into()),
        )),
        "xml" => Ok((
            PreparedBody::Bytes(raw_bytes(body)),
            Some("application/xml".into()),
        )),
        "x-www-form-urlencoded" => Ok((
            PreparedBody::Bytes(encode_form_urlencoded(&body.form)),
            Some("application/x-www-form-urlencoded".into()),
        )),
        "form-data" => Ok((PreparedBody::Multipart(build_multipart(&body.form)?), None)),
        "binary" => {
            let path = body.file_path.as_deref().unwrap_or("").trim();
            if path.is_empty() {
                return Err(invalid("No binary file selected"));
            }
            let data = read_file(path)?;
            let name = preferred_file_name(path, body.file_name.as_deref());
            let content_type = mime_guess::from_path(&name)
                .first_or_octet_stream()
                .to_string();
            Ok((PreparedBody::Bytes(data), Some(content_type)))
        }
        other => Err(invalid(format!("Unsupported body type: {other}"))),
    }
}

fn raw_bytes(body: &WireBody) -> Vec<u8> {
    body.raw.as_deref().unwrap_or("").as_bytes().to_vec()
}

fn encode_form_urlencoded(fields: &[FormField]) -> Vec<u8> {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for field in fields {
        if !field.enabled || field.field_type.eq_ignore_ascii_case("file") {
            continue;
        }
        let key = field.key.trim();
        if key.is_empty() {
            continue;
        }
        serializer.append_pair(key, &field.value);
    }
    serializer.finish().into_bytes()
}

fn build_multipart(fields: &[FormField]) -> Result<reqwest::multipart::Form, HttpError> {
    let mut form = reqwest::multipart::Form::new();

    for field in fields {
        if !field.enabled {
            continue;
        }
        let name = field.key.trim();
        if name.is_empty() {
            continue;
        }

        if field.field_type.eq_ignore_ascii_case("file") {
            let path = field.file_path.as_deref().unwrap_or("").trim();
            if path.is_empty() {
                return Err(invalid(format!("No file selected for form field {name}")));
            }
            let data = read_file(path)?;
            let file_name = preferred_file_name(path, field.file_name.as_deref());
            let mime = mime_guess::from_path(&file_name)
                .first_or_octet_stream()
                .to_string();
            let part = reqwest::multipart::Part::bytes(data)
                .file_name(file_name)
                .mime_str(&mime)
                .map_err(|e| invalid(format!("Could not set file type: {e}")))?;
            form = form.part(name.to_string(), part);
        } else {
            form = form.text(name.to_string(), field.value.clone());
        }
    }

    Ok(form)
}

fn preferred_file_name(path: &str, preferred: Option<&str>) -> String {
    if let Some(name) = preferred {
        let name = name.trim();
        if !name.is_empty() {
            return name.to_string();
        }
    }
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "file".to_string())
}

fn read_file(path: &str) -> Result<Vec<u8>, HttpError> {
    fs::read(path).map_err(|error| invalid(file_read_message(path, &error)))
}

fn file_read_message(path: &str, error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => format!("File not found: {path}"),
        std::io::ErrorKind::PermissionDenied => format!("Cannot read file (permission denied): {path}"),
        _ => format!("Cannot read file {path}: {error}"),
    }
}

/* ------------------------------------------------------------------ */
/* execution                                                           */
/* ------------------------------------------------------------------ */

pub async fn execute(state: &AppState, scope: CookieScope, input: SendRequestInput) -> HttpResponse {
    let request_id = input.request_id.clone();
    let requested_url = input.url.clone();
    let scope = effective_scope(scope, &input);
    let max_header_bytes = state.config().cookies.max_header_bytes as usize;

    let work = Arc::new(Mutex::new(JarWork::default()));
    if !matches!(scope, CookieScope::Off) {
        let (records, warning) = cookies::load_records(state, &scope, Utc::now());
        if let Some(warning) = warning {
            eprintln!("[yame] cookie jar: {warning}");
        }
        if let Ok(mut work) = work.lock() {
            work.enabled = true;
            work.session = JarSession::new(records);
        }
    }

    let token = CancellationToken::new();
    {
        let mut cancels = lock_cancels(state);
        if let Some(previous) = cancels.insert(request_id.clone(), token.clone()) {
            previous.cancel();
        }
    }

    let result = run_request(input, token, work.clone(), max_header_bytes).await;

    {
        let mut cancels = lock_cancels(state);
        cancels.remove(&request_id);
    }

    let report = finish_jar(state, &scope, &work);
    match result {
        Ok(raw) => raw.into_response(request_id, Some(report)),
        Err(error) => error_response(request_id, requested_url, error, Some(report)),
    }
}

/// A manual `Cookie` header wins outright: the jar neither sends nor records
/// anything for this request.
fn effective_scope(scope: CookieScope, input: &SendRequestInput) -> CookieScope {
    let manual_cookie = input.headers.iter().any(|header| {
        header.enabled
            && !header.key.trim().is_empty()
            && header.key.trim().eq_ignore_ascii_case("cookie")
    });
    if !input.use_cookie_jar || manual_cookie {
        CookieScope::Off
    } else {
        scope
    }
}

#[derive(Default)]
struct JarWork {
    enabled: bool,
    session: JarSession,
    hops: Vec<CookieHop>,
    sent: Option<String>,
    sent_secret_names: Vec<String>,
    truncated: bool,
}

/// Persist what the chain captured and describe it for the response.
fn finish_jar(state: &AppState, scope: &CookieScope, work: &Arc<Mutex<JarWork>>) -> CookieJarReport {
    let work = match work.lock() {
        Ok(work) => work,
        Err(poisoned) => poisoned.into_inner(),
    };
    let writes = work.session.writes.clone();
    let reports = work.session.reports.clone();
    let removed = work.session.removed.clone();
    let touched = work.session.touched;
    let hops = work.hops.clone();
    let sent = work.sent.clone();
    let sent_secret_names = work.sent_secret_names.clone();
    let truncated = work.truncated;
    let mut persisted = true;
    let mut error = None;
    if touched && !matches!(scope, CookieScope::Off) {
        if let Err(message) = cookies::persist(state, scope, &writes, &removed, Utc::now()) {
            persisted = false;
            error = Some(message);
        }
    }
    CookieJarReport {
        scope: cookies::scope_label(scope),
        sent,
        secret_names: sent_secret_names,
        hops,
        writes: reports,
        persisted,
        truncated,
        error,
    }
}

async fn run_request(
    input: SendRequestInput,
    token: CancellationToken,
    work: Arc<Mutex<JarWork>>,
    max_header_bytes: usize,
) -> Result<RawResponse, HttpError> {
    // Reading uploaded files and encoding bodies is blocking I/O; keep it off
    // the async runtime workers.
    let prepared = tauri::async_runtime::spawn_blocking(move || prepare(&input))
        .await
        .map_err(|error| HttpError {
            kind: "network".into(),
            message: format!("Could not prepare request: {error}"),
        })??;

    // A cancel may have arrived while the body/file was being prepared.
    if token.is_cancelled() {
        return Err(cancelled_error());
    }

    tokio::select! {
        _ = token.cancelled() => Err(cancelled_error()),
        result = send(prepared, work, max_header_bytes) => result,
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct ClientKey {
    verify_tls: bool,
}

/// Clients are expensive to build (native root certificates, TLS setup) and
/// their connection pools are what make repeated API calls fast, so reuse one
/// per transport configuration. Timeout stays per-request.
fn client_for(key: ClientKey) -> Result<reqwest::Client, HttpError> {
    static CLIENTS: OnceLock<Mutex<HashMap<ClientKey, reqwest::Client>>> = OnceLock::new();
    let clients = CLIENTS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut clients = match clients.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some(client) = clients.get(&key) {
        return Ok(client.clone());
    }

    // Redirects are followed by `send` so every hop's Set-Cookie stays visible.
    let client = crate::proxy::configure(reqwest::Client::builder())
        .danger_accept_invalid_certs(!key.verify_tls)
        .redirect(Policy::none())
        .build()
        .map_err(|error| HttpError {
            kind: "network".into(),
            message: format!("Could not initialize HTTP client: {error}"),
        })?;
    clients.insert(key, client.clone());
    Ok(client)
}

fn is_followable_redirect(status: StatusCode) -> bool {
    matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308)
}

/// RFC 9110 §15.4 method rewriting: 301/302 turn POST into GET, 303 turns
/// anything but GET/HEAD into GET, 307/308 keep the method and body.
fn redirected_method(status: StatusCode, method: Method) -> (Method, bool) {
    match status.as_u16() {
        301 | 302 if method == Method::POST => (Method::GET, true),
        303 if method != Method::GET && method != Method::HEAD => (Method::GET, true),
        _ => (method, false),
    }
}

async fn send(
    prepared: PreparedRequest,
    work: Arc<Mutex<JarWork>>,
    max_header_bytes: usize,
) -> Result<RawResponse, HttpError> {
    let PreparedRequest {
        method,
        url,
        headers,
        body,
        wire_body,
        timeout,
        timeout_ms,
        follow_redirects,
        max_redirects,
        verify_tls,
    } = prepared;

    let client = client_for(ClientKey { verify_tls })?;

    let started = Instant::now();
    let mut method = method;
    let mut url = url;
    let mut headers = headers;
    let mut body = Some(body);
    let mut keep_body = true;
    let mut hops: u32 = 0;
    let mut first_header_ms: Option<u64> = None;

    loop {
        // One budget for the whole chain: a slow chain of hops still fails at
        // the timeout the user configured instead of resetting per hop.
        let remaining = timeout.checked_sub(started.elapsed()).unwrap_or_default();
        if remaining.is_zero() {
            return Err(timeout_error(timeout_ms));
        }

        let mut cookie_used: Option<String> = None;
        {
            let mut work = match work.lock() {
                Ok(work) => work,
                Err(poisoned) => poisoned.into_inner(),
            };
            if work.enabled {
                let built = cookies::build_header(
                    &work.session.records,
                    &url,
                    &BuildOptions {
                        max_bytes: max_header_bytes,
                        now: Utc::now(),
                    },
                );
                work.truncated |= built.truncated;
                if let Some(header) = built.header {
                    if let Ok(value) = HeaderValue::from_str(&header) {
                        headers.insert(COOKIE, value);
                        cookie_used = Some(header);
                        if work.sent.is_none() {
                            work.sent_secret_names = built
                                .matched
                                .iter()
                                .filter(|record| record.secret)
                                .map(|record| record.name.clone())
                                .collect();
                        }
                    }
                }
                if work.sent.is_none() {
                    work.sent = cookie_used.clone();
                }
            }
        }

        let hop_body = if keep_body {
            match body.take() {
                Some(body) => body,
                None => build_body(&wire_body)?.0,
            }
        } else {
            PreparedBody::None
        };
        let mut builder = client
            .request(method.clone(), url.clone())
            .headers(headers.clone())
            .timeout(remaining);
        builder = match hop_body {
            PreparedBody::None => builder,
            PreparedBody::Bytes(bytes) => builder.body(bytes),
            PreparedBody::Multipart(form) => builder.multipart(form),
        };

        let response = builder
            .send()
            .await
            .map_err(|error| map_reqwest_error(&error, timeout_ms))?;
        if first_header_ms.is_none() {
            first_header_ms = Some(elapsed_ms(started));
        }

        let status = response.status();
        let set_cookie: Vec<String> = response
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|value| value.to_str().ok().map(str::to_string))
            .collect();
        if !set_cookie.is_empty() {
            let context = SetContext::new(&url, Utc::now(), None);
            let mut work = match work.lock() {
                Ok(work) => work,
                Err(poisoned) => poisoned.into_inner(),
            };
            if work.enabled {
                for raw in &set_cookie {
                    work.session.capture(raw, &context);
                }
            }
        }
        if !follow_redirects || !is_followable_redirect(status) {
            push_hop(&work, &url, status.as_u16(), cookie_used, set_cookie.len(), false);
            return read_response(
                response,
                started,
                first_header_ms.unwrap_or_default(),
                url,
                timeout_ms,
            )
            .await;
        }
        let next = response
            .headers()
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|location| url.join(location.trim()).ok());
        let Some(next) = next else {
            // No usable Location: report the 3xx as the final response.
            push_hop(&work, &url, status.as_u16(), cookie_used, set_cookie.len(), false);
            return read_response(
                response,
                started,
                first_header_ms.unwrap_or_default(),
                url,
                timeout_ms,
            )
            .await;
        };
        if hops >= max_redirects {
            return Err(HttpError {
                kind: "network".into(),
                message: too_many_redirects(max_redirects),
            });
        }
        hops += 1;
        push_hop(&work, &url, status.as_u16(), cookie_used, set_cookie.len(), true);
        drop(response);

        let (next_method, dropped_body) = redirected_method(status, method);
        method = next_method;
        if dropped_body {
            keep_body = false;
            headers.remove(CONTENT_TYPE);
            headers.remove(CONTENT_LENGTH);
            headers.remove(TRANSFER_ENCODING);
        }
        // Credentials are scoped to the origin that received them.
        if url.origin() != next.origin() {
            headers.remove(AUTHORIZATION);
            headers.remove(COOKIE);
            headers.remove(HOST);
            headers.remove(CONTENT_LENGTH);
            headers.remove("proxy-authorization");
            headers.remove("www-authenticate");
        }
        url = next;
    }
}

fn push_hop(
    work: &Arc<Mutex<JarWork>>,
    url: &Url,
    status: u16,
    cookie_header: Option<String>,
    set_cookie_count: usize,
    redirected: bool,
) {
    let mut work = match work.lock() {
        Ok(work) => work,
        Err(poisoned) => poisoned.into_inner(),
    };
    work.hops.push(CookieHop {
        url: url.to_string(),
        status,
        cookie_header,
        set_cookie_count: set_cookie_count as u32,
        redirected,
    });
}

async fn read_response(
    mut response: reqwest::Response,
    started: Instant,
    header_time_ms: u64,
    final_url: Url,
    timeout_ms: u64,
) -> Result<RawResponse, HttpError> {
    let status = response.status().as_u16();
    let status_text = response
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();
    let http_version = version_label(response.version());

    let mut headers_out = Vec::with_capacity(response.headers().len());
    let mut cookies = Vec::new();
    for (name, value) in response.headers().iter() {
        let value = header_value_string(value);
        if name.as_str().eq_ignore_ascii_case("set-cookie") {
            cookies.push(value.clone());
        }
        headers_out.push((name.as_str().to_string(), value));
    }

    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .map(header_value_string);

    let capacity = response
        .content_length()
        .map(|length| length.min(MAX_BODY_BYTES as u64) as usize)
        .unwrap_or(0);
    let mut body_bytes = Vec::with_capacity(capacity);
    let mut size: u64 = 0;
    let mut truncated = false;

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                size += chunk.len() as u64;
                let remaining = MAX_BODY_BYTES.saturating_sub(body_bytes.len());
                if remaining == 0 {
                    truncated = true;
                    break;
                }
                if chunk.len() > remaining {
                    body_bytes.extend_from_slice(&chunk[..remaining]);
                    truncated = true;
                    break;
                }
                body_bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(error) => return Err(map_reqwest_error(&error, timeout_ms)),
        }
    }

    let time_ms = elapsed_ms(started);

    Ok(RawResponse {
        status,
        status_text,
        http_version,
        headers: headers_out,
        cookies,
        content_type,
        body: body_bytes,
        size,
        truncated,
        final_url: final_url.to_string(),
        header_time_ms,
        time_ms,
    })
}

struct RawResponse {
    status: u16,
    status_text: String,
    http_version: &'static str,
    headers: Vec<(String, String)>,
    cookies: Vec<String>,
    content_type: Option<String>,
    body: Vec<u8>,
    size: u64,
    truncated: bool,
    final_url: String,
    header_time_ms: u64,
    time_ms: u64,
}

impl RawResponse {
    fn into_response(self, request_id: String, cookie_jar: Option<CookieJarReport>) -> HttpResponse {
        let (body_text, body_base64) = match self.content_type.as_deref() {
            Some(content_type) if is_textual(content_type) => {
                (Some(decode_text(&self.body, content_type)), None)
            }
            None if looks_like_text(&self.body) => (
                Some(String::from_utf8_lossy(&self.body).into_owned()),
                None,
            ),
            _ => (
                None,
                Some(base64::engine::general_purpose::STANDARD.encode(&self.body)),
            ),
        };

        HttpResponse {
            request_id,
            ok: (200..300).contains(&self.status),
            status: self.status,
            status_text: self.status_text,
            http_version: self.http_version.to_string(),
            headers: self.headers,
            body_text,
            body_base64,
            content_type: self.content_type,
            size: self.size,
            time_ms: self.time_ms,
            header_time_ms: self.header_time_ms,
            final_url: self.final_url,
            truncated: self.truncated,
            cookies: self.cookies,
            cookie_jar,
            error: None,
        }
    }
}

pub fn cancel(state: &AppState, request_id: &str) {
    let cancels = lock_cancels(state);
    if let Some(token) = cancels.get(request_id) {
        token.cancel();
    }
}

fn lock_cancels(
    state: &AppState,
) -> MutexGuard<'_, HashMap<String, CancellationToken>> {
    match state.cancels.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/* ------------------------------------------------------------------ */
/* response helpers                                                    */
/* ------------------------------------------------------------------ */

fn version_label(version: Version) -> &'static str {
    match version {
        Version::HTTP_09 => "HTTP/0.9",
        Version::HTTP_10 => "HTTP/1.0",
        Version::HTTP_11 => "HTTP/1.1",
        Version::HTTP_2 => "HTTP/2",
        Version::HTTP_3 => "HTTP/3",
        _ => "",
    }
}

fn header_value_string(value: &HeaderValue) -> String {
    value
        .to_str()
        .map(str::to_string)
        .unwrap_or_else(|_| String::from_utf8_lossy(value.as_bytes()).into_owned())
}

/// Bodies without a Content-Type (some gateways omit it on error replies) are
/// shown as text when the bytes are valid UTF-8 with no NUL byte.
fn looks_like_text(bytes: &[u8]) -> bool {
    !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok()
}

/// Text-like MIME essences that should be decoded into `body_text`.
fn is_textual(content_type: &str) -> bool {
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if essence.starts_with("text/") {
        return true;
    }

    matches!(
        essence.as_str(),
        "application/json"
            | "application/xml"
            | "application/javascript"
            | "application/x-javascript"
            | "application/ecmascript"
            | "application/x-www-form-urlencoded"
            | "application/svg+xml"
            | "image/svg+xml"
    ) || essence.ends_with("+json")
        || essence.ends_with("+xml")
}

fn charset_encoding(content_type: &str) -> &'static Encoding {
    for parameter in content_type.split(';').skip(1) {
        let parameter = parameter.trim();
        let Some((name, value)) = parameter.split_once('=') else {
            continue;
        };
        if !name.trim().eq_ignore_ascii_case("charset") {
            continue;
        }
        let label = value.trim().trim_matches(|c| c == '"' || c == '\'');
        return Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::UTF_8);
    }
    encoding_rs::UTF_8
}

fn decode_text(bytes: &[u8], content_type: &str) -> String {
    let encoding = charset_encoding(content_type);
    let (text, _, _) = encoding.decode(bytes);
    text.into_owned()
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn format_seconds(ms: u64) -> String {
    if ms % 1000 == 0 {
        format!("{}s", ms / 1000)
    } else {
        format!("{:.1}s", ms as f64 / 1000.0)
    }
}

fn timeout_error(timeout_ms: u64) -> HttpError {
    HttpError {
        kind: "timeout".into(),
        message: format!("Request timed out ({})", format_seconds(timeout_ms)),
    }
}

fn too_many_redirects(max_redirects: u32) -> String {
    format!("重定向次数超过上限（{max_redirects}）")
}

fn map_reqwest_error(error: &reqwest::Error, timeout_ms: u64) -> HttpError {
    if error.is_timeout() {
        timeout_error(timeout_ms)
    } else if error.is_connect() {
        HttpError {
            kind: "network".into(),
            message: format!("Connection failed: {error}"),
        }
    } else {
        HttpError {
            kind: "network".into(),
            message: format!("Network error: {error}"),
        }
    }
}

fn invalid(message: impl Into<String>) -> HttpError {
    HttpError {
        kind: "invalid".into(),
        message: message.into(),
    }
}

fn cancelled_error() -> HttpError {
    HttpError {
        kind: "cancelled".into(),
        message: "Request cancelled".into(),
    }
}

fn error_response(
    request_id: String,
    final_url: String,
    error: HttpError,
    cookie_jar: Option<CookieJarReport>,
) -> HttpResponse {
    HttpResponse {
        request_id,
        ok: false,
        status: 0,
        status_text: String::new(),
        http_version: String::new(),
        headers: Vec::new(),
        body_text: None,
        body_base64: None,
        content_type: None,
        size: 0,
        time_ms: 0,
        header_time_ms: 0,
        final_url,
        truncated: false,
        cookies: Vec::new(),
        cookie_jar,
        error: Some(error),
    }
}

/* ------------------------------------------------------------------ */
/* export                                                              */
/* ------------------------------------------------------------------ */

pub fn write_export_file(path: &str, contents: &str, is_base64: bool) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("Save path cannot be empty".into());
    }

    let bytes = if is_base64 {
        base64::engine::general_purpose::STANDARD
            .decode(contents.trim())
            .map_err(|e| format!("Invalid Base64 data: {e}"))?
    } else {
        contents.as_bytes().to_vec()
    };

    atomic_write(Path::new(path), &bytes).map_err(|e| format!("Could not save file: {e}"))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    };
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "export".to_string());

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp_path = parent.join(format!(
        ".{file_name}.{}-{nanos}.tmp",
        std::process::id()
    ));

    let result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp_path, path)
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }

    result
}

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn kv(key: &str, value: &str) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: value.into(),
            enabled: true,
            description: None,
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "yame-http-test-{}-{name}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn timeout_error_reports_the_configured_seconds() {
        let error = timeout_error(60_000);
        assert_eq!(error.kind, "timeout");
        assert_eq!(error.message, "Request timed out (60s)");
        assert_eq!(timeout_error(1_500).message, "Request timed out (1.5s)");
    }

    #[test]
    fn defaults_content_type_per_body_kind() {
        let body_for = |kind: &str| WireBody {
            kind: kind.into(),
            ..Default::default()
        };

        assert_eq!(
            build_body(&body_for("json")).unwrap().1.as_deref(),
            Some("application/json")
        );
        assert_eq!(
            build_body(&body_for("text")).unwrap().1.as_deref(),
            Some("text/plain")
        );
        assert_eq!(
            build_body(&body_for("xml")).unwrap().1.as_deref(),
            Some("application/xml")
        );
        assert_eq!(
            build_body(&body_for("x-www-form-urlencoded"))
                .unwrap()
                .1
                .as_deref(),
            Some("application/x-www-form-urlencoded")
        );
        assert_eq!(build_body(&body_for("none")).unwrap().1, None);
        assert!(matches!(
            build_body(&body_for("none")).unwrap().0,
            PreparedBody::None
        ));
    }

    #[test]
    fn raw_body_kinds_use_utf8_bytes() {
        let body = WireBody {
            kind: "json".into(),
            raw: Some(r#"{"name":"中文"}"#.into()),
            ..Default::default()
        };
        match build_body(&body).unwrap().0 {
            PreparedBody::Bytes(bytes) => {
                assert_eq!(bytes, r#"{"name":"中文"}"#.as_bytes());
            }
            other => panic!("expected bytes body, got {other:?}"),
        }
    }

    #[test]
    fn urlencoded_body_skips_disabled_and_file_fields() {
        let body = WireBody {
            kind: "x-www-form-urlencoded".into(),
            form: vec![
                FormField {
                    key: "name".into(),
                    value: "Zhang San".into(),
                    enabled: true,
                    field_type: "text".into(),
                    ..Default::default()
                },
                FormField {
                    key: "empty".into(),
                    value: String::new(),
                    enabled: true,
                    field_type: "text".into(),
                    ..Default::default()
                },
                FormField {
                    key: "off".into(),
                    value: "x".into(),
                    enabled: false,
                    field_type: "text".into(),
                    ..Default::default()
                },
                FormField {
                    key: "upload".into(),
                    value: "ignored".into(),
                    enabled: true,
                    field_type: "file".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };

        match build_body(&body).unwrap().0 {
            PreparedBody::Bytes(bytes) => {
                assert_eq!(
                    String::from_utf8(bytes).unwrap(),
                    "name=Zhang+San&empty="
                );
            }
            other => panic!("expected bytes body, got {other:?}"),
        }
    }

    #[test]
    fn caller_content_type_is_respected() {
        let headers = build_headers(
            &[kv("content-type", "application/vnd.api+json")],
            Some("application/json"),
            false,
        )
        .unwrap();

        assert_eq!(
            headers.get(CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/vnd.api+json"
        );
    }

    #[test]
    fn duplicate_headers_are_preserved() {
        let headers = build_headers(
            &[kv("X-Trace", "one"), kv("X-Trace", "two")],
            None,
            false,
        )
        .unwrap();

        let values: Vec<&str> = headers
            .get_all("x-trace")
            .iter()
            .map(|value| value.to_str().unwrap())
            .collect();
        assert_eq!(values, vec!["one", "two"]);
    }

    #[test]
    fn disabled_and_empty_headers_are_ignored() {
        let mut disabled = kv("X-Off", "1");
        disabled.enabled = false;
        let headers =
            build_headers(&[kv("", "x"), disabled, kv("   ", "y")], None, false).unwrap();

        assert_eq!(headers.len(), 1);
        assert_eq!(headers.get(USER_AGENT).unwrap(), DEFAULT_USER_AGENT);
    }

    #[test]
    fn user_agent_default_only_when_absent() {
        let headers =
            build_headers(&[kv("User-Agent", "custom/1.0")], None, false).unwrap();
        assert_eq!(headers.get(USER_AGENT).unwrap(), "custom/1.0");
    }

    #[test]
    fn multipart_drops_caller_content_type() {
        let headers = build_headers(
            &[kv("Content-Type", "multipart/form-data")],
            None,
            true,
        )
        .unwrap();
        assert!(headers.get(CONTENT_TYPE).is_none());
    }

    #[test]
    fn text_detection_follows_content_type() {
        assert!(is_textual("text/html; charset=utf-8"));
        assert!(is_textual("text/plain"));
        assert!(is_textual("application/json"));
        assert!(is_textual("application/json; charset=utf-8"));
        assert!(is_textual("application/problem+json"));
        assert!(is_textual("application/xml"));
        assert!(is_textual("application/atom+xml"));
        assert!(is_textual("image/svg+xml"));
        assert!(is_textual("application/x-www-form-urlencoded"));
        assert!(is_textual("application/javascript"));

        assert!(!is_textual("application/octet-stream"));
        assert!(!is_textual("image/png"));
        assert!(!is_textual("application/pdf"));
        assert!(!is_textual(""));
    }

    #[test]
    fn missing_content_type_falls_back_to_text_for_utf8_bodies() {
        let raw = RawResponse {
            status: 400,
            status_text: "Bad Request".to_string(),
            http_version: "HTTP/2",
            headers: vec![],
            cookies: vec![],
            content_type: None,
            body: "该网关暂不支持CN地区的文件处理".as_bytes().to_vec(),
            size: 42,
            truncated: false,
            final_url: "https://example.com".to_string(),
            header_time_ms: 1,
            time_ms: 2,
        };
        let response = raw.into_response("req".to_string(), None);
        assert_eq!(
            response.body_text.as_deref(),
            Some("该网关暂不支持CN地区的文件处理")
        );
        assert!(response.body_base64.is_none());

        let binary = RawResponse {
            status: 200,
            status_text: "OK".to_string(),
            http_version: "HTTP/2",
            headers: vec![],
            cookies: vec![],
            content_type: None,
            body: vec![0x89, b'P', b'N', b'G', 0x00, 0xff],
            size: 6,
            truncated: false,
            final_url: "https://example.com".to_string(),
            header_time_ms: 1,
            time_ms: 2,
        };
        let response = binary.into_response("req".to_string(), None);
        assert!(response.body_text.is_none());
        assert!(response.body_base64.is_some());
        assert!(!looks_like_text(&[b'a', 0, b'b']));
    }

    #[test]
    fn charset_label_is_parsed() {
        assert_eq!(
            charset_encoding("text/html; charset=gbk"),
            encoding_rs::GBK
        );
        assert_eq!(
            charset_encoding("text/html; charset=\"UTF-16LE\""),
            encoding_rs::UTF_16LE
        );
        assert_eq!(charset_encoding("text/plain"), encoding_rs::UTF_8);
        assert_eq!(
            charset_encoding("text/plain; charset=nonsense"),
            encoding_rs::UTF_8
        );
    }

    #[test]
    fn text_is_decoded_with_declared_charset() {
        let (encoded, _, _) = encoding_rs::GBK.encode("中文响应");
        assert_eq!(
            decode_text(&encoded, "text/plain; charset=gbk"),
            "中文响应"
        );
    }

    #[test]
    fn method_is_uppercased_and_falls_back_to_get() {
        assert_eq!(parse_method("get"), Method::GET);
        assert_eq!(parse_method(" post "), Method::POST);
        assert_eq!(parse_method(""), Method::GET);
        assert_eq!(parse_method("not a method"), Method::GET);
    }

    #[test]
    fn url_validation_enforces_http_schemes() {
        assert!(validate_url("https://example.com/items?x=1").is_ok());
        assert!(validate_url("http://localhost:3000").is_ok());
        assert!(validate_url("ftp://example.com").is_err());
        assert!(validate_url("example.com").is_err());
        assert!(validate_url("").is_err());
        assert!(validate_url("https://example.com/{{id}}").is_err());
    }

    #[test]
    fn missing_binary_file_is_invalid() {
        let body = WireBody {
            kind: "binary".into(),
            file_path: Some("/definitely/not/here/yame-missing.bin".into()),
            ..Default::default()
        };
        match build_body(&body) {
            Err(error) => {
                assert_eq!(error.kind, "invalid");
                assert!(error.message.contains("File not found"));
            }
            Ok(_) => panic!("expected missing file error"),
        }
    }

    #[test]
    fn missing_form_file_is_invalid() {
        let body = WireBody {
            kind: "form-data".into(),
            form: vec![FormField {
                key: "upload".into(),
                enabled: true,
                field_type: "file".into(),
                file_path: Some("/definitely/not/here/yame-missing.bin".into()),
                ..Default::default()
            }],
            ..Default::default()
        };
        match build_body(&body) {
            Err(error) => assert_eq!(error.kind, "invalid"),
            Ok(_) => panic!("expected missing file error"),
        }
    }

    #[test]
    fn binary_body_uses_file_bytes_and_mime() {
        let dir = temp_dir("binary");
        let path = dir.join("pixel.png");
        fs::write(&path, [0x89, b'P', b'N', b'G']).unwrap();

        let body = WireBody {
            kind: "binary".into(),
            file_path: Some(path.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let (prepared, content_type) = build_body(&body).unwrap();

        match prepared {
            PreparedBody::Bytes(bytes) => {
                assert_eq!(bytes, vec![0x89, b'P', b'N', b'G']);
            }
            other => panic!("expected bytes body, got {other:?}"),
        }
        assert!(content_type
            .as_deref()
            .unwrap_or("")
            .starts_with("image/png"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn multipart_file_part_reads_disk() {
        let dir = temp_dir("multipart");
        let path = dir.join("notes.txt");
        fs::write(&path, b"hello").unwrap();

        let body = WireBody {
            kind: "form-data".into(),
            form: vec![
                FormField {
                    key: "title".into(),
                    value: "demo".into(),
                    enabled: true,
                    field_type: "text".into(),
                    ..Default::default()
                },
                FormField {
                    key: "upload".into(),
                    enabled: true,
                    field_type: "file".into(),
                    file_path: Some(path.to_string_lossy().into_owned()),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };

        let (prepared, content_type) = build_body(&body).unwrap();
        assert!(matches!(prepared, PreparedBody::Multipart(_)));
        assert!(content_type.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_export_file_handles_text_and_base64() {
        let dir = temp_dir("export");

        let text_path = dir.join("hello.txt");
        let text_path_str = text_path.to_string_lossy().into_owned();
        write_export_file(&text_path_str, "你好", false).unwrap();
        assert_eq!(fs::read_to_string(&text_path).unwrap(), "你好");
        // Overwrite via the atomic path.
        write_export_file(&text_path_str, "world", false).unwrap();
        assert_eq!(fs::read_to_string(&text_path).unwrap(), "world");

        let bin_path = dir.join("bytes.bin");
        let bin_path_str = bin_path.to_string_lossy().into_owned();
        let encoded = base64::engine::general_purpose::STANDARD.encode([0u8, 1, 2, 255]);
        write_export_file(&bin_path_str, &encoded, true).unwrap();
        assert_eq!(fs::read(&bin_path).unwrap(), vec![0, 1, 2, 255]);

        assert!(write_export_file(&bin_path_str, "@@@not-base64@@@", true).is_err());
        assert!(write_export_file("", "x", false).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn redirects_rewrite_methods_per_rfc_9110() {
        let get = || Method::GET;
        let post = || Method::POST;
        let put = || Method::PUT;
        let head = || Method::HEAD;
        let code = |value: u16| StatusCode::from_u16(value).unwrap();

        assert_eq!(redirected_method(code(301), post()), (Method::GET, true));
        assert_eq!(redirected_method(code(302), post()), (Method::GET, true));
        // Only POST is rewritten on 301/302.
        assert_eq!(redirected_method(code(301), put()), (Method::PUT, false));
        assert_eq!(redirected_method(code(302), get()), (Method::GET, false));
        assert_eq!(redirected_method(code(303), put()), (Method::GET, true));
        assert_eq!(redirected_method(code(303), get()), (Method::GET, false));
        assert_eq!(redirected_method(code(303), head()), (Method::HEAD, false));
        // 307/308 keep method and body.
        assert_eq!(redirected_method(code(307), post()), (Method::POST, false));
        assert_eq!(redirected_method(code(308), put()), (Method::PUT, false));
    }

    #[test]
    fn only_standard_redirect_codes_are_followed() {
        for code in [301u16, 302, 303, 307, 308] {
            assert!(is_followable_redirect(StatusCode::from_u16(code).unwrap()));
        }
        for code in [200u16, 204, 300, 304, 400, 500] {
            assert!(!is_followable_redirect(StatusCode::from_u16(code).unwrap()));
        }
    }

    #[test]
    fn error_response_shape_is_ui_friendly() {
        let response = error_response(
            "req-1".into(),
            "https://example.com".into(),
            cancelled_error(),
            None,
        );
        assert!(!response.ok);
        assert_eq!(response.status, 0);
        assert!(response.headers.is_empty());
        assert_eq!(
            response.error.as_ref().map(|error| error.kind.as_str()),
            Some("cancelled")
        );
        assert_eq!(response.final_url, "https://example.com");
    }
}
/* ------------------------------------------------------------------ */
/* Cookie jar across redirects (local server)                          */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod redirect_jar_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn respond(status: &str, headers: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: text/plain\r\nConnection: close\r\n{headers}\r\n{body}",
            body.len()
        )
    }

    fn start_server(
        count: usize,
        handler: fn(&str) -> String,
    ) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind test server");
        let addr = listener.local_addr().expect("local addr");
        let handle = std::thread::spawn(move || {
            for _ in 0..count {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let response = handler(&request);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (format!("http://{addr}"), handle)
    }

    fn request(base: &str, path: &str, method: &str, headers: Vec<KeyValue>) -> SendRequestInput {
        SendRequestInput {
            request_id: "redirect-jar-test".into(),
            method: method.into(),
            url: format!("{base}{path}"),
            headers,
            body: WireBody::default(),
            timeout_ms: 10_000,
            follow_redirects: true,
            max_redirects: 5,
            verify_tls: true,
            use_cookie_jar: true,
        }
    }

    #[tokio::test]
    async fn set_cookie_on_a_redirect_hop_is_sent_to_the_next_hop() {
        let (base, server) = start_server(2, |request| {
            if request.starts_with("GET /login") {
                respond(
                    "302 Found",
                    "Location: /home\r\nSet-Cookie: sid=1; Path=/; HttpOnly\r\nSet-Cookie: theme=dark; Path=/\r\n",
                    "",
                )
            } else {
                respond("200 OK", "", request)
            }
        });

        let state = AppState::new();
        let response = execute(
            &state,
            crate::cookies::CookieScope::Ephemeral,
            request(&base, "/login", "GET", vec![]),
        )
        .await;
        server.join().unwrap();

        assert_eq!(response.status, 200);
        assert!(
            response.body_text.unwrap_or_default().contains("cookie: sid=1"),
            "second hop did not receive the captured cookie"
        );
        let report = response.cookie_jar.expect("jar report");
        assert_eq!(report.scope, "ephemeral");
        assert_eq!(report.hops.len(), 2);
        assert_eq!(report.sent.as_deref(), Some("sid=1; theme=dark"));
        assert_eq!(report.secret_names, vec!["sid".to_string()]);
        assert!(report.writes.iter().any(|write| write.action == "stored"));
        assert!(report.persisted);
    }

    #[tokio::test]
    async fn redirect_hop_recomputes_cookies_and_keeps_existing_ones() {
        let (base, server) = start_server(3, |request| {
            if request.starts_with("GET /start") {
                respond(
                    "302 Found",
                    "Location: /middle\r\nSet-Cookie: a=1; Path=/\r\n",
                    "",
                )
            } else if request.starts_with("GET /middle") {
                respond(
                    "302 Found",
                    "Location: /end\r\nSet-Cookie: b=2; Path=/\r\n",
                    "",
                )
            } else {
                respond("200 OK", "", request)
            }
        });

        let state = AppState::new();
        let response = execute(
            &state,
            crate::cookies::CookieScope::Ephemeral,
            request(&base, "/start", "GET", vec![]),
        )
        .await;
        server.join().unwrap();

        let body = response.body_text.unwrap_or_default();
        assert!(body.contains("a=1"), "first cookie missing on final hop: {body}");
        assert!(body.contains("b=2"), "second cookie missing on final hop: {body}");
        let report = response.cookie_jar.expect("jar report");
        assert_eq!(report.hops.len(), 3);
        assert!(report.hops[2].set_cookie_count == 0);
        assert_eq!(report.writes.len(), 2);
    }

    fn test_state(root: std::path::PathBuf) -> AppState {
        use std::collections::HashMap;
        AppState {
            root,
            config: Mutex::new(crate::models::AppConfig::default()),
            cancels: Mutex::new(HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: Mutex::new(HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    #[tokio::test]
    async fn workspace_scope_persists_for_a_fresh_process() {
        let root = std::env::temp_dir().join(format!(
            "yame-jar-ws-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let state = test_state(root.clone());
        crate::storage::init(&state).unwrap();
        let workspace = crate::storage::create_workspace(&state, "Jar test").unwrap();

        let (base, server) = start_server(1, |_| {
            respond("200 OK", "Set-Cookie: sid=9; Path=/\r\n", "")
        });
        let response = execute(
            &state,
            crate::cookies::CookieScope::Workspace(workspace.id.clone()),
            request(&base, "/login", "GET", vec![]),
        )
        .await;
        server.join().unwrap();
        assert!(response.cookie_jar.expect("report").persisted);

        // A brand-new state (the CLI in another process) reads the same file.
        let fresh = test_state(root.clone());
        let (records, warning) = crate::cookies::load_records(
            &fresh,
            &crate::cookies::CookieScope::Workspace(workspace.id),
            chrono::Utc::now(),
        );
        assert!(warning.is_none());
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].name, "sid");
        assert_eq!(records[0].value, "9");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn manual_cookie_header_disables_the_jar() {
        let (base, server) = start_server(1, |request| respond("200 OK", "", request));
        let state = AppState::new();
        let response = execute(
            &state,
            crate::cookies::CookieScope::Ephemeral,
            request(
                &base,
                "/only",
                "GET",
                vec![KeyValue {
                    key: "Cookie".into(),
                    value: "manual=1".into(),
                    enabled: true,
                    description: None,
                }],
            ),
        )
        .await;
        server.join().unwrap();

        assert!(response
            .body_text
            .unwrap_or_default()
            .to_lowercase()
            .contains("cookie: manual=1"));
        let report = response.cookie_jar.expect("jar report");
        assert_eq!(report.scope, "off");
        assert!(report.writes.is_empty());
    }

    #[tokio::test]
    async fn disabled_jar_neither_sends_nor_records() {
        let (base, server) = start_server(1, |request| {
            respond(
                "200 OK",
                "Set-Cookie: sid=1; Path=/\r\n",
                request,
            )
        });
        let state = AppState::new();
        let mut input = request(&base, "/login", "GET", vec![]);
        input.use_cookie_jar = false;
        let response = execute(&state, crate::cookies::CookieScope::Ephemeral, input).await;
        server.join().unwrap();

        assert!(!response
            .body_text
            .unwrap_or_default()
            .to_lowercase()
            .contains("cookie:"));
        let report = response.cookie_jar.expect("jar report");
        assert_eq!(report.scope, "off");
        assert!(report.writes.is_empty());
    }
}

/* ------------------------------------------------------------------ */
/* Public API QA matrix (network, opt-in)                              */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod public_api_qa {
    use super::execute;
    use crate::models::{FormField, HttpResponse, KeyValue, SendRequestInput, WireBody};
    use crate::state::AppState;
    use base64::Engine as _;

    fn header(key: &str, value: &str) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: value.into(),
            enabled: true,
            description: None,
        }
    }

    fn input(method: &str, url: &str) -> SendRequestInput {
        SendRequestInput {
            request_id: format!("qa-{}-{}", method, url.len()),
            method: method.into(),
            url: url.into(),
            headers: vec![],
            body: WireBody {
                kind: "none".into(),
                raw: None,
                form: vec![],
                file_path: None,
                file_name: None,
            },
            timeout_ms: 20_000,
            follow_redirects: true,
            max_redirects: 10,
            verify_tls: true,
            use_cookie_jar: true,
        }
    }

    fn json_input(method: &str, url: &str, raw: &str) -> SendRequestInput {
        let mut request = input(method, url);
        request.body = WireBody {
            kind: "json".into(),
            raw: Some(raw.into()),
            form: vec![],
            file_path: None,
            file_name: None,
        };
        request.headers.push(header("Content-Type", "application/json"));
        request
    }

    async fn run(state: &AppState, name: &str, request: SendRequestInput) -> HttpResponse {
        let response = execute(state, crate::cookies::CookieScope::Ephemeral, request).await;
        let note = response
            .error
            .as_ref()
            .map(|error| format!("{}: {}", error.kind, error.message))
            .unwrap_or_else(|| response.http_version.clone());
        println!(
            "{:<30} {:>3}  {:>7}ms  {:>9}B  {}",
            name, response.status, response.time_ms, response.size, note
        );
        response
    }

    fn check(failures: &mut Vec<String>, name: &str, condition: bool, detail: &str) {
        if !condition {
            failures.push(format!("{name}: {detail}"));
        }
    }

    fn text(response: &HttpResponse) -> &str {
        response.body_text.as_deref().unwrap_or_default()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "network access: runs the public API QA matrix"]
    async fn public_api_matrix() {
        let state = AppState::new();
        let mut failures: Vec<String> = Vec::new();

        // JSONPlaceholder: CRUD + query + 404 + a large response.
        let response = run(
            &state,
            "JSONPlaceholder GET post",
            input("GET", "https://jsonplaceholder.typicode.com/posts/1"),
        )
        .await;
        check(&mut failures, "json get status", response.status == 200, "expected 200");
        check(&mut failures, "json get body", text(&response).contains("\"id\": 1"), "missing id");
        check(&mut failures, "json get http version", !response.http_version.is_empty(), "empty version");

        let response = run(
            &state,
            "JSONPlaceholder query list",
            input("GET", "https://jsonplaceholder.typicode.com/comments?postId=1"),
        )
        .await;
        check(&mut failures, "json query status", response.status == 200, "expected 200");
        check(&mut failures, "json query body", text(&response).trim_start().starts_with('['), "expected array");

        let response = run(
            &state,
            "JSONPlaceholder POST",
            json_input(
                "POST",
                "https://jsonplaceholder.typicode.com/posts",
                "{\"title\":\"Yame QA\",\"body\":\"case\",\"userId\":1}",
            ),
        )
        .await;
        check(&mut failures, "json post status", response.status == 201, "expected 201");
        check(&mut failures, "json post body", text(&response).contains("Yame QA"), "missing title");

        let response = run(
            &state,
            "JSONPlaceholder PUT",
            json_input(
                "PUT",
                "https://jsonplaceholder.typicode.com/posts/1",
                "{\"id\":1,\"title\":\"Updated\",\"body\":\"case\",\"userId\":1}",
            ),
        )
        .await;
        check(&mut failures, "json put status", response.status == 200, "expected 200");
        check(&mut failures, "json put body", text(&response).contains("Updated"), "missing update");

        let response = run(
            &state,
            "JSONPlaceholder PATCH",
            json_input(
                "PATCH",
                "https://jsonplaceholder.typicode.com/posts/1",
                "{\"title\":\"Patched\"}",
            ),
        )
        .await;
        check(&mut failures, "json patch status", response.status == 200, "expected 200");

        let response = run(
            &state,
            "JSONPlaceholder DELETE",
            input("DELETE", "https://jsonplaceholder.typicode.com/posts/1"),
        )
        .await;
        check(&mut failures, "json delete status", response.status == 200, "expected 200");

        let response = run(
            &state,
            "JSONPlaceholder 404",
            input("GET", "https://jsonplaceholder.typicode.com/posts/999999"),
        )
        .await;
        check(&mut failures, "json 404 status", response.status == 404, "expected 404");
        check(&mut failures, "json 404 no transport error", response.error.is_none(), "transport error");

        let response = run(
            &state,
            "JSONPlaceholder large list",
            input("GET", "https://jsonplaceholder.typicode.com/photos"),
        )
        .await;
        check(&mut failures, "json large status", response.status == 200, "expected 200");
        check(&mut failures, "json large size", response.size > 100_000, "response below 100 KB");
        check(&mut failures, "json large not truncated", !response.truncated, "unexpected truncation");

        // httpbin: headers, forms, auth, redirects, compression, binaries.
        let mut query = input("GET", "https://httpbin.org/get?search=yame&limit=5");
        query.headers.push(header("X-Yame-Test", "qa-matrix"));
        let response = run(&state, "httpbin query + header", query).await;
        check(&mut failures, "httpbin query status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin query args", text(&response).contains("\"search\": \"yame\""), "missing arg");
        check(&mut failures, "httpbin query header", text(&response).contains("X-Yame-Test"), "missing header");

        let mut form = input("POST", "https://httpbin.org/post");
        form.body = WireBody {
            kind: "x-www-form-urlencoded".into(),
            raw: None,
            form: vec![
                FormField { key: "name".into(), value: "Ada".into(), enabled: true, field_type: "text".into(), file_path: None, file_name: None },
                FormField { key: "role".into(), value: "engineer".into(), enabled: true, field_type: "text".into(), file_path: None, file_name: None },
            ],
            file_path: None,
            file_name: None,
        };
        let response = run(&state, "httpbin urlencoded form", form).await;
        check(&mut failures, "httpbin form status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin form value", text(&response).contains("\"name\": \"Ada\""), "missing form field");

        let temp_dir = std::env::temp_dir().join(format!("yame-qa-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&temp_dir);
        let file_path = temp_dir.join("yame-qa.txt");
        std::fs::write(&file_path, b"Yame multipart QA").unwrap();
        let mut multipart = input("POST", "https://httpbin.org/post");
        multipart.body = WireBody {
            kind: "form-data".into(),
            raw: None,
            form: vec![
                FormField { key: "note".into(), value: "hello".into(), enabled: true, field_type: "text".into(), file_path: None, file_name: None },
                FormField {
                    key: "upload".into(),
                    value: "".into(),
                    enabled: true,
                    field_type: "file".into(),
                    file_path: Some(file_path.to_string_lossy().into_owned()),
                    file_name: Some("yame-qa.txt".into()),
                },
            ],
            file_path: None,
            file_name: None,
        };
        let response = run(&state, "httpbin multipart file", multipart).await;
        check(&mut failures, "httpbin multipart status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin multipart file", text(&response).contains("Yame multipart QA"), "missing file content");
        let _ = std::fs::remove_dir_all(&temp_dir);

        let mut bearer = input("GET", "https://httpbin.org/bearer");
        bearer.headers.push(header("Authorization", "Bearer yame-qa-token"));
        let response = run(&state, "httpbin bearer auth", bearer).await;
        check(&mut failures, "httpbin bearer status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin bearer token", text(&response).contains("yame-qa-token"), "missing token");

        let credentials = base64::engine::general_purpose::STANDARD.encode("ada:secret");
        let mut basic = input("GET", "https://httpbin.org/basic-auth/ada/secret");
        basic.headers.push(header("Authorization", &format!("Basic {credentials}")));
        let response = run(&state, "httpbin basic auth", basic).await;
        check(&mut failures, "httpbin basic status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin basic user", text(&response).contains("\"user\": \"ada\""), "missing user");

        let response = run(
            &state,
            "httpbin redirect follow",
            input("GET", "https://httpbin.org/redirect/2"),
        )
        .await;
        check(&mut failures, "httpbin redirect status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin redirect final url", response.final_url.contains("/get"), "wrong final url");

        let mut no_follow = input("GET", "https://httpbin.org/redirect/1");
        no_follow.follow_redirects = false;
        let response = run(&state, "httpbin redirect no-follow", no_follow).await;
        check(&mut failures, "httpbin no-follow status", response.status == 302, "expected 302");
        check(
            &mut failures,
            "httpbin no-follow location",
            response.headers.iter().any(|(key, _)| key.eq_ignore_ascii_case("location")),
            "missing location header",
        );

        let response = run(&state, "httpbin gzip", input("GET", "https://httpbin.org/gzip")).await;
        check(&mut failures, "httpbin gzip status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin gzip decoded", text(&response).contains("\"gzipped\": true"), "not decoded");

        let response = run(&state, "httpbin deflate", input("GET", "https://httpbin.org/deflate")).await;
        check(&mut failures, "httpbin deflate status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin deflate decoded", text(&response).contains("\"deflated\": true"), "not decoded");

        let response = run(&state, "httpbin image", input("GET", "https://httpbin.org/image/png")).await;
        check(&mut failures, "httpbin image status", response.status == 200, "expected 200");
        check(
            &mut failures,
            "httpbin image content type",
            response.content_type.as_deref().unwrap_or_default().starts_with("image/png"),
            "not image/png",
        );
        check(&mut failures, "httpbin image base64", response.body_base64.is_some(), "missing base64 body");

        let mut cookie = input("GET", "https://httpbin.org/cookies/set?session=yame&theme=dark");
        cookie.follow_redirects = false;
        let response = run(&state, "httpbin set-cookie", cookie).await;
        check(&mut failures, "httpbin cookie status", response.status == 302, "expected 302");
        check(
            &mut failures,
            "httpbin cookie capture",
            response.cookies.iter().any(|value| value.contains("session=yame")),
            "missing session cookie",
        );

        let response = run(&state, "httpbin utf8", input("GET", "https://httpbin.org/encoding/utf8")).await;
        check(&mut failures, "httpbin utf8 status", response.status == 200, "expected 200");
        check(&mut failures, "httpbin utf8 body", text(&response).contains("Unicode"), "missing Unicode content");

        // Timeout, DNS failure, and two more real public APIs.
        let mut timeout = input("GET", "https://httpbin.org/delay/3");
        timeout.timeout_ms = 1_200;
        let response = run(&state, "httpbin timeout", timeout).await;
        check(&mut failures, "timeout kind", response.error.as_ref().map(|e| e.kind.as_str()) == Some("timeout"), "expected timeout");

        let response = run(
            &state,
            "invalid host",
            input("GET", "https://yame-qa-does-not-exist.invalid/resource"),
        )
        .await;
        check(&mut failures, "invalid host network error", response.error.as_ref().map(|e| e.kind.as_str()) == Some("network"), "expected network error");

        let mut github = input("GET", "https://api.github.com/repos/tauri-apps/tauri");
        github.headers.push(header("Accept", "application/vnd.github+json"));
        github.headers.push(header("User-Agent", "Yame-QA"));
        let response = run(&state, "GitHub repository", github).await;
        check(&mut failures, "github status", response.status == 200, "expected 200");
        check(&mut failures, "github body", text(&response).contains("tauri-apps/tauri"), "missing repo");

        let response = run(
            &state,
            "Open-Meteo forecast",
            input(
                "GET",
                "https://api.open-meteo.com/v1/forecast?latitude=35.68&longitude=139.69&current=temperature_2m",
            ),
        )
        .await;
        check(&mut failures, "open-meteo status", response.status == 200, "expected 200");
        check(&mut failures, "open-meteo body", text(&response).contains("temperature_2m"), "missing temperature");

        println!("\n{} public API cases, {} failed", 24, failures.len());
        assert!(failures.is_empty(), "public API failures:\n{}", failures.join("\n"));
    }
}
