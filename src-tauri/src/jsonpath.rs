//! Small JSON Path evaluator for hook extractions.
//!
//! Mirrors `src/lib/jsonpath.ts`: supports `$`, `.key`, `['key']`, `["key"]`,
//! `[0]` and `[*]`. Recursive descent, filters and slices are unsupported and
//! yield no matches.

use serde_json::Value;

enum Token {
    Key(String),
    Index(i64),
    Wildcard,
}

fn parse_path(raw: &str) -> Option<Vec<Token>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let owned;
    let path = if trimmed.starts_with('$') {
        trimmed
    } else {
        owned = format!("$.{trimmed}");
        &owned
    };
    let bytes = path.as_bytes();
    let mut tokens = Vec::new();
    let mut index = 1;

    while index < bytes.len() {
        match bytes[index] {
            b'.' => {
                index += 1;
                let start = index;
                while index < bytes.len() && bytes[index] != b'.' && bytes[index] != b'[' {
                    index += 1;
                }
                let key = path[start..index].trim();
                if key.is_empty() {
                    return None;
                }
                tokens.push(Token::Key(key.to_string()));
            }
            b'[' => {
                index += 1;
                while index < bytes.len() && bytes[index].is_ascii_whitespace() {
                    index += 1;
                }
                if index < bytes.len() && bytes[index] == b'*' {
                    index += 1;
                    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
                        index += 1;
                    }
                    if bytes.get(index) != Some(&b']') {
                        return None;
                    }
                    tokens.push(Token::Wildcard);
                    index += 1;
                    continue;
                }
                if matches!(bytes.get(index), Some(b'"') | Some(b'\'')) {
                    let quote = bytes[index];
                    index += 1;
                    let mut key = String::new();
                    let mut closed = false;
                    while index < bytes.len() {
                        if bytes[index] == b'\\' && index + 1 < bytes.len() {
                            index += 1;
                            key.push(bytes[index] as char);
                        } else if bytes[index] == quote {
                            closed = true;
                            index += 1;
                            break;
                        } else {
                            // Walk one UTF-8 char at a time so non-ASCII keys survive.
                            let ch = path[index..].chars().next()?;
                            key.push(ch);
                            index += ch.len_utf8();
                            continue;
                        }
                        index += 1;
                    }
                    if !closed {
                        return None;
                    }
                    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
                        index += 1;
                    }
                    if bytes.get(index) != Some(&b']') {
                        return None;
                    }
                    tokens.push(Token::Key(key));
                    index += 1;
                    continue;
                }
                let start = index;
                if bytes.get(index) == Some(&b'-') {
                    index += 1;
                }
                while index < bytes.len() && bytes[index].is_ascii_digit() {
                    index += 1;
                }
                let raw_index = &path[start..index];
                let value = raw_index.parse::<i64>().ok()?;
                while index < bytes.len() && bytes[index].is_ascii_whitespace() {
                    index += 1;
                }
                if bytes.get(index) != Some(&b']') {
                    return None;
                }
                tokens.push(Token::Index(value));
                index += 1;
            }
            _ => return None,
        }
    }
    Some(tokens)
}

/// Whether `raw` parses as a path. `query` returns no matches for both a bad
/// path and a valid one that misses, so callers that must tell them apart ask
/// this before querying.
pub fn is_valid(raw: &str) -> bool {
    parse_path(raw).is_some()
}

pub fn query<'a>(root: &'a Value, raw: &str) -> Vec<&'a Value> {
    let Some(tokens) = parse_path(raw) else {
        return Vec::new();
    };
    let mut current = vec![root];
    for token in tokens {
        let mut next = Vec::new();
        for value in current {
            match &token {
                Token::Key(key) => {
                    if let Some(found) = value.get(key) {
                        next.push(found);
                    }
                }
                Token::Index(index) => {
                    let resolved = if *index < 0 {
                        value.as_array().map(|items| items.len() as i64 + *index)
                    } else {
                        Some(*index)
                    };
                    if let Some(resolved) = resolved.filter(|resolved| *resolved >= 0) {
                        if let Some(found) = value.get(resolved as usize) {
                            next.push(found);
                        }
                    }
                }
                Token::Wildcard => match value {
                    Value::Array(items) => next.extend(items.iter()),
                    Value::Object(map) => next.extend(map.values()),
                    _ => {}
                },
            }
        }
        current = next;
        if current.is_empty() {
            break;
        }
    }
    current
}

/// Same stringification as the frontend: strings stay raw, everything else is JSON.
pub fn stringify(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_nested_keys_indexes_and_wildcards() {
        let body = json!({"data": {"items": [{"id": "a"}, {"id": "b"}]}});
        assert_eq!(
            query(&body, "$.data.items[1].id")
                .iter()
                .map(|value| stringify(value))
                .collect::<Vec<_>>(),
            vec!["b"]
        );
        assert_eq!(query(&body, "$.data.items[*].id").len(), 2);
        assert_eq!(query(&body, "data.items[0]['id']").len(), 1);
    }

    #[test]
    fn missing_paths_and_bad_syntax_return_nothing() {
        let body = json!({"a": 1});
        assert!(query(&body, "$.b").is_empty());
        assert!(query(&body, "$..a").is_empty());
        assert!(query(&body, "").is_empty());
    }
}
