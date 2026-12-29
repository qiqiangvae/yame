//! OAuth 2.0 token acquisition, cache and automatic refresh.
//!
//! Token requests run in the Rust process (the webview cannot call arbitrary
//! token endpoints because of CORS). Access/refresh tokens are cached in
//! memory and persisted under reserved `oauth2:` sections in the workspace
//! `.secrets.yaml`, which is never tracked by Git.

use crate::models::{AuthConfig, OAuth2Config};
use crate::state::AppState;
use crate::storage;
use base64::Engine as _;
use ring::digest;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;
use url::Url;

const EXPIRY_SKEW_MS: u64 = 60_000;
const AUTHORIZE_TIMEOUT_SECS: u64 = 300;
const HTTP_TIMEOUT_SECS: u64 = 30;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct OAuthRequestInput {
    pub workspace_id: String,
    pub config: OAuth2Config,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub flow_id: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct OAuthToken {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub token_type: String,
    pub expires_at: Option<u64>,
    pub scope: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn token_cache() -> &'static Mutex<HashMap<String, OAuthToken>> {
    static CACHE: OnceLock<Mutex<HashMap<String, OAuthToken>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_flows() -> &'static Mutex<HashMap<String, CancellationToken>> {
    static FLOWS: OnceLock<Mutex<HashMap<String, CancellationToken>>> = OnceLock::new();
    FLOWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn hex_text(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push_str(&format!("{byte:02x}"));
    }
    output
}

/// Cache key derived from the non-secret parts of the OAuth config, so the
/// same config reuses its token across requests and restarts.
fn token_cache_key(config: &OAuth2Config, username: &str) -> String {
    let canonical = format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        config.grant_type,
        config.token_url,
        config.authorization_url,
        config.client_id,
        config.scope,
        config.redirect_uri,
        config.redirect_port,
        config.client_auth,
        username,
    );
    let digest = digest::digest(&digest::SHA256, canonical.as_bytes());
    format!("oauth2:{}", hex_text(digest.as_ref()))
}

fn memory_key(state: &AppState, workspace_id: &str, section: &str) -> String {
    format!("{}\n{workspace_id}\n{section}", state.root.display())
}

fn token_to_map(token: &OAuthToken) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    map.insert("accessToken".into(), token.access_token.clone());
    if let Some(refresh) = &token.refresh_token {
        if !refresh.is_empty() {
            map.insert("refreshToken".into(), refresh.clone());
        }
    }
    let token_type = if token.token_type.trim().is_empty() {
        "Bearer"
    } else {
        token.token_type.trim()
    };
    map.insert("tokenType".into(), token_type.to_string());
    if let Some(expires_at) = token.expires_at {
        map.insert("expiresAt".into(), expires_at.to_string());
    }
    if let Some(scope) = &token.scope {
        if !scope.is_empty() {
            map.insert("scope".into(), scope.clone());
        }
    }
    map
}

fn token_from_map(map: &BTreeMap<String, String>) -> Option<OAuthToken> {
    let access_token = map.get("accessToken").cloned().unwrap_or_default();
    let refresh_token = map
        .get("refreshToken")
        .cloned()
        .filter(|value| !value.is_empty());
    if access_token.is_empty() && refresh_token.is_none() {
        return None;
    }
    Some(OAuthToken {
        access_token,
        refresh_token,
        token_type: map
            .get("tokenType")
            .filter(|value| !value.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| "Bearer".into()),
        expires_at: map.get("expiresAt").and_then(|value| value.parse().ok()),
        scope: map.get("scope").cloned().filter(|value| !value.is_empty()),
    })
}

fn load_token(
    state: &AppState,
    workspace_id: &str,
    config: &OAuth2Config,
    username: &str,
) -> Result<Option<OAuthToken>, String> {
    let section = token_cache_key(config, username);
    let key = memory_key(state, workspace_id, &section);
    if let Ok(cache) = token_cache().lock() {
        if let Some(token) = cache.get(&key) {
            return Ok(Some(token.clone()));
        }
    }
    let ws_dir = storage::workspace_dir(state, workspace_id)?;
    let Some(values) = storage::read_oauth_secret(&ws_dir, &section)? else {
        return Ok(None);
    };
    let Some(token) = token_from_map(&values) else {
        return Ok(None);
    };
    if let Ok(mut cache) = token_cache().lock() {
        cache.insert(key, token.clone());
    }
    Ok(Some(token))
}

fn save_token(
    state: &AppState,
    workspace_id: &str,
    config: &OAuth2Config,
    username: &str,
    token: &OAuthToken,
) -> Result<(), String> {
    let section = token_cache_key(config, username);
    let key = memory_key(state, workspace_id, &section);
    if let Ok(mut cache) = token_cache().lock() {
        cache.insert(key, token.clone());
    }
    let values = token_to_map(token);
    storage::with_oauth_secret(state, workspace_id, &section, move |section| {
        section.extend(values);
        true
    })
}

/// Drops a token the endpoint refused, from memory and `.secrets.yaml`, so
/// the next call does not retry a dead refresh token.
fn clear_token(
    state: &AppState,
    workspace_id: &str,
    config: &OAuth2Config,
    username: &str,
) -> Result<(), String> {
    let section = token_cache_key(config, username);
    let key = memory_key(state, workspace_id, &section);
    if let Ok(mut cache) = token_cache().lock() {
        cache.remove(&key);
    }
    storage::with_oauth_secret(state, workspace_id, &section, |_| false)
}

fn needs_refresh(token: &OAuthToken, now: u64) -> bool {
    token.access_token.is_empty()
        || token
            .expires_at
            .is_some_and(|expires_at| expires_at <= now.saturating_add(EXPIRY_SKEW_MS))
}

pub fn token_status(
    state: &AppState,
    input: OAuthRequestInput,
) -> Result<Option<OAuthToken>, String> {
    let config = input.config.clone().normalized();
    load_token(state, &input.workspace_id, &config, &input.username)
}

pub fn cancel(flow_id: &str) {
    if let Ok(flows) = active_flows().lock() {
        if let Some(token) = flows.get(flow_id) {
            token.cancel();
        }
    }
}

fn remove_flow(flow_id: &str) {
    if let Ok(mut flows) = active_flows().lock() {
        flows.remove(flow_id);
    }
}

fn validate_http_url(raw: &str, label: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("OAuth {label} is required"));
    }
    let url = Url::parse(trimmed).map_err(|error| format!("Invalid OAuth {label}: {error}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(format!("OAuth {label} must start with http:// or https://"));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(format!("Invalid OAuth {label}: missing host"));
    }
    Ok(url)
}

fn validate_oauth_fields(config: &OAuth2Config) -> Result<(), String> {
    if config.client_id.trim().is_empty() {
        return Err("OAuth client ID is required".into());
    }
    Ok(())
}

fn form_encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

#[derive(Debug)]
struct TokenPayload {
    access_token: String,
    refresh_token: Option<String>,
    token_type: String,
    expires_at: Option<u64>,
    scope: Option<String>,
}

/// A failed token endpoint call. `rejected` means the endpoint refused the
/// grant itself (4xx other than 429, or an `error` field in the body) —
/// retrying with the same refresh token is pointless and the stored token is
/// dropped. Transport failures, 5xx and malformed responses stay `false`, so
/// the cached token survives a transient outage.
#[derive(Debug)]
struct OAuthFailure {
    message: String,
    rejected: bool,
}

impl OAuthFailure {
    fn transient(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: false,
        }
    }

    fn rejected(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: true,
        }
    }
}

fn json_u64(value: &serde_json::Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_f64().filter(|n| *n >= 0.0).map(|n| n as u64))
        .or_else(|| value.as_str().and_then(|text| text.trim().parse().ok()))
}

/// Response field lookup: an empty configured path means the standard
/// top-level key, otherwise a JSON Path into the response.
fn path_value<'a>(
    value: &'a serde_json::Value,
    path: &str,
    default_key: &str,
) -> Option<&'a serde_json::Value> {
    if path.trim().is_empty() {
        value.get(default_key)
    } else {
        crate::jsonpath::query(value, path.trim()).into_iter().next()
    }
}

fn string_field(value: &serde_json::Value, path: &str, default_key: &str) -> Option<String> {
    path_value(value, path, default_key)
        .map(crate::jsonpath::stringify)
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn field_label(path: &str, default_key: &str) -> String {
    if path.trim().is_empty() {
        default_key.to_string()
    } else {
        path.trim().to_string()
    }
}

fn truncate(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut output: String = text.chars().take(limit).collect();
    output.push('…');
    output
}

fn format_oauth_error(
    label: &str,
    status: u16,
    code: Option<&str>,
    description: Option<&str>,
    body: &str,
) -> String {
    let mut message = format!("OAuth {label} failed: HTTP {status}");
    if let Some(code) = code.map(str::trim).filter(|code| !code.is_empty()) {
        message.push(' ');
        message.push_str(code);
    }
    if let Some(description) = description
        .map(str::trim)
        .filter(|description| !description.is_empty())
    {
        message.push_str(" — ");
        message.push_str(description);
    } else if code.is_none() {
        let snippet = truncate(body.trim(), 240);
        if !snippet.is_empty() {
            message.push_str(" — ");
            message.push_str(&snippet);
        }
    }
    message
}

/// Appends a trimmed body snippet so a 2xx payload without the configured
/// token field still shows what the endpoint actually answered.
fn with_body(message: String, body: &str) -> String {
    let snippet = truncate(body.trim(), 240);
    if snippet.is_empty() {
        message
    } else {
        format!("{message} — {snippet}")
    }
}

async fn request_token(
    config: &OAuth2Config,
    grant_type: &str,
    extras: &[(&str, &str)],
    label: &str,
) -> Result<TokenPayload, OAuthFailure> {
    validate_oauth_fields(config).map_err(OAuthFailure::transient)?;
    let token_url = validate_http_url(&config.token_url, "Token URL")
        .map_err(OAuthFailure::transient)?;
    let use_basic = config.client_auth == "client_secret_basic";

    let body = {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", grant_type);
        for (key, value) in extras {
            if !value.is_empty() {
                form.append_pair(key, value);
            }
        }
        if !use_basic {
            form.append_pair("client_id", config.client_id.trim());
            if !config.client_secret.is_empty() {
                form.append_pair("client_secret", &config.client_secret);
            }
        }
        form.finish()
    };

    let client = crate::proxy::configure(reqwest::Client::builder())
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| {
            OAuthFailure::transient(format!("Could not initialize OAuth HTTP client: {error}"))
        })?;
    let mut builder = client
        .post(token_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        );
    if use_basic {
        let credentials = format!(
            "{}:{}",
            form_encode(config.client_id.trim()),
            form_encode(&config.client_secret)
        );
        let encoded = base64::engine::general_purpose::STANDARD.encode(credentials);
        builder = builder.header(reqwest::header::AUTHORIZATION, format!("Basic {encoded}"));
    }

    let response = builder
        .body(body)
        .send()
        .await
        .map_err(|error| {
            OAuthFailure::transient(format!("OAuth {label} request failed: {error}"))
        })?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| {
            OAuthFailure::transient(format!("Could not read OAuth {label} response: {error}"))
        })?;
    let value: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
    let error_code = value
        .get("error")
        .and_then(serde_json::Value::as_str)
        .filter(|code| !code.trim().is_empty());
    if !status.is_success() || error_code.is_some() {
        let description = value
            .get("error_description")
            .and_then(serde_json::Value::as_str);
        let message = format_oauth_error(
            label,
            status.as_u16(),
            error_code,
            description,
            &text,
        );
        let rejected = error_code.is_some()
            || (status.is_client_error() && status.as_u16() != 429);
        return Err(if rejected {
            OAuthFailure::rejected(message)
        } else {
            OAuthFailure::transient(message)
        });
    }

    parse_token_payload(&value, config, status.as_u16(), label).map_err(|message| {
        // A 2xx JSON body without the configured token path is a business
        // error — many gateways answer `{"code":401,"message":"..."}` with
        // HTTP 200. Show the body and treat it as a rejection so the token is
        // cleared and client_credentials can fall back. A non-JSON body (HTML
        // error page, empty response) stays transient.
        let message = with_body(message, &text);
        if value.is_object() {
            OAuthFailure::rejected(message)
        } else {
            OAuthFailure::transient(message)
        }
    })
}

fn parse_token_payload(
    value: &serde_json::Value,
    config: &OAuth2Config,
    status: u16,
    label: &str,
) -> Result<TokenPayload, String> {
    let access_token = string_field(value, &config.access_token_path, "access_token")
        .ok_or_else(|| {
            format!(
                "OAuth {label} response did not include {} (HTTP {status})",
                field_label(&config.access_token_path, "access_token")
            )
        })?;
    let refresh_token = string_field(value, &config.refresh_token_path, "refresh_token");
    let token_type = string_field(value, &config.token_type_path, "token_type")
        .unwrap_or_else(|| "Bearer".into());
    let expires_at = path_value(value, &config.expires_in_path, "expires_in")
        .and_then(json_u64)
        .map(|seconds| now_ms().saturating_add(seconds.saturating_mul(1000)));
    let scope = value
        .get("scope")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|scope| !scope.is_empty())
        .map(str::to_string);
    Ok(TokenPayload {
        access_token,
        refresh_token,
        token_type,
        expires_at,
        scope,
    })
}

fn token_from_payload(
    payload: TokenPayload,
    config: &OAuth2Config,
    previous_refresh_token: Option<String>,
) -> OAuthToken {
    OAuthToken {
        access_token: payload.access_token,
        refresh_token: payload.refresh_token.or(previous_refresh_token),
        token_type: payload.token_type,
        expires_at: payload.expires_at,
        scope: payload.scope.or_else(|| {
            let scope = config.scope.trim();
            (!scope.is_empty()).then(|| scope.to_string())
        }),
    }
}

fn cached_refresh_token(state: &AppState, input: &OAuthRequestInput, config: &OAuth2Config) -> Option<String> {
    if let Some(token) = input
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        return Some(token.to_string());
    }
    load_token(state, &input.workspace_id, config, &input.username)
        .ok()
        .flatten()
        .and_then(|token| token.refresh_token)
        .filter(|token| !token.is_empty())
}

async fn fetch_refresh(
    state: &AppState,
    input: &OAuthRequestInput,
    config: &OAuth2Config,
    refresh_token: &str,
    label: &str,
) -> Result<OAuthToken, OAuthFailure> {
    let payload = request_token(
        config,
        "refresh_token",
        &[
            ("refresh_token", refresh_token),
            ("scope", config.scope.as_str()),
        ],
        label,
    )
    .await?;
    let token = token_from_payload(payload, config, Some(refresh_token.to_string()));
    save_token(
        state,
        &input.workspace_id,
        config,
        &input.username,
        &token,
    )
    .map_err(OAuthFailure::transient)?;
    Ok(token)
}

async fn fetch_client_credentials(
    state: &AppState,
    input: &OAuthRequestInput,
    config: &OAuth2Config,
) -> Result<OAuthToken, OAuthFailure> {
    let payload = request_token(
        config,
        "client_credentials",
        &[("scope", config.scope.as_str())],
        "token exchange",
    )
    .await?;
    let token = token_from_payload(payload, config, None);
    save_token(
        state,
        &input.workspace_id,
        config,
        &input.username,
        &token,
    )
    .map_err(OAuthFailure::transient)?;
    Ok(token)
}

async fn fetch_password(
    state: &AppState,
    input: &OAuthRequestInput,
    config: &OAuth2Config,
) -> Result<OAuthToken, OAuthFailure> {
    if input.username.trim().is_empty() || input.password.is_empty() {
        return Err(OAuthFailure::transient(
            "OAuth username and password are required for the password grant",
        ));
    }
    let payload = request_token(
        config,
        "password",
        &[
            ("username", input.username.trim()),
            ("password", input.password.as_str()),
            ("scope", config.scope.as_str()),
        ],
        "token exchange",
    )
    .await?;
    let token = token_from_payload(payload, config, None);
    save_token(
        state,
        &input.workspace_id,
        config,
        &input.username,
        &token,
    )
    .map_err(OAuthFailure::transient)?;
    Ok(token)
}

pub async fn exchange(state: &AppState, input: OAuthRequestInput) -> Result<OAuthToken, String> {
    let config = input.config.clone().normalized();
    match config.grant_type.as_str() {
        "client_credentials" => fetch_client_credentials(state, &input, &config)
            .await
            .map_err(|error| error.message),
        "password" => fetch_password(state, &input, &config)
            .await
            .map_err(|error| error.message),
        "refresh_token" => {
            let refresh_token = cached_refresh_token(state, &input, &config).ok_or_else(|| {
                "No refresh token available. Authorize first or provide a refresh token.".to_string()
            })?;
            fetch_refresh(state, &input, &config, &refresh_token, "refresh")
                .await
                .map_err(|error| error.message)
        }
        "authorization_code" => {
            Err("Authorization Code grant uses the browser authorization flow".into())
        }
        other => Err(format!("Unsupported OAuth grant type: {other}")),
    }
}

pub async fn refresh(state: &AppState, input: OAuthRequestInput) -> Result<OAuthToken, String> {
    let config = input.config.clone().normalized();
    let refresh_token = cached_refresh_token(state, &input, &config)
        .ok_or_else(|| "No refresh token available. Fetch a new token first.".to_string())?;
    fetch_refresh(state, &input, &config, &refresh_token, "refresh")
        .await
        .map_err(|error| error.message)
}

/// Resolves an auth config's OAuth fields with the same variables as the wire
/// builder and returns a valid access token, refreshing it when needed.
/// Resolves an auth config's OAuth fields and credentials with the same
/// variables the wire builder uses.
fn interpolate_config(
    oauth: &OAuth2Config,
    variables: &HashMap<String, String>,
) -> OAuth2Config {
    let mut missing = Vec::new();
    OAuth2Config {
        grant_type: oauth.grant_type.clone(),
        token_url: crate::wire::interpolate(&oauth.token_url, variables, &mut missing),
        authorization_url: crate::wire::interpolate(
            &oauth.authorization_url,
            variables,
            &mut missing,
        ),
        client_id: crate::wire::interpolate(&oauth.client_id, variables, &mut missing),
        client_secret: crate::wire::interpolate(&oauth.client_secret, variables, &mut missing),
        scope: crate::wire::interpolate(&oauth.scope, variables, &mut missing),
        redirect_uri: crate::wire::interpolate(&oauth.redirect_uri, variables, &mut missing),
        redirect_port: oauth.redirect_port,
        client_auth: oauth.client_auth.clone(),
        access_token_path: oauth.access_token_path.clone(),
        refresh_token_path: oauth.refresh_token_path.clone(),
        token_type_path: oauth.token_type_path.clone(),
        expires_in_path: oauth.expires_in_path.clone(),
    }
    .normalized()
}

pub fn request_input_for_auth(
    workspace_id: &str,
    auth: &AuthConfig,
    variables: &HashMap<String, String>,
) -> OAuthRequestInput {
    let mut missing = Vec::new();
    OAuthRequestInput {
        workspace_id: workspace_id.to_string(),
        config: interpolate_config(&auth.oauth2, variables),
        username: crate::wire::interpolate(&auth.username, variables, &mut missing),
        password: crate::wire::interpolate(&auth.password, variables, &mut missing),
        ..Default::default()
    }
}

/// Input for an `oauth` hook, which owns an OAuth2Config but no credentials.
pub fn request_input_for_hook(
    workspace_id: &str,
    oauth: &OAuth2Config,
    variables: &HashMap<String, String>,
) -> OAuthRequestInput {
    OAuthRequestInput {
        workspace_id: workspace_id.to_string(),
        config: interpolate_config(oauth, variables),
        ..Default::default()
    }
}

/// True when the cached token can be used as-is (same skew as `ensure_token`).
pub fn token_is_fresh(token: &OAuthToken) -> bool {
    !needs_refresh(token, now_ms())
}

/// The cached token when it can be used as-is. Reads the cache only — never
/// refreshes and never calls the token endpoint — so `--dry-run` can show the
/// `Authorization` a real send would reuse. `ensure_token` shares this check.
pub fn peek_cached_token(
    state: &AppState,
    input: &OAuthRequestInput,
) -> Result<Option<OAuthToken>, String> {
    let config = input.config.clone().normalized();
    let token = load_token(state, &input.workspace_id, &config, &input.username)?;
    Ok(token.filter(token_is_fresh))
}

pub async fn ensure_token_for_auth(
    state: &AppState,
    workspace_id: &str,
    auth: &AuthConfig,
    variables: &HashMap<String, String>,
) -> Result<Option<String>, String> {
    if auth.auth_type != "oauth2" {
        return Ok(None);
    }
    let input = request_input_for_auth(workspace_id, auth, variables);
    let token = ensure_token(state, input).await?;
    Ok(Some(token.access_token))
}

pub async fn ensure_token(state: &AppState, input: OAuthRequestInput) -> Result<OAuthToken, String> {
    let config = input.config.clone().normalized();
    if let Some(token) = peek_cached_token(state, &input)? {
        return Ok(token);
    }
    if let Some(refresh_token) = cached_refresh_token(state, &input, &config) {
        match fetch_refresh(state, &input, &config, &refresh_token, "refresh").await {
            Ok(token) => return Ok(token),
            Err(error) if !error.rejected => return Err(error.message),
            Err(error) => {
                // The token endpoint refused the refresh token: drop it first,
                // so no later call retries a dead token.
                match config.grant_type.as_str() {
                    "client_credentials" => {
                        clear_token(state, &input.workspace_id, &config, &input.username)?;
                        return match fetch_client_credentials(state, &input, &config).await {
                            Ok(token) => Ok(token),
                            Err(retry) => Err(format!(
                                "{}; re-acquiring a token with client_credentials also failed: {}",
                                error.message, retry.message
                            )),
                        };
                    }
                    "authorization_code" => {
                        clear_token(state, &input.workspace_id, &config, &input.username)?;
                        return Err(format!(
                            "{} The stored token was cleared; authorize again.",
                            error.message
                        ));
                    }
                    _ => return Err(error.message),
                }
            }
        }
    }
    match config.grant_type.as_str() {
        "client_credentials" => fetch_client_credentials(state, &input, &config)
            .await
            .map_err(|error| error.message),
        "password" => fetch_password(state, &input, &config)
            .await
            .map_err(|error| error.message),
        _ => Err(
            "OAuth token is missing or expired and no refresh token is available. Fetch a new token first."
                .into(),
        ),
    }
}

/* ------------------------------------------------------------------ */
/* authorization code + PKCE                                           */
/* ------------------------------------------------------------------ */

struct LoopbackRedirect {
    bind_host: String,
    port: u16,
    path: String,
    uri: String,
}

fn parse_loopback_redirect(
    redirect_uri: &str,
    fallback_port: u16,
) -> Result<LoopbackRedirect, String> {
    let uri = redirect_uri.trim().to_string();
    let parsed =
        Url::parse(&uri).map_err(|error| format!("Invalid OAuth redirect URI: {error}"))?;
    if parsed.scheme() != "http" {
        return Err(
            "OAuth redirect URI must use http://127.0.0.1:<port>/callback for Authorization Code"
                .into(),
        );
    }
    let host = parsed.host_str().unwrap_or("");
    if host != "127.0.0.1" && host != "localhost" {
        return Err(
            "OAuth redirect URI must point to a local loopback address (127.0.0.1 or localhost)"
                .into(),
        );
    }
    let explicit_port = parsed.port();
    let port = explicit_port.unwrap_or(fallback_port.max(1));
    let mut finalized = parsed.clone();
    if explicit_port.is_none() && port != 80 {
        let _ = finalized.set_port(Some(port));
    }
    let path = if parsed.path().is_empty() {
        "/".to_string()
    } else {
        parsed.path().to_string()
    };
    let uri = if explicit_port.is_some() {
        uri
    } else {
        finalized.to_string()
    };
    Ok(LoopbackRedirect {
        bind_host: if host == "localhost" {
            "127.0.0.1".into()
        } else {
            host.to_string()
        },
        port,
        path,
        uri,
    })
}

fn random_b64url(bytes: usize) -> Result<String, String> {
    let mut buffer = vec![0u8; bytes];
    SystemRandom::new()
        .fill(&mut buffer)
        .map_err(|_| "Could not generate secure random bytes for OAuth".to_string())?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buffer))
}

fn pkce_challenge(verifier: &str) -> String {
    let digest = digest::digest(&digest::SHA256, verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest.as_ref())
}

fn build_authorize_url(
    config: &OAuth2Config,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url = validate_http_url(&config.authorization_url, "authorization URL")?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", config.client_id.trim());
        query.append_pair("redirect_uri", redirect_uri);
        query.append_pair("state", state);
        query.append_pair("code_challenge", challenge);
        query.append_pair("code_challenge_method", "S256");
        let scope = config.scope.trim();
        if !scope.is_empty() {
            query.append_pair("scope", scope);
        }
    }
    Ok(url.to_string())
}

enum CallbackOutcome {
    Code(String),
    Error(String),
    Ignore,
}

fn parse_callback_request(
    request: &str,
    expected_path: &str,
    expected_state: &str,
) -> CallbackOutcome {
    let first_line = request.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" || target.is_empty() {
        return CallbackOutcome::Ignore;
    }
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return CallbackOutcome::Ignore;
    };
    if url.path() != expected_path {
        return CallbackOutcome::Ignore;
    }
    let mut code = None;
    let mut error = None;
    let mut description = None;
    let mut state = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "error" => error = Some(value.into_owned()),
            "error_description" => description = Some(value.into_owned()),
            "state" => state = Some(value.into_owned()),
            _ => {}
        }
    }
    if let Some(error) = error {
        if state
            .as_deref()
            .is_some_and(|state| state != expected_state)
        {
            return CallbackOutcome::Ignore;
        }
        let message = match description {
            Some(description) if !description.trim().is_empty() => {
                format!("OAuth authorization failed: {error} ({description})")
            }
            _ => format!("OAuth authorization failed: {error}"),
        };
        return CallbackOutcome::Error(message);
    }
    if state.as_deref() != Some(expected_state) {
        return CallbackOutcome::Ignore;
    }
    match code {
        Some(code) if !code.is_empty() => CallbackOutcome::Code(code),
        _ => CallbackOutcome::Ignore,
    }
}

async fn read_http_request(stream: &mut TcpStream) -> String {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk)).await;
        let Ok(Ok(count)) = read else {
            break;
        };
        if count == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..count]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= 16 * 1024 {
            break;
        }
    }
    String::from_utf8(buffer)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

async fn write_http_response(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn callback_page(title: &str, message: &str, ok: bool) -> String {
    let accent = if ok { "#7ee7a8" } else { "#ff9daa" };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title></head>\
<body style=\"margin:0;min-height:100vh;display:grid;place-items:center;background:#08080f;color:#f5f5fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif\">\
<div style=\"padding:28px 34px;border-radius:16px;background:rgba(20,20,36,.86);border:1px solid rgba(255,255,255,.1);max-width:440px;text-align:center\">\
<div style=\"font-size:20px;font-weight:650;color:{accent}\">{title}</div>\
<p style=\"margin:10px 0 0;font-size:13px;line-height:1.6;color:rgba(238,238,250,.7)\">{message}</p>\
</div></body></html>"
    )
}

async fn wait_for_callback(
    listener: TcpListener,
    expected_path: &str,
    expected_state: &str,
    cancel: CancellationToken,
) -> Result<String, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(AUTHORIZE_TIMEOUT_SECS);
    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                return Err("OAuth authorization cancelled".into());
            }
            _ = tokio::time::sleep_until(deadline) => {
                return Err("OAuth authorization timed out".into());
            }
            accepted = listener.accept() => {
                let (mut stream, _) = accepted
                    .map_err(|error| format!("OAuth callback server failed: {error}"))?;
                let request = read_http_request(&mut stream).await;
                match parse_callback_request(&request, expected_path, expected_state) {
                    CallbackOutcome::Code(code) => {
                        write_http_response(
                            &mut stream,
                            200,
                            "OK",
                            &callback_page(
                                "Authorization complete",
                                "You can close this tab and return to Yame.",
                                true,
                            ),
                        )
                        .await;
                        return Ok(code);
                    }
                    CallbackOutcome::Error(message) => {
                        write_http_response(
                            &mut stream,
                            200,
                            "OK",
                            &callback_page(
                                "Authorization failed",
                                &escape_html(&message),
                                false,
                            ),
                        )
                        .await;
                        return Err(message);
                    }
                    CallbackOutcome::Ignore => {
                        write_http_response(&mut stream, 404, "Not Found", "Not found").await;
                    }
                }
            }
        }
    }
}

pub async fn authorize(
    app: &tauri::AppHandle,
    state: &AppState,
    input: OAuthRequestInput,
) -> Result<OAuthToken, String> {
    let config = input.config.clone().normalized();
    validate_oauth_fields(&config)?;
    validate_http_url(&config.authorization_url, "authorization URL")?;
    validate_http_url(&config.token_url, "Token URL")?;
    let redirect = parse_loopback_redirect(&config.redirect_uri, config.redirect_port)?;
    let verifier = random_b64url(64)?;
    let challenge = pkce_challenge(&verifier);
    let state_value = random_b64url(24)?;
    let authorize_url = build_authorize_url(&config, &redirect.uri, &state_value, &challenge)?;

    let listener = TcpListener::bind((redirect.bind_host.as_str(), redirect.port))
        .await
        .map_err(|error| {
            format!(
                "Could not listen on {}:{} for OAuth callback: {error}",
                redirect.bind_host, redirect.port
            )
        })?;

    let flow_id = input
        .flow_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let cancel = CancellationToken::new();
    if let Ok(mut flows) = active_flows().lock() {
        flows.insert(flow_id.clone(), cancel.clone());
    }

    let open_result = {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(authorize_url, None::<&str>)
            .map_err(|error| format!("Could not open the system browser: {error}"))
    };
    if let Err(error) = open_result {
        remove_flow(&flow_id);
        return Err(error);
    }

    let code = wait_for_callback(listener, &redirect.path, &state_value, cancel).await;
    remove_flow(&flow_id);
    let code = code?;

    let payload = request_token(
        &config,
        "authorization_code",
        &[
            ("code", code.as_str()),
            ("redirect_uri", redirect.uri.as_str()),
            ("code_verifier", verifier.as_str()),
        ],
        "token exchange",
    )
    .await
    .map_err(|error| error.message)?;
    let token = token_from_payload(payload, &config, None);
    save_token(
        state,
        &input.workspace_id,
        &config,
        &input.username,
        &token,
    )?;
    Ok(token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::AppConfig;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[derive(Debug, Clone)]
    struct MockRequest {
        method: String,
        path: String,
        headers: HashMap<String, String>,
        body: String,
    }

    impl MockRequest {
        fn form(&self) -> HashMap<String, String> {
            url::form_urlencoded::parse(self.body.as_bytes())
                .into_owned()
                .collect()
        }
    }

    async fn read_mock_request(stream: &mut TcpStream) -> MockRequest {
        let mut data = Vec::new();
        let mut chunk = [0u8; 1024];
        let header_end;
        loop {
            let count = stream.read(&mut chunk).await.expect("read request");
            assert!(count > 0, "connection closed before headers");
            data.extend_from_slice(&chunk[..count]);
            if let Some(position) = data.windows(4).position(|window| window == b"\r\n\r\n") {
                header_end = position;
                break;
            }
        }
        let head = String::from_utf8_lossy(&data[..header_end]).into_owned();
        let content_length = head
            .lines()
            .find_map(|line| {
                let (key, value) = line.split_once(':')?;
                if key.trim().eq_ignore_ascii_case("content-length") {
                    value.trim().parse::<usize>().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);
        let body_start = header_end + 4;
        while data.len() < body_start + content_length {
            let count = stream.read(&mut chunk).await.expect("read body");
            if count == 0 {
                break;
            }
            data.extend_from_slice(&chunk[..count]);
        }
        let body_end = (body_start + content_length).min(data.len());
        let body = String::from_utf8_lossy(&data[body_start..body_end]).into_owned();
        let mut lines = head.lines();
        let request_line = lines.next().unwrap_or_default();
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or_default().to_string();
        let path = parts.next().unwrap_or_default().to_string();
        let headers = lines
            .filter_map(|line| line.split_once(':'))
            .map(|(key, value)| (key.trim().to_ascii_lowercase(), value.trim().to_string()))
            .collect();
        MockRequest {
            method,
            path,
            headers,
            body,
        }
    }

    async fn mock_token_server(
        responses: Vec<(u16, String)>,
    ) -> (String, Arc<Mutex<Vec<MockRequest>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let port = listener.local_addr().expect("addr").port();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let captured_clone = Arc::clone(&captured);
        tokio::spawn(async move {
            for (status, body) in responses {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let request = read_mock_request(&mut stream).await;
                captured_clone.lock().expect("lock").push(request);
                let response = format!(
                    "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    if (200..300).contains(&status) { "OK" } else { "Bad Request" },
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        (format!("http://127.0.0.1:{port}/oauth/token"), captured)
    }

    fn test_state() -> AppState {
        let root = std::env::temp_dir().join(format!("yame-oauth-test-{}", uuid::Uuid::new_v4()));
        AppState {
            root,
            config: Mutex::new(AppConfig::default()),
            cancels: Mutex::new(HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: Mutex::new(HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    fn test_workspace(state: &AppState) -> String {
        storage::create_workspace(state, "OAuth Test")
            .expect("create workspace")
            .id
    }

    #[test]
    fn token_payload_uses_standard_fields_by_default() {
        let config = base_config("http://unused");
        let value = serde_json::json!({
            "access_token": "tok",
            "refresh_token": "refresh",
            "token_type": "bearer",
            "expires_in": 3600,
        });
        let payload = parse_token_payload(&value, &config, 200, "test").expect("payload");
        assert_eq!(payload.access_token, "tok");
        assert_eq!(payload.refresh_token.as_deref(), Some("refresh"));
        assert_eq!(payload.token_type, "bearer");
        assert!(payload.expires_at.expect("expiry") > now_ms() + 3_000_000);
    }

    #[test]
    fn token_payload_honours_configured_paths_and_string_expiry() {
        let mut config = base_config("http://unused");
        config.access_token_path = "$.data.accessToken".into();
        config.refresh_token_path = "$.data.tokens.refreshToken".into();
        config.token_type_path = "$.data.tokenType".into();
        config.expires_in_path = "$.data.expiresIn".into();
        let value = serde_json::json!({
            "code": 0,
            "data": {
                "accessToken": "nested-token",
                "tokens": { "refreshToken": "nested-refresh" },
                "tokenType": "Bearer",
                "expiresIn": "7200",
            },
        });
        let payload = parse_token_payload(&value, &config, 200, "test").expect("payload");
        assert_eq!(payload.access_token, "nested-token");
        assert_eq!(payload.refresh_token.as_deref(), Some("nested-refresh"));
        assert_eq!(payload.token_type, "Bearer");
        let expires = payload.expires_at.expect("expiry");
        assert!(expires > now_ms() + 7_000_000, "expires too soon: {expires}");
        assert!(expires <= now_ms() + 7_300_000, "expires too far: {expires}");
    }

    #[test]
    fn token_payload_defaults_missing_optional_fields() {
        let config = base_config("http://unused");
        let value = serde_json::json!({ "access_token": "only-token" });
        let payload = parse_token_payload(&value, &config, 200, "test").expect("payload");
        assert_eq!(payload.token_type, "Bearer");
        assert!(payload.refresh_token.is_none());
        assert!(payload.expires_at.is_none());
    }

    #[test]
    fn token_payload_errors_name_the_configured_path() {
        let mut config = base_config("http://unused");
        config.access_token_path = "$.data.accessToken".into();
        let error = parse_token_payload(
            &serde_json::json!({ "data": {} }),
            &config,
            200,
            "token exchange",
        )
        .expect_err("missing access token");
        assert!(error.contains("$.data.accessToken"), "{error}");
    }

    fn base_config(token_url: &str) -> OAuth2Config {
        OAuth2Config {
            grant_type: "client_credentials".into(),
            token_url: token_url.into(),
            client_id: "client-1".into(),
            client_secret: "s3cret".into(),
            scope: "orders:read".into(),
            ..Default::default()
        }
    }

    fn input(workspace_id: &str, config: OAuth2Config) -> OAuthRequestInput {
        OAuthRequestInput {
            workspace_id: workspace_id.into(),
            config,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn client_credentials_posts_secret_and_persists_token() {
        let (url, captured) = mock_token_server(vec![(
            200,
            r#"{"access_token":"access-1","refresh_token":"refresh-1","token_type":"Bearer","expires_in":3600,"scope":"orders:read"}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let config = base_config(&url);

        let token = exchange(&state, input(&workspace_id, config.clone()))
            .await
            .expect("exchange");
        assert_eq!(token.access_token, "access-1");
        assert_eq!(token.refresh_token.as_deref(), Some("refresh-1"));
        assert_eq!(token.token_type, "Bearer");
        assert_eq!(token.scope.as_deref(), Some("orders:read"));
        assert!(token.expires_at.expect("expires_at") > now_ms() + 3_000_000);

        let requests = captured.lock().expect("lock").clone();
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/oauth/token");
        assert!(request
            .headers
            .get("content-type")
            .is_some_and(|value| value.starts_with("application/x-www-form-urlencoded")));
        let form = request.form();
        assert_eq!(form.get("grant_type").map(String::as_str), Some("client_credentials"));
        assert_eq!(form.get("client_id").map(String::as_str), Some("client-1"));
        assert_eq!(form.get("client_secret").map(String::as_str), Some("s3cret"));
        assert_eq!(form.get("scope").map(String::as_str), Some("orders:read"));

        let secrets_path = storage::workspace_dir(&state, &workspace_id)
            .expect("workspace dir")
            .join(".secrets.yaml");
        let secrets = std::fs::read_to_string(&secrets_path).expect("secrets file");
        assert!(secrets.contains("accessToken: access-1"));
        assert!(secrets.contains("refreshToken: refresh-1"));
        assert!(secrets.contains("oauth2:"));
        let workspace_yaml = std::fs::read_to_string(
            storage::workspace_dir(&state, &workspace_id)
                .expect("dir")
                .join("workspace.yaml"),
        )
        .expect("workspace yaml");
        assert!(!workspace_yaml.contains("access-1"));

        let status = token_status(&state, input(&workspace_id, config))
            .expect("status")
            .expect("cached token");
        assert_eq!(status.access_token, "access-1");
    }

    #[tokio::test]
    async fn client_secret_basic_sends_basic_authorization_header() {
        let (url, captured) = mock_token_server(vec![(
            200,
            r#"{"access_token":"basic-token","token_type":"Bearer","expires_in":600}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.client_id = "client id".into();
        config.client_secret = "s e c+".into();
        config.client_auth = "client_secret_basic".into();

        exchange(&state, input(&workspace_id, config)).await.expect("exchange");

        let request = captured.lock().expect("lock")[0].clone();
        let expected_credentials = format!(
            "{}:{}",
            url::form_urlencoded::byte_serialize(b"client id").collect::<String>(),
            url::form_urlencoded::byte_serialize(b"s e c+").collect::<String>()
        );
        let expected = format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(expected_credentials)
        );
        assert_eq!(request.headers.get("authorization").map(String::as_str), Some(expected.as_str()));
        let form = request.form();
        assert!(!form.contains_key("client_id"));
        assert!(!form.contains_key("client_secret"));
        assert_eq!(form.get("grant_type").map(String::as_str), Some("client_credentials"));
    }

    #[tokio::test]
    async fn refresh_keeps_previous_refresh_token_and_reports_invalid_grant() {
        let (url, captured) = mock_token_server(vec![(
            200,
            r#"{"access_token":"fresh-access","token_type":"Bearer","expires_in":3600}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.grant_type = "authorization_code".into();
        save_token(
            &state,
            &workspace_id,
            &config,
            "",
            &OAuthToken {
                access_token: "old-access".into(),
                refresh_token: Some("refresh-keep".into()),
                token_type: "Bearer".into(),
                expires_at: Some(now_ms().saturating_sub(5_000)),
                scope: None,
            },
        )
        .expect("seed token");

        let token = refresh(&state, input(&workspace_id, config.clone()))
            .await
            .expect("refresh");
        assert_eq!(token.access_token, "fresh-access");
        assert_eq!(token.refresh_token.as_deref(), Some("refresh-keep"));
        let request = captured.lock().expect("lock")[0].clone();
        let form = request.form();
        assert_eq!(form.get("grant_type").map(String::as_str), Some("refresh_token"));
        assert_eq!(form.get("refresh_token").map(String::as_str), Some("refresh-keep"));

        let (error_url, _) = mock_token_server(vec![(
            400,
            r#"{"error":"invalid_grant","error_description":"refresh token expired"}"#.into(),
        )])
        .await;
        let mut failing = config;
        failing.token_url = error_url;
        save_token(
            &state,
            &workspace_id,
            &failing,
            "",
            &OAuthToken {
                access_token: "stale".into(),
                refresh_token: Some("refresh-bad".into()),
                token_type: "Bearer".into(),
                expires_at: Some(now_ms().saturating_sub(5_000)),
                scope: None,
            },
        )
        .expect("seed token");
        let error = refresh(&state, input(&workspace_id, failing))
            .await
            .expect_err("refresh should fail");
        assert!(error.contains("HTTP 400"), "{error}");
        assert!(error.contains("invalid_grant"), "{error}");
        assert!(error.contains("refresh token expired"), "{error}");
        assert!(error.starts_with("OAuth refresh failed:"), "{error}");
    }

    #[tokio::test]
    async fn ensure_token_refreshes_when_near_expiry() {
        let (url, captured) = mock_token_server(vec![(
            200,
            r#"{"access_token":"renewed-access","token_type":"Bearer","expires_in":3600}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.grant_type = "authorization_code".into();
        let mut seed = OAuthToken {
            access_token: "almost-expired".into(),
            refresh_token: Some("refresh-auto".into()),
            token_type: "Bearer".into(),
            expires_at: Some(now_ms() + 30_000),
            scope: None,
        };
        save_token(&state, &workspace_id, &config, "", &seed).expect("seed");

        let renewed = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect("ensure refresh");
        assert_eq!(renewed.access_token, "renewed-access");
        let form = captured.lock().expect("lock")[0].form();
        assert_eq!(form.get("grant_type").map(String::as_str), Some("refresh_token"));
        assert_eq!(form.get("refresh_token").map(String::as_str), Some("refresh-auto"));

        seed.access_token = "still-valid".into();
        seed.expires_at = Some(now_ms() + 3_600_000);
        save_token(&state, &workspace_id, &config, "", &seed).expect("seed valid");
        let reused = ensure_token(&state, input(&workspace_id, config))
            .await
            .expect("reuse cached token");
        assert_eq!(reused.access_token, "still-valid");
        assert_eq!(captured.lock().expect("lock").len(), 1);
    }

    #[test]
    fn peek_cached_token_returns_a_fresh_token_without_writing_the_cache() {
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let config = base_config("http://unused");
        save_token(
            &state,
            &workspace_id,
            &config,
            "",
            &OAuthToken {
                access_token: "cached-access".into(),
                refresh_token: Some("refresh-keep".into()),
                token_type: "Bearer".into(),
                expires_at: Some(now_ms() + 3_600_000),
                scope: None,
            },
        )
        .expect("seed token");
        let secrets = storage::workspace_dir(&state, &workspace_id)
            .expect("workspace dir")
            .join(".secrets.yaml");
        let before = std::fs::read(&secrets).expect("read before");

        let peeked = peek_cached_token(&state, &input(&workspace_id, config.clone()))
            .expect("peek")
            .expect("fresh token");
        assert_eq!(peeked.access_token, "cached-access");
        assert_eq!(std::fs::read(&secrets).expect("read after"), before);

        save_token(&state, &workspace_id, &config, "", &expired_token("refresh-keep"))
            .expect("seed expired");
        assert!(peek_cached_token(&state, &input(&workspace_id, config))
            .expect("peek")
            .is_none());
    }

    fn expired_token(refresh: &str) -> OAuthToken {
        OAuthToken {
            access_token: "old-access".into(),
            refresh_token: Some(refresh.into()),
            token_type: "Bearer".into(),
            expires_at: Some(now_ms().saturating_sub(5_000)),
            scope: None,
        }
    }

    #[tokio::test]
    async fn ensure_token_falls_back_to_client_credentials_when_refresh_is_rejected() {
        let (url, captured) = mock_token_server(vec![
            (
                400,
                r#"{"error":"invalid_grant","error_description":"refresh token expired"}"#.into(),
            ),
            (
                200,
                r#"{"access_token":"fresh-access","token_type":"Bearer","expires_in":3600}"#.into(),
            ),
        ])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let config = base_config(&url);
        save_token(&state, &workspace_id, &config, "", &expired_token("dead-refresh"))
            .expect("seed token");

        let token = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect("fallback token");
        assert_eq!(token.access_token, "fresh-access");

        let requests = captured.lock().expect("lock");
        assert_eq!(requests.len(), 2);
        let refresh = requests[0].form();
        assert_eq!(refresh.get("grant_type").map(String::as_str), Some("refresh_token"));
        assert_eq!(refresh.get("refresh_token").map(String::as_str), Some("dead-refresh"));
        let retry = requests[1].form();
        assert_eq!(retry.get("grant_type").map(String::as_str), Some("client_credentials"));

        let stored = load_token(&state, &workspace_id, &config, "")
            .expect("load")
            .expect("stored token");
        assert_eq!(stored.access_token, "fresh-access");
        assert!(stored.refresh_token.is_none());
    }

    #[tokio::test]
    async fn ensure_token_reports_both_failures_and_clears_the_rejected_token() {
        let (url, _) = mock_token_server(vec![
            (
                400,
                r#"{"error":"invalid_grant","error_description":"refresh token expired"}"#.into(),
            ),
            (
                400,
                r#"{"error":"invalid_client","error_description":"bad client"}"#.into(),
            ),
        ])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let config = base_config(&url);
        save_token(&state, &workspace_id, &config, "", &expired_token("dead-refresh"))
            .expect("seed token");

        let error = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect_err("both attempts fail");
        assert!(error.contains("OAuth refresh failed: HTTP 400 invalid_grant"), "{error}");
        assert!(error.contains("client_credentials also failed"), "{error}");
        assert!(error.contains("invalid_client"), "{error}");
        assert!(load_token(&state, &workspace_id, &config, "").expect("load").is_none());
    }

    #[tokio::test]
    async fn ensure_token_clears_a_rejected_authorization_code_token() {
        let (url, captured) = mock_token_server(vec![(
            400,
            r#"{"error":"invalid_grant","error_description":"refresh token expired"}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.grant_type = "authorization_code".into();
        save_token(&state, &workspace_id, &config, "", &expired_token("dead-refresh"))
            .expect("seed token");

        let error = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect_err("rejected refresh");
        assert!(error.contains("invalid_grant"), "{error}");
        assert!(
            error.contains("The stored token was cleared; authorize again."),
            "{error}"
        );
        assert!(load_token(&state, &workspace_id, &config, "").expect("load").is_none());

        let again = ensure_token(&state, input(&workspace_id, config))
            .await
            .expect_err("no token left");
        assert!(again.contains("no refresh token is available"), "{again}");
        assert_eq!(captured.lock().expect("lock").len(), 1);
    }

    #[tokio::test]
    async fn ensure_token_keeps_the_token_when_refresh_fails_transiently() {
        let (url, captured) =
            mock_token_server(vec![(503, "service unavailable".into())]).await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.grant_type = "authorization_code".into();
        save_token(&state, &workspace_id, &config, "", &expired_token("keep-refresh"))
            .expect("seed token");

        let error = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect_err("transient failure");
        assert!(error.contains("HTTP 503"), "{error}");
        assert_eq!(captured.lock().expect("lock").len(), 1);
        let stored = load_token(&state, &workspace_id, &config, "")
            .expect("load")
            .expect("token kept");
        assert_eq!(stored.refresh_token.as_deref(), Some("keep-refresh"));
    }

    #[tokio::test]
    async fn ensure_token_treats_a_200_business_error_as_rejected_and_falls_back() {
        let (url, captured) = mock_token_server(vec![
            (
                200,
                r#"{"code":401,"message":"No operation permission"}"#.into(),
            ),
            (
                200,
                r#"{"code":0,"data":{"access_token":"fresh-access","expires_in":3600}}"#.into(),
            ),
        ])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.access_token_path = "$.data.access_token".into();
        config.expires_in_path = "$.data.expires_in".into();
        save_token(&state, &workspace_id, &config, "", &expired_token("dead-refresh"))
            .expect("seed token");

        let token = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect("fallback token");
        assert_eq!(token.access_token, "fresh-access");

        let requests = captured.lock().expect("lock");
        assert_eq!(requests.len(), 2);
        assert_eq!(
            requests[0].form().get("grant_type").map(String::as_str),
            Some("refresh_token")
        );
        assert_eq!(
            requests[1].form().get("grant_type").map(String::as_str),
            Some("client_credentials")
        );
    }

    #[tokio::test]
    async fn a_200_business_error_shows_the_body_and_clears_the_token() {
        let (url, captured) = mock_token_server(vec![(
            200,
            r#"{"code":401,"message":"No operation permission"}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.grant_type = "authorization_code".into();
        config.access_token_path = "$.data.access_token".into();
        save_token(&state, &workspace_id, &config, "", &expired_token("dead-refresh"))
            .expect("seed token");

        let error = ensure_token(&state, input(&workspace_id, config.clone()))
            .await
            .expect_err("business error");
        assert!(error.contains("did not include $.data.access_token"), "{error}");
        assert!(error.contains("No operation permission"), "{error}");
        assert!(error.contains("The stored token was cleared; authorize again."), "{error}");
        assert_eq!(captured.lock().expect("lock").len(), 1);
        assert!(load_token(&state, &workspace_id, &config, "").expect("load").is_none());
    }

    #[test]
    fn pkce_and_callback_helpers_match_rfc_and_validate_loopback() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            pkce_challenge(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let redirect = parse_loopback_redirect("http://127.0.0.1:53682/callback", 53682)
            .expect("loopback redirect");
        assert_eq!(redirect.port, 53682);
        assert_eq!(redirect.path, "/callback");
        assert_eq!(redirect.uri, "http://127.0.0.1:53682/callback");
        assert!(parse_loopback_redirect("https://example.com/callback", 53682).is_err());

        let config = OAuth2Config {
            authorization_url: "https://id.example.com/authorize?prompt=login".into(),
            client_id: "client-1".into(),
            scope: "read write".into(),
            ..Default::default()
        };
        let authorize_url = build_authorize_url(
            &config,
            "http://127.0.0.1:53682/callback",
            "state-1",
            "challenge-1",
        )
        .expect("authorize url");
        let parsed = Url::parse(&authorize_url).expect("parse authorize url");
        let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(query.get("prompt").map(String::as_str), Some("login"));
        assert_eq!(query.get("response_type").map(String::as_str), Some("code"));
        assert_eq!(query.get("code_challenge").map(String::as_str), Some("challenge-1"));
        assert_eq!(
            query.get("code_challenge_method").map(String::as_str),
            Some("S256")
        );
        assert_eq!(query.get("redirect_uri").map(String::as_str), Some("http://127.0.0.1:53682/callback"));

        assert!(matches!(
            parse_callback_request(
                "GET /callback?code=abc&state=s1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
                "/callback",
                "s1"
            ),
            CallbackOutcome::Code(code) if code == "abc"
        ));
        assert!(matches!(
            parse_callback_request(
                "GET /callback?code=abc&state=wrong HTTP/1.1\r\n",
                "/callback",
                "s1"
            ),
            CallbackOutcome::Ignore
        ));
        assert!(matches!(
            parse_callback_request(
                "GET /callback?error=access_denied&error_description=User%20denied&state=s1 HTTP/1.1\r\n",
                "/callback",
                "s1"
            ),
            CallbackOutcome::Error(message) if message.contains("access_denied") && message.contains("User denied")
        ));
    }

    #[tokio::test]
    async fn refresh_token_grant_exchange_uses_provided_refresh_token() {
        let (url, captured) = mock_token_server(vec![(
            200,
            r#"{"access_token":"from-refresh","token_type":"Bearer","expires_in":1200}"#.into(),
        )])
        .await;
        let state = test_state();
        let workspace_id = test_workspace(&state);
        let mut config = base_config(&url);
        config.grant_type = "refresh_token".into();
        let mut request = input(&workspace_id, config);
        request.refresh_token = Some("pasted-refresh".into());

        let token = exchange(&state, request).await.expect("refresh token grant");
        assert_eq!(token.access_token, "from-refresh");
        assert_eq!(token.refresh_token.as_deref(), Some("pasted-refresh"));

        let form = captured.lock().expect("lock")[0].form();
        assert_eq!(form.get("grant_type").map(String::as_str), Some("refresh_token"));
        assert_eq!(form.get("refresh_token").map(String::as_str), Some("pasted-refresh"));
    }

    #[tokio::test]
    async fn loopback_callback_server_receives_code_and_cancels() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind callback");
        let port = listener.local_addr().expect("addr").port();
        let cancel = CancellationToken::new();
        let server = tokio::spawn(async move {
            wait_for_callback(listener, "/callback", "state-ok", cancel).await
        });
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect callback");
        stream
            .write_all(
                b"GET /callback?code=the-code&state=state-ok HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            )
            .await
            .expect("write callback");
        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read page");
        assert!(response.contains("Authorization complete"), "{response}");
        assert_eq!(server.await.expect("server").expect("code"), "the-code");

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind callback");
        let cancel = CancellationToken::new();
        let server_cancel = cancel.clone();
        let server = tokio::spawn(async move {
            wait_for_callback(listener, "/callback", "state-ok", server_cancel).await
        });
        cancel.cancel();
        let error = server
            .await
            .expect("server")
            .expect_err("cancelled callback");
        assert!(error.contains("cancelled"), "{error}");
    }
}
