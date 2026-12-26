//! Candidate assertions for a real response, used by `yame-cli assert suggest`.
//!
//! The walk is deliberately dumb and safe: every `{"op","expected","expression"}`
//! it emits is a pair the assertion evaluator accepts, so an agent can copy one
//! into `assert add` without escaping JSON paths by hand. Arrays are never
//! expanded with `[*]` — that means "any element" — so an array contributes a
//! `length(...)` candidate and its first element contributes only a sample.
//!
//! The body is parsed here with a small ordered reader rather than
//! `serde_json::Value`: this crate builds serde_json without `preserve_order`,
//! so a `Value` object iterates alphabetically and "the first element" would be
//! whichever key sorts first. The candidates have to follow the body the user
//! actually sees.

use serde::Serialize;

/// Operators that ignore `expected`.
pub const NO_EXPECTED_OPERATORS: [&str; 2] = ["exists", "notExists"];

/// The eleven operators the evaluator accepts, in the order `assert --op` lists
/// them in its error message.
pub const OPERATORS: [&str; 11] = [
    "exists",
    "notExists",
    "equals",
    "notEquals",
    "contains",
    "notContains",
    "matches",
    "gt",
    "gte",
    "lt",
    "lte",
];

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SuggestedAssertion {
    pub op: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    pub expression: String,
}

impl SuggestedAssertion {
    fn op(op: &str, expected: Option<String>, expression: String) -> Self {
        Self {
            op: op.into(),
            expected,
            expression,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssertionCandidate {
    /// JSON path from the response root, e.g. `$.data.items[0].id`.
    pub path: String,
    /// `object`, `array`, `string`, `number`, `boolean` or `null`.
    #[serde(rename = "type")]
    pub node_type: String,
    /// The value as text: a JSON literal, or the raw text of a string.
    pub sample: String,
    /// Element count for arrays and objects.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub length: Option<usize>,
    /// True when `path` *is* the `[0]` element of an array, so the caller knows
    /// the suggestions describe that element rather than every element. Paths
    /// below it are ordinary paths inside the sample and stay unflagged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sampled: Option<bool>,
    pub suggest: Vec<SuggestedAssertion>,
}

#[derive(Clone, Debug)]
pub struct WalkLimit {
    pub nodes: usize,
    pub depth: usize,
}

impl Default for WalkLimit {
    fn default() -> Self {
        Self { nodes: 200, depth: 6 }
    }
}

#[derive(Debug, Default, Serialize)]
pub struct SuggestionSet {
    pub candidates: Vec<AssertionCandidate>,
    /// True when the walk stopped at the node or depth limit.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

/// A JSON body with its object keys in document order.
#[derive(Clone, Debug, PartialEq)]
enum Ordered {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<Ordered>),
    Object(Vec<(String, Ordered)>),
}

impl Ordered {
    /// Stats for a response body. Object keys keep the order they appear in.
    fn parse(raw: &str) -> Result<Self, String> {
        OrderedParser { bytes: raw.as_bytes(), pos: 0 }
            .document()
            .map_err(|error| format!("{error} (at byte {})", 0))
    }
}

struct OrderedParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl OrderedParser<'_> {
    fn document(&mut self) -> Result<Ordered, String> {
        let value = self.value()?;
        self.skip_ws();
        if self.pos != self.bytes.len() {
            return Err(self.error("trailing characters"));
        }
        Ok(value)
    }

    fn error(&self, what: &str) -> String {
        format!("{what} at offset {}", self.pos)
    }

    fn skip_ws(&mut self) {
        while matches!(self.bytes.get(self.pos), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn expect(&mut self, byte: u8) -> Result<(), String> {
        if self.bytes.get(self.pos) == Some(&byte) {
            self.pos += 1;
            return Ok(());
        }
        Err(self.error(&format!("expected '{}'", byte as char)))
    }

    fn value(&mut self) -> Result<Ordered, String> {
        self.skip_ws();
        match self.bytes.get(self.pos).copied() {
            None => Err(self.error("unexpected end of body")),
            Some(b'n') => self.literal("null", Ordered::Null),
            Some(b't') => self.literal("true", Ordered::Bool(true)),
            Some(b'f') => self.literal("false", Ordered::Bool(false)),
            Some(b'"') => self.string().map(Ordered::String),
            Some(b'[') => self.array(),
            Some(b'{') => self.object(),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(other) => Err(self.error(&format!("unexpected '{}'", other as char))),
        }
    }

    fn literal(&mut self, word: &str, value: Ordered) -> Result<Ordered, String> {
        if self.bytes[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            return Ok(value);
        }
        Err(self.error(&format!("expected {word}")))
    }

    fn array(&mut self) -> Result<Ordered, String> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.skip_ws();
        if self.bytes.get(self.pos) == Some(&b']') {
            self.pos += 1;
            return Ok(Ordered::Array(items));
        }
        loop {
            items.push(self.value()?);
            self.skip_ws();
            match self.bytes.get(self.pos) {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Ordered::Array(items));
                }
                _ => return Err(self.error("expected ',' or ']'")),
            }
        }
    }

    fn object(&mut self) -> Result<Ordered, String> {
        self.expect(b'{')?;
        let mut entries: Vec<(String, Ordered)> = Vec::new();
        self.skip_ws();
        if self.bytes.get(self.pos) == Some(&b'}') {
            self.pos += 1;
            return Ok(Ordered::Object(entries));
        }
        loop {
            self.skip_ws();
            let key = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            let value = self.value()?;
            // A duplicate key keeps the first position but the last value, the
            // same way a browser's JSON.parse and serde_json both resolve it.
            match entries.iter_mut().find(|(existing, _)| *existing == key) {
                Some(slot) => slot.1 = value,
                None => entries.push((key, value)),
            }
            self.skip_ws();
            match self.bytes.get(self.pos) {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Ordered::Object(entries));
                }
                _ => return Err(self.error("expected ',' or '}'")),
            }
        }
    }

    fn string(&mut self) -> Result<String, String> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let byte = *self
                .bytes
                .get(self.pos)
                .ok_or_else(|| self.error("unterminated string"))?;
            self.pos += 1;
            match byte {
                b'"' => return Ok(out),
                b'\\' => {
                    let escape = *self
                        .bytes
                        .get(self.pos)
                        .ok_or_else(|| self.error("unterminated escape"))?;
                    self.pos += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => out.push(self.unicode_escape()?),
                        other => {
                            return Err(self.error(&format!("bad escape \\{}", other as char)))
                        }
                    }
                }
                other if other < 0x80 => out.push(other as char),
                // Multi-byte UTF-8: copy the whole sequence.
                _ => {
                    self.pos -= 1;
                    let rest = std::str::from_utf8(&self.bytes[self.pos..])
                        .map_err(|_| self.error("invalid UTF-8"))?;
                    let ch = rest.chars().next().ok_or_else(|| self.error("invalid UTF-8"))?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
    }

    fn unicode_escape(&mut self) -> Result<char, String> {
        let hex = self
            .bytes
            .get(self.pos..self.pos + 4)
            .and_then(|slice| std::str::from_utf8(slice).ok())
            .and_then(|text| u32::from_str_radix(text, 16).ok())
            .ok_or_else(|| self.error("bad \\u escape"))?;
        self.pos += 4;
        char::from_u32(hex).ok_or_else(|| self.error("bad \\u escape"))
    }

    fn number(&mut self) -> Result<Ordered, String> {
        let start = self.pos;
        while matches!(
            self.bytes.get(self.pos),
            Some(b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
        ) {
            self.pos += 1;
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| self.error("bad number"))?;
        // Keep the literal the server sent: `0` must not become `0.0`.
        text.parse::<f64>()
            .map_err(|_| self.error("bad number"))?;
        Ok(Ordered::Number(text.to_string()))
    }
}

/// Walks a response body and returns one candidate per visited node.
pub fn suggest(body: &str, limit: WalkLimit) -> Result<SuggestionSet, String> {
    let root = Ordered::parse(body)?;
    Ok(walk_ordered(&root, limit))
}

fn walk_ordered(root: &Ordered, limit: WalkLimit) -> SuggestionSet {
    let mut walk = Walk {
        limit,
        out: SuggestionSet::default(),
    };
    walk.visit(root, "$".to_string(), 0, false);
    walk.out
}

struct Walk {
    limit: WalkLimit,
    out: SuggestionSet,
}

impl Walk {
    /// `depth` counts levels below the response root, so `$.code` is depth 1 and
    /// the root itself is depth 0 even though it is always reported.
    fn visit(&mut self, value: &Ordered, path: String, depth: usize, sampled: bool) {
        if self.out.candidates.len() >= self.limit.nodes {
            self.out.truncated = true;
            return;
        }
        self.out
            .candidates
            .push(candidate(value, path.clone(), depth, sampled));
        if depth >= self.limit.depth {
            if matches!(value, Ordered::Array(_) | Ordered::Object(_)) {
                self.out.truncated = true;
            }
            return;
        }
        match value {
            Ordered::Object(entries) => {
                for (key, child) in entries {
                    self.visit(child, join_key(&path, key), depth + 1, false);
                }
            }
            Ordered::Array(items) => {
                if let Some(first) = items.first() {
                    self.visit(first, format!("{path}[0]"), depth + 1, true);
                }
            }
            _ => {}
        }
    }
}

fn join_key(path: &str, key: &str) -> String {
    // `.key` is used only when the JSON path reader accepts it back: its dot
    // token reads up to the next `.` or `[`, so a dash is fine but a dot or a
    // quote is not, and a leading digit would collide with `[0]`.
    let simple = !key.is_empty()
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
        && !key.starts_with(|ch: char| ch.is_ascii_digit());
    if simple {
        format!("{path}.{key}")
    } else {
        format!("{path}[\"{}\"]", key.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

fn candidate(value: &Ordered, path: String, depth: usize, sampled: bool) -> AssertionCandidate {
    let expression = format!("json(\"{}\")", path.replace('\\', "\\\\").replace('"', "\\\""));
    let mut candidate = AssertionCandidate {
        path,
        node_type: match value {
            Ordered::Null => "null",
            Ordered::Bool(_) => "boolean",
            Ordered::Number(_) => "number",
            Ordered::String(_) => "string",
            Ordered::Array(_) => "array",
            Ordered::Object(_) => "object",
        }
        .into(),
        sample: sample_of(value),
        length: match value {
            Ordered::Array(items) => Some(items.len()),
            Ordered::Object(entries) => Some(entries.len()),
            _ => None,
        },
        sampled: (sampled && depth > 0).then_some(true),
        suggest: Vec::new(),
    };
    candidate.suggest = suggestions_for(value, &expression);
    candidate
}

fn suggestions_for(value: &Ordered, expression: &str) -> Vec<SuggestedAssertion> {
    let exists = SuggestedAssertion::op("exists", None, expression.to_string());
    match value {
        // A null sample carries no information beyond "the key is there". Its
        // text is exactly `"null"`, so `notEquals "null"` would say nothing more.
        Ordered::Null => vec![exists],
        Ordered::Bool(flag) => vec![
            SuggestedAssertion::op("equals", Some(flag.to_string()), expression.to_string()),
            exists,
        ],
        Ordered::Number(number) => vec![
            SuggestedAssertion::op("equals", Some(number.clone()), expression.to_string()),
            exists,
        ],
        Ordered::String(_) => vec![
            exists,
            SuggestedAssertion::op("notEquals", Some(String::new()), expression.to_string()),
        ],
        Ordered::Array(_) | Ordered::Object(_) => vec![
            SuggestedAssertion::op(
                "gt",
                Some("0".into()),
                format!("length({expression})"),
            ),
            exists,
        ],
    }
}

fn sample_of(value: &Ordered) -> String {
    match value {
        Ordered::String(text) => text.clone(),
        Ordered::Null => "null".into(),
        Ordered::Bool(flag) => flag.to_string(),
        Ordered::Number(number) => number.clone(),
        Ordered::Array(_) => "[…]".into(),
        Ordered::Object(_) => "{…}".into(),
    }
}

/// Applies the validation `assert add` performs before writing. Kept next to the
/// suggestions so `suggest` can never emit something `add` would reject.
pub fn validate_operator(operator: &str) -> Result<(), String> {
    // Case-insensitive on purpose: `notExists` and case-only variants are the
    // same operator, and rejecting a capitalization would be a nasty surprise.
    let normalized = operator.trim();
    if OPERATORS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(normalized))
    {
        return Ok(());
    }
    Err(format!(
        "Unknown operator: {operator}. Use one of: {}",
        OPERATORS.join(", ")
    ))
}

pub fn requires_expected(operator: &str) -> bool {
    let normalized = operator.trim();
    !NO_EXPECTED_OPERATORS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(normalized))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn walk(body: &str) -> SuggestionSet {
        suggest(body, WalkLimit::default()).expect("body parses")
    }

    fn find<'a>(set: &'a SuggestionSet, path: &str) -> &'a AssertionCandidate {
        set.candidates
            .iter()
            .find(|candidate| candidate.path == path)
            .unwrap_or_else(|| panic!("no candidate for {path}"))
    }

    fn paths(set: &SuggestionSet) -> Vec<&str> {
        set.candidates.iter().map(|c| c.path.as_str()).collect()
    }

    #[test]
    fn numbers_and_booleans_offer_equals_and_exists() {
        let set = walk(r#"{"code":0,"ok":true}"#);
        let code = find(&set, "$.code");
        assert_eq!(code.node_type, "number");
        assert_eq!(code.sample, "0");
        assert_eq!(
            code.suggest,
            vec![
                SuggestedAssertion::op("equals", Some("0".into()), r#"json("$.code")"#.into()),
                SuggestedAssertion::op("exists", None, r#"json("$.code")"#.into()),
            ]
        );
        assert_eq!(find(&set, "$.ok").node_type, "boolean");
        assert!(!set.truncated);
    }

    #[test]
    fn strings_offer_exists_and_not_empty() {
        let set = walk(r#"{"id":"ord_1"}"#);
        let id = find(&set, "$.id");
        assert_eq!(id.sample, "ord_1");
        let ops: Vec<_> = id.suggest.iter().map(|item| item.op.as_str()).collect();
        assert_eq!(ops, ["exists", "notEquals"]);
        assert_eq!(id.suggest[1].expected.as_deref(), Some(""));
    }

    #[test]
    fn arrays_report_length_and_sample_the_first_element() {
        let set = walk(r#"{"items":[{"id":"a"},{"id":"b"}]}"#);
        let items = find(&set, "$.items");
        assert_eq!(items.length, Some(2));
        assert_eq!(
            items.suggest,
            vec![
                SuggestedAssertion::op(
                    "gt",
                    Some("0".into()),
                    r#"length(json("$.items"))"#.into()
                ),
                SuggestedAssertion::op("exists", None, r#"json("$.items")"#.into()),
            ]
        );
        assert!(items.sampled.is_none());
        // Only the array element is flagged: its descendants are ordinary
        // paths under a sample, and flagging each of them would be noise.
        assert_eq!(find(&set, "$.items[0]").sampled, Some(true));
        assert_eq!(find(&set, "$.items[0].id").sampled, None);
        assert!(
            !set.candidates
                .iter()
                .any(|candidate| candidate.path.contains("[*]")),
            "[*] means any element, so it must never appear"
        );
        assert!(!set.candidates.iter().any(|candidate| candidate.path == "$.items[1]"));
    }

    #[test]
    fn objects_report_length_and_open_up() {
        let set = walk(r#"{"data":{"a":1,"b":2}}"#);
        let data = find(&set, "$.data");
        assert_eq!(data.node_type, "object");
        assert_eq!(data.length, Some(2));
        assert_eq!(data.suggest[0].op, "gt");
        assert_eq!(data.suggest[0].expression, r#"length(json("$.data"))"#);
        assert_eq!(find(&set, "$.data.b").node_type, "number");
    }

    #[test]
    fn null_only_offers_exists() {
        let set = walk(r#"{"error":null}"#);
        let error = find(&set, "$.error");
        assert_eq!(error.node_type, "null");
        assert_eq!(error.sample, "null");
        assert_eq!(error.suggest.len(), 1);
        assert_eq!(error.suggest[0].op, "exists");
    }

    #[test]
    fn keys_that_are_not_identifiers_are_bracket_quoted() {
        let set = walk(r#"{"x-total":1,"2fa":true,"a.b":3,"nested":{"a.b":4},"ok_1":5}"#);
        // A dash survives the dot form; only keys the path reader cannot take
        // back verbatim get the bracket form.
        assert_eq!(find(&set, "$.x-total").sample, "1");
        assert_eq!(find(&set, r#"$["2fa"]"#).sample, "true");
        assert_eq!(find(&set, "$.ok_1").sample, "5");
        let nested = find(&set, r#"$.nested["a.b"]"#);
        assert_eq!(nested.sample, "4");
        let quoted = find(&set, r#"$["a.b"]"#);
        assert_eq!(quoted.sample, "3");
        assert_eq!(quoted.suggest[0].expression, r#"json("$[\"a.b\"]")"#);
        // Round-trips through the real JSON path evaluator.
        let root: Value = serde_json::from_str(r#"{"a.b":3}"#).unwrap();
        let found = crate::jsonpath::query(&root, r#"$["a.b"]"#);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0], &serde_json::json!(3));
    }

    #[test]
    fn the_node_limit_truncates_the_walk() {
        let set = suggest(
            r#"{"a":{"b":1},"c":{"d":2},"e":{"f":3},"g":{"h":4}}"#,
            WalkLimit { nodes: 5, depth: 6 },
        )
        .unwrap();
        assert_eq!(paths(&set), ["$", "$.a", "$.a.b", "$.c", "$.c.d"]);
        assert!(set.truncated);
    }

    #[test]
    fn the_depth_limit_stops_descending_and_flags_truncation() {
        let set = suggest(r#"{"a":{"b":{"c":1}}}"#, WalkLimit { nodes: 200, depth: 1 }).unwrap();
        assert_eq!(paths(&set), ["$", "$.a"]);
        assert!(set.truncated);
        // Leaving a scalar unopened is not a truncation.
        let shallow = suggest(r#"{"a":1}"#, WalkLimit { nodes: 200, depth: 1 }).unwrap();
        assert!(!shallow.truncated);
    }

    #[test]
    fn children_follow_document_order_not_alphabetical() {
        let set = walk(r#"{"z":1,"a":2,"m":3}"#);
        assert_eq!(paths(&set), ["$", "$.z", "$.a", "$.m"]);
    }

    #[test]
    fn scalars_keep_the_literal_the_server_sent() {
        let set = walk(r#"{"price":10.50,"big":12345678901234567890,"e":1e3}"#);
        assert_eq!(find(&set, "$.price").sample, "10.50");
        assert_eq!(find(&set, "$.big").sample, "12345678901234567890");
        assert_eq!(find(&set, "$.e").sample, "1e3");
    }

    #[test]
    fn strings_are_unescaped_for_reading() {
        let set = walk(r#"{"note":"line\nnext \u00e9 \"q\""}"#);
        assert_eq!(find(&set, "$.note").sample, "line\nnext é \"q\"");
    }

    #[test]
    fn duplicate_keys_keep_the_first_position_and_the_last_value() {
        let set = walk(r#"{"a":1,"b":2,"a":3}"#);
        assert_eq!(paths(&set), ["$", "$.a", "$.b"]);
        assert_eq!(find(&set, "$.a").sample, "3");
    }

    #[test]
    fn every_suggestion_is_a_pair_the_evaluator_accepts() {
        let set = walk(
            r#"{"code":0,"ok":true,"id":"x","empty":[],"items":[1],"data":{"k":null},"n":null}"#,
        );
        for candidate in &set.candidates {
            for suggestion in &candidate.suggest {
                assert!(validate_operator(&suggestion.op).is_ok(), "{}", suggestion.op);
                assert_eq!(
                    suggestion.expected.is_some(),
                    requires_expected(&suggestion.op),
                    "{} / {}",
                    candidate.path,
                    suggestion.op
                );
                assert!(
                    crate::assertions::check_expression(&suggestion.expression).is_ok(),
                    "{}",
                    suggestion.expression
                );
            }
        }
    }

    #[test]
    fn malformed_bodies_are_rejected_with_a_position() {
        for body in ["", "{", r#"{"a":}"#, "[1,]", "tru", r#"{"a":1}x"#] {
            let error = suggest(body, WalkLimit::default()).unwrap_err();
            assert!(error.contains("offset"), "{body}: {error}");
        }
    }

    #[test]
    fn operator_errors_list_the_legal_values() {
        let error = validate_operator("wat").unwrap_err();
        for operator in OPERATORS {
            assert!(error.contains(operator), "{error} missing {operator}");
        }
        assert!(validate_operator("equals").is_ok());
        // Storage lowercases operators, so validation does too.
        assert!(validate_operator(" EXISTS ").is_ok());
        assert!(!requires_expected("Exists"));
    }

    #[test]
    fn candidates_serialize_with_assertion_field_names() {
        let set = walk(r#"{"items":[1]}"#);
        let value = serde_json::to_value(find(&set, "$.items")).unwrap();
        assert_eq!(value["type"], serde_json::json!("array"));
        assert_eq!(value["length"], serde_json::json!(1));
        assert_eq!(value["suggest"][0]["op"], serde_json::json!("gt"));
        assert_eq!(value["suggest"][1]["expected"], Value::Null);
        assert_eq!(value["sampled"], Value::Null);
        assert_eq!(find(&set, "$.items[0]").sampled, Some(true));
        let truncated = serde_json::to_value(&set).unwrap();
        assert_eq!(truncated.get("truncated"), None);
    }
}
