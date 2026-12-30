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
use ring::rand::{SecureRandom, SystemRandom};
use std::collections::HashMap;

#[derive(Default, Clone)]
pub struct WireOverrides {
    pub timeout_ms: Option<u64>,
    pub follow_redirects: Option<bool>,
    /// Resolved OAuth 2.0 access token injected as `Authorization: Bearer`.
    pub oauth_token: Option<String>,
    pub use_cookie_jar: Option<bool>,
    /// `--header` overrides, already collapsed to one entry per name. They win
    /// over the request file, `apiKey`/`oauth` injection and duplicate names.
    pub headers: Vec<(String, String)>,
    /// `--param` overrides, already collapsed to one entry per key. Every URL
    /// and params key of the same name is replaced, never appended to.
    pub params: Vec<(String, String)>,
}

pub fn active_environment(data: &WorkspaceData) -> Option<&Environment> {
    let active = data.workspace.active_environment_id.as_deref();
    data.environments
        .iter()
        .find(|environment| Some(environment.id.as_str()) == active)
        .or_else(|| data.environments.first())
}

const ALPHANUMERIC: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const MAX_STRING_LENGTH: usize = 10_000;

fn parse_integer(raw: &str) -> Option<i64> {
    let digits = raw.strip_prefix('-').unwrap_or(raw);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    raw.parse().ok()
}

fn random_int(rng: &SystemRandom, min: i64, max: i64) -> i64 {
    let span = (max as i128) - (min as i128) + 1;
    let mut bytes = [0u8; 16];
    if rng.fill(&mut bytes).is_err() {
        return min;
    }
    (min as i128 + (u128::from_le_bytes(bytes) % span as u128) as i128) as i64
}

fn random_string(rng: &SystemRandom, length: usize) -> String {
    let mut out = String::with_capacity(length);
    for _ in 0..length {
        let mut byte = [0u8; 1];
        if rng.fill(&mut byte).is_err() {
            break;
        }
        out.push(ALPHANUMERIC[byte[0] as usize % ALPHANUMERIC.len()] as char);
    }
    out
}

/// Built-in `{{$name}}` generator. `None` means an unknown name or bad
/// parameters: the placeholder stays as written and is reported as unresolved.
fn resolve_generator(name: &str) -> Option<String> {
    let body = &name[1..];
    let (kind, args) = match body.split_once(':') {
        Some((kind, args)) => (kind, Some(args)),
        None => (body, None),
    };
    let rng = SystemRandom::new();
    match kind {
        "uuid" => args.is_none().then(|| uuid::Uuid::new_v4().to_string()),
        "timestamp" => args.is_none().then(|| chrono::Utc::now().timestamp().to_string()),
        "timestampMs" => args
            .is_none()
            .then(|| chrono::Utc::now().timestamp_millis().to_string()),
        "isoTimestamp" => args.is_none().then(|| {
            chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        }),
        "randomInt" => match args {
            None => Some(random_int(&rng, 0, 1000).to_string()),
            Some(args) => {
                let parts: Vec<&str> = args.split(':').collect();
                if parts.len() != 2 {
                    return None;
                }
                let min = parse_integer(parts[0])?;
                let max = parse_integer(parts[1])?;
                if min > max {
                    return None;
                }
                Some(random_int(&rng, min, max).to_string())
            }
        },
        "randomString" => {
            let length = match args {
                None => 16,
                Some(args) => usize::try_from(parse_integer(args)?).ok()?,
            };
            if length > MAX_STRING_LENGTH {
                return None;
            }
            Some(random_string(&rng, length))
        }
        "pick" => {
            let args = args?;
            if args.is_empty() {
                return None;
            }
            let candidates: Vec<&str> = args.split('|').collect();
            Some(candidates[random_int(&rng, 0, candidates.len() as i64 - 1) as usize].to_string())
        }
        _ => None,
    }
}

pub(crate) fn interpolate(text: &str, variables: &HashMap<String, String>, missing: &mut Vec<String>) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        if let Some(end) = after.find("}}") {
            let name = after[..end].trim();
            let resolved = if name.starts_with('$') {
                resolve_generator(name)
            } else {
                variables.get(name).cloned()
            };
            match resolved {
                Some(value) => output.push_str(&value),
                None => {
                    if !name.is_empty() && !missing.iter().any(|item| item == name) {
                        missing.push(name.to_string());
                    }
                    output.push_str(&rest[start..start + 2 + end + 2]);
                }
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

/// Applies `--header` / `--param` last so a CLI override beats the request
/// file, `apiKey`/`oauth` injection and any same-name duplicate.
fn apply_wire_overrides(
    url: &mut String,
    headers: &mut Vec<KeyValue>,
    overrides: &WireOverrides,
) -> Result<(), String> {
    for (name, value) in &overrides.headers {
        headers.retain(|header| !header.key.eq_ignore_ascii_case(name));
        headers.push(KeyValue {
            key: name.clone(),
            value: value.clone(),
            enabled: true,
            description: None,
        });
    }
    if overrides.params.is_empty() {
        return Ok(());
    }
    let mut parsed =
        url::Url::parse(url).map_err(|error| format!("invalid URL before params: {error}"))?;
    let mut pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(key, _)| !overrides.params.iter().any(|(name, _)| name == key.as_ref()))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    pairs.extend(overrides.params.iter().cloned());
    parsed.set_query(None);
    if !pairs.is_empty() {
        let mut query = parsed.query_pairs_mut();
        for (key, value) in &pairs {
            query.append_pair(key, value);
        }
    }
    *url = parsed.to_string();
    Ok(())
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
    apply_wire_overrides(&mut url, &mut headers, &overrides)?;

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

    fn resolve(text: &str) -> String {
        let mut missing = Vec::new();
        let value = interpolate(text, &HashMap::new(), &mut missing);
        assert!(missing.is_empty(), "unexpected missing: {missing:?}");
        value
    }

    fn is_uuid(value: &str) -> bool {
        let bytes = value.as_bytes();
        bytes.len() == 36
            && bytes[8] == b'-'
            && bytes[13] == b'-'
            && bytes[18] == b'-'
            && bytes[23] == b'-'
            && bytes[14] == b'4'
            && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
            && value
                .chars()
                .enumerate()
                .all(|(index, ch)| matches!(index, 8 | 13 | 18 | 23) || ch.is_ascii_hexdigit())
    }

    #[test]
    fn generators_repeat_on_every_occurrence() {
        let value = resolve("{{$uuid}} / {{$uuid}}");
        let mut parts = value.split(" / ");
        let first = parts.next().unwrap();
        let second = parts.next().unwrap();
        assert!(is_uuid(first), "{first}");
        assert!(is_uuid(second), "{second}");
        assert_ne!(first, second);
    }

    #[test]
    fn timestamps_have_expected_shapes() {
        for _ in 0..20 {
            let seconds = resolve("{{$timestamp}}");
            assert_eq!(seconds.len(), 10, "{seconds}");
            assert!(seconds.chars().all(|ch| ch.is_ascii_digit()));
            let millis = resolve("{{$timestampMs}}");
            assert_eq!(millis.len(), 13, "{millis}");
            assert!(millis.chars().all(|ch| ch.is_ascii_digit()));
            let iso = resolve("{{$isoTimestamp}}");
            assert!(iso.ends_with('Z'), "{iso}");
            assert!(iso.contains('.'), "{iso}");
        }
    }

    #[test]
    fn random_int_is_inclusive_and_defaults_to_thousand() {
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..100 {
            let value: i64 = resolve("{{$randomInt:1:3}}").parse().unwrap();
            assert!((1..=3).contains(&value), "{value}");
            seen.insert(value);
        }
        assert_eq!(seen.into_iter().collect::<Vec<_>>(), vec![1, 2, 3]);
        for _ in 0..100 {
            let value: i64 = resolve("{{$randomInt}}").parse().unwrap();
            assert!((0..=1000).contains(&value), "{value}");
        }
    }

    #[test]
    fn random_string_honours_length_and_alphabet() {
        let value = resolve("{{$randomString:12}}");
        assert_eq!(value.len(), 12);
        assert!(value.chars().all(|ch| ch.is_ascii_alphanumeric()), "{value}");
        assert_eq!(resolve("{{$randomString}}").len(), 16);
    }

    #[test]
    fn pick_only_returns_candidates() {
        for _ in 0..50 {
            let value = resolve("{{$pick:a|b|https://x.y/z:1}}");
            assert!(["a", "b", "https://x.y/z:1"].contains(&value.as_str()), "{value}");
        }
    }

    #[test]
    fn bad_generators_keep_the_placeholder_and_are_named() {
        for name in [
            "$foo",
            "$randomInt:5",
            "$randomInt:a:b",
            "$randomInt:5:1",
            "$randomString:x",
            "$randomString:-2",
            "$randomString:",
            "$randomString:+2",
            "$randomInt:+1:3",
            "$randomInt:",
            "$pick:",
            "$uuid:1",
            "$uuid:",
        ] {
            let mut missing = Vec::new();
            let text = format!("x {{{{{name}}}}} y");
            assert_eq!(interpolate(&text, &HashMap::new(), &mut missing), text);
            assert_eq!(missing, vec![name.to_string()]);
        }
    }

    #[test]
    fn dollar_namespace_wins_over_the_variable_table() {
        let variables = HashMap::from([("$uuid".to_string(), "from-table".to_string())]);
        let mut missing = Vec::new();
        let value = interpolate("{{$uuid}}", &variables, &mut missing);
        assert!(is_uuid(&value), "{value}");
        assert!(missing.is_empty());
    }

    fn wire(request: &RequestNode, overrides: WireOverrides) -> SendRequestInput {
        build_send_input_with_variables(
            request,
            &HashMap::new(),
            &AppConfig::default(),
            "req_test",
            overrides,
        )
        .unwrap()
        .0
    }

    fn header<'a>(input: &'a SendRequestInput, name: &str) -> Vec<&'a str> {
        input
            .headers
            .iter()
            .filter(|header| header.key.eq_ignore_ascii_case(name))
            .map(|header| header.value.as_str())
            .collect()
    }

    fn kv(key: &str, value: &str) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: value.into(),
            enabled: true,
            description: None,
        }
    }

    #[test]
    fn header_override_beats_the_file_and_api_key_injection() {
        let mut node = request(None);
        node.headers = vec![
            kv("X-Trace", "file"),
            kv("Set-Cookie", "a=1"),
            kv("set-cookie", "b=2"),
        ];
        node.auth = AuthConfig {
            auth_type: "apiKey".into(),
            key: "X-Trace".into(),
            value: "auth".into(),
            add_to: "header".into(),
            ..Default::default()
        };
        let input = wire(
            &node,
            WireOverrides {
                headers: vec![
                    ("x-trace".into(), "cli".into()),
                    ("Set-Cookie".into(), "z=9".into()),
                ],
                ..Default::default()
            },
        );
        assert_eq!(header(&input, "X-Trace"), ["cli"]);
        // A repeated name replaces every existing value, never appends.
        assert_eq!(header(&input, "Set-Cookie"), ["z=9"]);
    }

    #[test]
    fn header_override_beats_oauth_injection() {
        let mut node = request(None);
        node.auth = AuthConfig {
            auth_type: "oauth2".into(),
            ..Default::default()
        };
        let input = wire(
            &node,
            WireOverrides {
                oauth_token: Some("oauth-token".into()),
                headers: vec![("Authorization".into(), "Bearer cli".into())],
                ..Default::default()
            },
        );
        assert_eq!(header(&input, "Authorization"), ["Bearer cli"]);
    }

    #[test]
    fn param_override_replaces_every_existing_value() {
        let mut node = request(None);
        node.url = "https://example.com/path?page=0&urlOnly=1".into();
        node.params = vec![
            kv("page", "1"),
            kv("page", "old"),
            kv("keep", "1"),
        ];
        let input = wire(
            &node,
            WireOverrides {
                params: vec![("page".into(), "2".into())],
                ..Default::default()
            },
        );
        let pairs: Vec<(String, String)> = url::Url::parse(&input.url)
            .unwrap()
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        assert_eq!(
            pairs,
            [
                ("urlOnly".into(), "1".into()),
                ("keep".into(), "1".into()),
                ("page".into(), "2".into()),
            ]
        );
    }

    #[test]
    fn absent_overrides_leave_the_wire_untouched() {
        let mut node = request(None);
        node.url = "https://example.com/path?page=0".into();
        node.headers = vec![kv("X-Trace", "file")];
        let input = wire(&node, WireOverrides::default());
        assert_eq!(input.url, "https://example.com/path?page=0");
        assert_eq!(header(&input, "X-Trace"), ["file"]);
    }
}
