//! Parser for a pasted cURL command, mirroring `src/lib/curl.ts` field for
//! field. The two implementations are pinned by the shared `curl` cases in
//! `e2e/parity/cases.json`; change both together.
//!
//! Unknown flags are refused rather than dropped: a silently missing header or
//! body is worse than rejecting the command.

use crate::models::{AuthConfig, FormField, KeyValue, RequestBody};

/// One of the codes `src/lib/curl.ts` reports, so a caller can map both sides
/// the same way.
#[derive(Debug, PartialEq)]
pub enum CurlErrorCode {
    Empty,
    UnterminatedQuote,
    UnknownFlag,
    MissingValue,
    MissingUrl,
    MultipleUrls,
}

#[derive(Debug, PartialEq)]
pub struct CurlError {
    pub code: CurlErrorCode,
    pub arg: Option<String>,
}

impl CurlError {
    #[cfg(test)]
    pub fn code_name(&self) -> &'static str {
        match self.code {
            CurlErrorCode::Empty => "empty",
            CurlErrorCode::UnterminatedQuote => "unterminated-quote",
            CurlErrorCode::UnknownFlag => "unknown-flag",
            CurlErrorCode::MissingValue => "missing-value",
            CurlErrorCode::MissingUrl => "missing-url",
            CurlErrorCode::MultipleUrls => "multiple-urls",
        }
    }
}

#[derive(Debug)]
pub struct ParsedCurlRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<KeyValue>,
    pub body: RequestBody,
    pub auth: AuthConfig,
}

fn fail(code: CurlErrorCode, arg: Option<String>) -> CurlError {
    CurlError { code, arg }
}

fn ansi_escape(text: &[char], index: usize) -> (String, usize) {
    let ch = text.get(index + 1).copied();
    let simple = match ch {
        Some('a') => Some('\x07'),
        Some('b') => Some('\x08'),
        Some('e') => Some('\x1b'),
        Some('f') => Some('\x0c'),
        Some('n') => Some('\n'),
        Some('r') => Some('\r'),
        Some('t') => Some('\t'),
        Some('v') => Some('\x0b'),
        Some('\\') => Some('\\'),
        Some('\'') => Some('\''),
        Some('"') => Some('"'),
        Some('?') => Some('?'),
        _ => None,
    };
    if let Some(value) = simple {
        return (value.to_string(), index + 2);
    }
    if ch == Some('\n') {
        return (String::new(), index + 2);
    }
    if ch == Some('x') {
        let hex: String = text[index + 2..]
            .iter()
            .take(2)
            .take_while(|c| c.is_ascii_hexdigit())
            .collect();
        if !hex.is_empty() {
            let code = u32::from_str_radix(&hex, 16).unwrap_or(0);
            return (char::from_u32(code).unwrap_or('\u{FFFD}').to_string(), index + 2 + hex.len());
        }
    }
    if ch == Some('u') || ch == Some('U') {
        let length = if ch == Some('u') { 4 } else { 8 };
        let hex: String = text[index + 2..]
            .iter()
            .take(length)
            .take_while(|c| c.is_ascii_hexdigit())
            .collect();
        if !hex.is_empty() {
            let code = u32::from_str_radix(&hex, 16).unwrap_or(0);
            return (char::from_u32(code).unwrap_or('\u{FFFD}').to_string(), index + 2 + hex.len());
        }
    }
    let octal: String = text[index + 1..]
        .iter()
        .take(3)
        .take_while(|c| ('0'..='7').contains(*c))
        .collect();
    if !octal.is_empty() {
        let code = u32::from_str_radix(&octal, 8).unwrap_or(0);
        return (char::from_u32(code).unwrap_or('\u{FFFD}').to_string(), index + 1 + octal.len());
    }
    (ch.map(String::from).unwrap_or_default(), index + 2)
}

/// Shell-ish tokenizer: quotes, backslash line continuations and `$'...'`.
fn tokenize(input: &str) -> Result<Vec<String>, CurlError> {
    let text: Vec<char> = input.replace("\r\n", "\n").replace('\r', "\n").chars().collect();
    let mut tokens = Vec::new();
    let mut token = String::new();
    let mut started = false;
    let mut index = 0;

    while index < text.len() {
        let ch = text[index];
        if ch == ' ' || ch == '\t' || ch == '\n' {
            if started {
                tokens.push(std::mem::take(&mut token));
                started = false;
            }
            index += 1;
            continue;
        }
        if ch == '\\' {
            if text.get(index + 1) == Some(&'\n') {
                index += 2;
                continue;
            }
            if index + 1 < text.len() {
                token.push(text[index + 1]);
                started = true;
                index += 2;
                continue;
            }
            index += 1;
            continue;
        }
        if ch == '\'' {
            started = true;
            let rest = &text[index + 1..];
            let Some(offset) = rest.iter().position(|c| *c == '\'') else {
                return Err(fail(CurlErrorCode::UnterminatedQuote, None));
            };
            token.extend(&rest[..offset]);
            index += offset + 2;
            continue;
        }
        if ch == '"' {
            started = true;
            index += 1;
            let mut closed = false;
            while index < text.len() {
                if text[index] == '"' {
                    closed = true;
                    index += 1;
                    break;
                }
                if text[index] == '\\' && index + 1 < text.len() {
                    let next = text[index + 1];
                    if next == '\n' {
                        index += 2;
                        continue;
                    }
                    if next == '"' || next == '\\' || next == '$' || next == '`' {
                        token.push(next);
                        index += 2;
                        continue;
                    }
                    token.push('\\');
                    index += 1;
                    continue;
                }
                token.push(text[index]);
                index += 1;
            }
            if !closed {
                return Err(fail(CurlErrorCode::UnterminatedQuote, None));
            }
            continue;
        }
        if ch == '$' && text.get(index + 1) == Some(&'\'') {
            started = true;
            index += 2;
            let mut closed = false;
            while index < text.len() {
                if text[index] == '\'' {
                    closed = true;
                    index += 1;
                    break;
                }
                if text[index] == '\\' {
                    let (value, next) = ansi_escape(&text, index);
                    token.push_str(&value);
                    index = next;
                    continue;
                }
                token.push(text[index]);
                index += 1;
            }
            if !closed {
                return Err(fail(CurlErrorCode::UnterminatedQuote, None));
            }
            continue;
        }
        token.push(ch);
        started = true;
        index += 1;
    }

    if started {
        tokens.push(token);
    }
    Ok(tokens)
}

#[derive(Clone, Copy, PartialEq)]
enum FlagKind {
    Request,
    Header,
    Data,
    DataUrlencode,
    DataBinary,
    User,
    Cookie,
}

fn long_flag(flag: &str) -> Option<FlagKind> {
    Some(match flag {
        "--request" => FlagKind::Request,
        "--header" => FlagKind::Header,
        "--data" | "--data-raw" => FlagKind::Data,
        "--data-urlencode" => FlagKind::DataUrlencode,
        "--data-binary" => FlagKind::DataBinary,
        "--user" => FlagKind::User,
        "--cookie" => FlagKind::Cookie,
        _ => return None,
    })
}

fn short_flag(flag: &str) -> Option<FlagKind> {
    Some(match flag {
        "-X" => FlagKind::Request,
        "-H" => FlagKind::Header,
        "-d" => FlagKind::Data,
        "-u" => FlagKind::User,
        "-b" => FlagKind::Cookie,
        _ => return None,
    })
}

struct DataPart {
    value: String,
    urlencode: bool,
    binary: bool,
}

fn parse_header(raw: &str) -> KeyValue {
    match raw.find(':') {
        None => KeyValue {
            key: raw.trim().to_string(),
            value: String::new(),
            enabled: true,
            description: None,
        },
        Some(colon) => KeyValue {
            key: raw[..colon].trim().to_string(),
            value: raw[colon + 1..].trim_start().to_string(),
            enabled: true,
            description: None,
        },
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
            if hex.len() == 2 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
                out.push(u8::from_str_radix(hex, 16).unwrap_or(0));
                index += 3;
                continue;
            }
        }
        out.push(if byte == b'+' { b' ' } else { byte });
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn form_fields(payload: &str) -> Vec<FormField> {
    payload
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (key, value) = match pair.find('=') {
                Some(equals) => (&pair[..equals], &pair[equals + 1..]),
                None => (pair, ""),
            };
            FormField {
                key: percent_decode(key),
                value: percent_decode(value),
                enabled: true,
                field_type: "text".into(),
                file_path: None,
                file_name: None,
            }
        })
        .collect()
}

fn looks_like_json(payload: &str) -> bool {
    let trimmed = payload.trim();
    if !trimmed.starts_with('{') && !trimmed.starts_with('[') {
        return false;
    }
    serde_json::from_str::<serde_json::Value>(trimmed).is_ok()
}

/// `encodeURIComponent`, which leaves only the unreserved set alone.
fn encode_uri_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if keep {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn build_body(data: &[DataPart], content_type: &str) -> RequestBody {
    let none = RequestBody {
        body_type: "none".into(),
        ..Default::default()
    };
    if data.is_empty() {
        return none;
    }

    if data.len() == 1 && data[0].binary {
        if let Some(path) = data[0].value.strip_prefix('@') {
            return RequestBody {
                body_type: "binary".into(),
                file_path: Some(path.to_string()),
                ..Default::default()
            };
        }
    }

    let payload = data
        .iter()
        .map(|part| {
            if !part.urlencode {
                return part.value.clone();
            }
            // `--data-urlencode name=value` encodes only the value; a bare
            // value is encoded whole.
            match part.value.find('=') {
                Some(equals) => format!(
                    "{}={}",
                    &part.value[..equals],
                    encode_uri_component(&part.value[equals + 1..])
                ),
                None => encode_uri_component(&part.value),
            }
        })
        .collect::<Vec<_>>()
        .join("&");
    let kind = content_type.to_lowercase();
    let body_type = if kind.contains("json") {
        "json"
    } else if kind.contains("xml") {
        "xml"
    } else if kind.contains("x-www-form-urlencoded") {
        "x-www-form-urlencoded"
    } else if kind.starts_with("text/") {
        "text"
    } else if data.iter().any(|part| part.urlencode) {
        "x-www-form-urlencoded"
    } else if looks_like_json(&payload) {
        "json"
    } else if payload.contains('=') {
        "x-www-form-urlencoded"
    } else {
        "text"
    };

    if body_type == "x-www-form-urlencoded" {
        RequestBody {
            body_type: body_type.into(),
            form: form_fields(&payload),
            ..Default::default()
        }
    } else {
        RequestBody {
            body_type: body_type.into(),
            raw: payload,
            ..Default::default()
        }
    }
}

/// Parses a cURL command as copied from DevTools or pasted from a terminal.
pub fn parse_curl(input: &str) -> Result<ParsedCurlRequest, CurlError> {
    let mut tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Err(fail(CurlErrorCode::Empty, None));
    }
    let first = tokens[0].to_lowercase();
    let is_curl = first == "curl"
        || first == "curl.exe"
        || first.rsplit('/').next().map_or(false, |last| last == "curl" || last == "curl.exe");
    if is_curl {
        tokens.remove(0);
    }
    if tokens.is_empty() {
        return Err(fail(CurlErrorCode::MissingUrl, None));
    }

    let mut method_flag: Option<String> = None;
    let mut headers: Vec<KeyValue> = Vec::new();
    let mut data: Vec<DataPart> = Vec::new();
    let mut user: Option<String> = None;
    let mut cookies: Vec<String> = Vec::new();
    let mut urls: Vec<String> = Vec::new();

    let mut index = 0;
    while index < tokens.len() {
        let token = tokens[index].clone();
        if token == "--" {
            urls.extend(tokens[index + 1..].iter().cloned());
            break;
        }
        if token == "--compressed" {
            index += 1;
            continue;
        }

        let (flag, attached, kind) = if let Some(rest) = token.strip_prefix("--") {
            let (flag, attached) = match rest.find('=') {
                Some(equals) => (
                    format!("--{}", &rest[..equals]),
                    Some(rest[equals + 1..].to_string()),
                ),
                None => (token.clone(), None),
            };
            let Some(kind) = long_flag(&flag) else {
                return Err(fail(CurlErrorCode::UnknownFlag, Some(flag)));
            };
            (flag, attached, kind)
        } else if token.len() > 1 && token.starts_with('-') {
            let mut chars = token.chars();
            let short: String = chars.by_ref().take(2).collect();
            let Some(kind) = short_flag(&short) else {
                return Err(fail(CurlErrorCode::UnknownFlag, Some(token.clone())));
            };
            let attached: String = chars.collect();
            (short, (!attached.is_empty()).then_some(attached), kind)
        } else {
            urls.push(token);
            index += 1;
            continue;
        };

        let value = match attached {
            Some(value) => value,
            None => match tokens.get(index + 1) {
                Some(next) => {
                    index += 1;
                    next.clone()
                }
                None => return Err(fail(CurlErrorCode::MissingValue, Some(flag))),
            },
        };
        index += 1;

        match kind {
            FlagKind::Request => method_flag = Some(value),
            FlagKind::Header => headers.push(parse_header(&value)),
            FlagKind::Data => data.push(DataPart { value, urlencode: false, binary: false }),
            FlagKind::DataUrlencode => {
                data.push(DataPart { value, urlencode: true, binary: false })
            }
            FlagKind::DataBinary => data.push(DataPart { value, urlencode: false, binary: true }),
            FlagKind::User => user = Some(value),
            FlagKind::Cookie => cookies.push(value),
        }
    }

    if urls.is_empty() || urls[0].trim().is_empty() {
        return Err(fail(CurlErrorCode::MissingUrl, None));
    }
    if urls.len() > 1 {
        return Err(fail(CurlErrorCode::MultipleUrls, Some(urls[1].clone())));
    }

    let content_type = headers
        .iter()
        .find(|header| header.key.to_lowercase() == "content-type")
        .map(|header| header.value.clone())
        .unwrap_or_default();
    if !cookies.is_empty() {
        match headers
            .iter_mut()
            .find(|header| header.key.to_lowercase() == "cookie")
        {
            Some(existing) => {
                existing.value = std::iter::once(existing.value.clone())
                    .chain(cookies.iter().cloned())
                    .collect::<Vec<_>>()
                    .join("; ");
            }
            None => headers.push(KeyValue {
                key: "Cookie".into(),
                value: cookies.join("; "),
                enabled: true,
                description: None,
            }),
        }
    }

    let auth = match user {
        None => AuthConfig {
            auth_type: "none".into(),
            add_to: "header".into(),
            ..Default::default()
        },
        Some(user) => {
            let (username, password) = match user.find(':') {
                None => (user.clone(), String::new()),
                Some(colon) => (user[..colon].to_string(), user[colon + 1..].to_string()),
            };
            AuthConfig {
                auth_type: "basic".into(),
                username,
                password,
                add_to: "header".into(),
                ..Default::default()
            }
        }
    };

    let method = method_flag.unwrap_or_else(|| if data.is_empty() { "GET".into() } else { "POST".into() });

    Ok(ParsedCurlRequest {
        method: method.to_uppercase(),
        url: urls[0].clone(),
        headers,
        body: build_body(&data, &content_type),
        auth,
    })
}