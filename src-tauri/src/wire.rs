//! Environment interpolation and wire request construction.
//!
//! The app builds the final wire request in TypeScript. This is the Rust
//! equivalent used by the CLI and the file-driven e2e suite, so both resolve
//! variables, params and auth the same way.

use crate::models::{
    AppConfig, Environment, FormField, KeyValue, RequestNode, SendRequestInput, WireBody,
    WorkspaceData,
};
use base64::Engine as _;
use std::collections::HashMap;

#[derive(Default, Clone)]
pub struct WireOverrides {
    pub timeout_ms: Option<u64>,
    pub follow_redirects: Option<bool>,
    /// Resolved OAuth 2.0 access token injected as `Authorization: Bearer`.
    pub oauth_token: Option<String>,
    pub use_cookie_jar: Option<bool>,
}

pub fn active_environment(data: &WorkspaceData) -> Option<&Environment> {
    let active = data.workspace.active_environment_id.as_deref();
    data.environments
        .iter()
        .find(|environment| Some(environment.id.as_str()) == active)
        .or_else(|| data.environments.first())
}

pub(crate) fn interpolate(text: &str, variables: &HashMap<String, String>, missing: &mut Vec<String>) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        if let Some(end) = after.find("}}") {
            let name = after[..end].trim();
            if let Some(value) = variables.get(name) {
                output.push_str(value);
            } else {
                if !name.is_empty() && !missing.iter().any(|item| item == name) {
                    missing.push(name.to_string());
                }
                output.push_str(&rest[start..start + 2 + end + 2]);
            }
            rest = &after[end + 2..];
        } else {
            output.push_str(rest);
            rest = "";
        }
    }
    output.push_str(rest);
    output
}

fn resolved_headers(
    headers: &[KeyValue],
    variables: &HashMap<String, String>,
    missing: &mut Vec<String>,
) -> Vec<KeyValue> {
    headers
        .iter()
        .filter(|header| header.enabled && !header.key.trim().is_empty())
        .map(|header| KeyValue {
            key: interpolate(&header.key, variables, missing),
            value: interpolate(&header.value, variables, missing),
            enabled: true,
            description: None,
        })
        .collect()
}

fn resolved_form(
    fields: &[FormField],
    variables: &HashMap<String, String>,
    missing: &mut Vec<String>,
) -> Vec<FormField> {
    fields
        .iter()
        .map(|field| FormField {
            key: interpolate(&field.key, variables, missing),
            value: interpolate(&field.value, variables, missing),
            enabled: field.enabled,
            field_type: field.field_type.clone(),
            file_path: field.file_path.clone(),
            file_name: field.file_name.clone(),
        })
        .collect()
}

pub fn env_variables(env: Option<&Environment>) -> HashMap<String, String> {
    let mut variables = HashMap::new();
    if let Some(environment) = env {
        for variable in &environment.variables {
            if variable.enabled && !variable.key.is_empty() {
                variables.insert(variable.key.clone(), variable.value.clone());
            }
        }
    }
    variables
}

fn normalize_url(raw: &str) -> String {
    let url = raw.trim();
    if url.is_empty() {
        return String::new();
    }
    if let Some(position) = url.find("://") {
        let scheme = &url[..position];
        let valid_scheme = !scheme.is_empty()
            && scheme.chars().next().is_some_and(|ch| ch.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '+' | '-' | '.'));
        if valid_scheme {
            return url.to_string();
        }
    }
    if url.starts_with("{{") {
        return url.to_string();
    }
    let lower = url.to_ascii_lowercase();
    for host in ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"] {
        if let Some(rest) = lower.strip_prefix(host) {
            if rest.is_empty() || rest.starts_with(':') || rest.starts_with('/') {
                return format!("http://{url}");
            }
        }
    }
    format!("https://{url}")
}

pub fn build_send_input_with_variables(
    request: &RequestNode,
    variables: &HashMap<String, String>,
    config: &AppConfig,
    request_id: &str,
    overrides: WireOverrides,
) -> Result<(SendRequestInput, Vec<String>), String> {
    let mut missing = Vec::new();

    let mut url = interpolate(&normalize_url(&request.url), variables, &mut missing);
    let mut query_pairs = Vec::new();
    for param in &request.params {
        if !param.enabled || param.key.trim().is_empty() {
            continue;
        }
        query_pairs.push((
            interpolate(&param.key, variables, &mut missing),
            interpolate(&param.value, variables, &mut missing),
        ));
    }
    let mut headers = resolved_headers(&request.headers, variables, &mut missing);
    let auth = &request.auth;
    match auth.auth_type.as_str() {
        "bearer" => {
            let token = interpolate(&auth.token, variables, &mut missing);
            if !token.is_empty() {
                headers.push(KeyValue {
                    key: "Authorization".into(),
                    value: format!("Bearer {token}"),
                    enabled: true,
                    description: None,
                });
            }
        }
        "basic" => {
            let username = interpolate(&auth.username, variables, &mut missing);
            let password = interpolate(&auth.password, variables, &mut missing);
            let encoded = base64::engine::general_purpose::STANDARD
                .encode(format!("{username}:{password}"));
            headers.push(KeyValue {
                key: "Authorization".into(),
                value: format!("Basic {encoded}"),
                enabled: true,
                description: None,
            });
        }
        "apiKey" => {
            let key = interpolate(&auth.key, variables, &mut missing);
            let value = interpolate(&auth.value, variables, &mut missing);
            if !key.is_empty() {
                if auth.add_to == "query" {
                    query_pairs.push((key, value));
                } else {
                    headers.push(KeyValue {
                        key,
                        value,
                        enabled: true,
                        description: None,
                    });
                }
            }
        }
        "oauth2" => {
            let _ = interpolate(&auth.token, variables, &mut missing);
            let _ = interpolate(&auth.username, variables, &mut missing);
            let _ = interpolate(&auth.password, variables, &mut missing);
            let _ = interpolate(&auth.key, variables, &mut missing);
            let _ = interpolate(&auth.value, variables, &mut missing);
            let oauth = &auth.oauth2;
            let _ = interpolate(&oauth.token_url, variables, &mut missing);
            let _ = interpolate(&oauth.authorization_url, variables, &mut missing);
            let _ = interpolate(&oauth.client_id, variables, &mut missing);
            let _ = interpolate(&oauth.client_secret, variables, &mut missing);
            let _ = interpolate(&oauth.scope, variables, &mut missing);
            let _ = interpolate(&oauth.redirect_uri, variables, &mut missing);
            if let Some(token) = overrides
                .oauth_token
                .as_deref()
                .map(str::trim)
                .filter(|token| !token.is_empty())
            {
                headers.push(KeyValue {
                    key: "Authorization".into(),
                    value: format!("Bearer {token}"),
                    enabled: true,
                    description: None,
                });
            }
        }
        _ => {}
    }

    if !query_pairs.is_empty() {
        let mut parsed =
            url::Url::parse(&url).map_err(|error| format!("invalid URL before params: {error}"))?;
        {
            let mut query = parsed.query_pairs_mut();
            for (key, value) in &query_pairs {
                query.append_pair(key, value);
            }
        }
        url = parsed.to_string();
    }

    let raw = interpolate(&request.body.raw, variables, &mut missing);
    let form = resolved_form(&request.body.form, variables, &mut missing);
    let body = WireBody {
        kind: request.body.body_type.clone(),
        raw: Some(raw),
        form,
        file_path: request.body.file_path.clone(),
        file_name: request.body.file_name.clone(),
    };

    let input = SendRequestInput {
        request_id: request_id.to_string(),
        method: request.method.to_uppercase(),
        url,
        headers,
        body,
        timeout_ms: overrides
            .timeout_ms
            .or(request.timeout_ms)
            .filter(|ms| *ms > 0)
            .unwrap_or(config.request.timeout_ms)
            .clamp(1_000, 300_000),
        follow_redirects: overrides
            .follow_redirects
            .unwrap_or(config.request.follow_redirects),
        max_redirects: config.request.max_redirects,
        verify_tls: config.request.verify_tls,
        use_cookie_jar: overrides.use_cookie_jar.unwrap_or(request.use_cookie_jar),
    };
    Ok((input, missing))
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AppConfig, AuthConfig, RequestBody};

    fn request(timeout_ms: Option<u64>) -> RequestNode {
        RequestNode {
            id: "req_test".into(),
            name: "Test".into(),
            method: "GET".into(),
            url: "https://example.com".into(),
            params: Vec::new(),
            headers: Vec::new(),
            body: RequestBody::default(),
            auth: AuthConfig::default(),
            docs: String::new(),
            hooks: Vec::new(),
            assertions: Vec::new(),
            disabled_global_hook_ids: Vec::new(),
            use_cookie_jar: true,
            timeout_ms,
            order: 0,
            created_at: String::new(),
            rel_path: "test.req.yaml".into(),
        }
    }

    fn timeout_ms(request_timeout: Option<u64>, override_timeout: Option<u64>) -> u64 {
        let config = AppConfig::default();
        let overrides = WireOverrides {
            timeout_ms: override_timeout,
            ..Default::default()
        };
        build_send_input_with_variables(
            &request(request_timeout),
            &HashMap::new(),
            &config,
            "req_test",
            overrides,
        )
        .unwrap()
        .0
        .timeout_ms
    }

    #[test]
    fn absent_and_zero_request_timeout_inherit_global() {
        assert_eq!(timeout_ms(None, None), 30_000);
        assert_eq!(timeout_ms(Some(0), None), 30_000);
    }

    #[test]
    fn request_timeout_can_enlarge_or_tighten_global() {
        assert_eq!(timeout_ms(Some(60_000), None), 60_000);
        assert_eq!(timeout_ms(Some(5_000), None), 5_000);
    }

    #[test]
    fn cli_override_wins_over_request_timeout() {
        assert_eq!(timeout_ms(Some(60_000), Some(5_000)), 5_000);
    }

    #[test]
    fn request_timeout_is_clamped() {
        assert_eq!(timeout_ms(Some(1), None), 1_000);
        assert_eq!(timeout_ms(Some(600_000), None), 300_000);
    }
}
