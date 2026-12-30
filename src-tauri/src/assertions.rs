//! Pure response assertions.
//!
//! Mirrors `src/lib/assertions.ts`: an assertion reads the response and the
//! current variables (only for `expected` interpolation) and returns a result.
//! It never writes variables, sends requests, runs hooks or mutates the
//! response.

use crate::jsonpath;
use crate::models::{Assertion, AssertionRun, HttpResponse};
use crate::wire;
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq)]
enum ValueExpr {
    Status,
    Duration,
    Size,
    ContentType,
    Text,
    Header(String),
    Json(String),
}

#[derive(Clone, Debug, PartialEq)]
enum Expr {
    Value(ValueExpr),
    Length(ValueExpr),
}

enum Actual {
    Missing,
    Value(Value),
}

fn parse_expression(raw: &str) -> Result<Expr, String> {
    let mut parser = Parser {
        input: raw.trim(),
        pos: 0,
    };
    parser.skip_ws();
    if parser.input.is_empty() {
        return Err("expression is empty".into());
    }
    let ident = parser.parse_ident()?;
    let expr = if ident == "length" {
        parser.skip_ws();
        parser.expect_char('(')?;
        parser.skip_ws();
        let inner_ident = parser.parse_ident()?;
        let inner = parser.parse_value(inner_ident)?;
        parser.skip_ws();
        parser.expect_char(')')?;
        if matches!(
            inner,
            ValueExpr::Status | ValueExpr::Duration | ValueExpr::Size
        ) {
            return Err(
                "length() only accepts text, contentType, header or json".into(),
            );
        }
        Expr::Length(inner)
    } else {
        Expr::Value(parser.parse_value(ident)?)
    };
    parser.skip_ws();
    if parser.pos < parser.input.len() {
        return Err(format!(
            "unexpected input at: {}",
            &parser.input[parser.pos..]
        ));
    }
    Ok(expr)
}

struct Parser<'a> {
    input: &'a str,
    pos: usize,
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while let Some(ch) = self.peek() {
            if ch.is_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<char> {
        self.input[self.pos..].chars().next()
    }

    fn next_char(&mut self) -> Option<char> {
        let ch = self.peek()?;
        self.pos += ch.len_utf8();
        Some(ch)
    }

    fn expect_char(&mut self, expected: char) -> Result<(), String> {
        match self.next_char() {
            Some(ch) if ch == expected => Ok(()),
            Some(ch) => Err(format!("expected '{expected}', got '{ch}'")),
            None => Err(format!("expected '{expected}', got end of expression")),
        }
    }

    fn parse_ident(&mut self) -> Result<String, String> {
        let start = self.pos;
        while let Some(ch) = self.peek() {
            if ch.is_ascii_alphanumeric() || ch == '_' {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if self.pos == start {
            return Err("expected an expression name".into());
        }
        Ok(self.input[start..self.pos].to_string())
    }

    fn parse_string(&mut self) -> Result<String, String> {
        self.skip_ws();
        let quote = match self.next_char() {
            Some(ch @ ('"' | '\'')) => ch,
            Some(ch) => return Err(format!("expected a quoted string, got '{ch}'")),
            None => return Err("expected a quoted string".into()),
        };
        let mut out = String::new();
        while let Some(ch) = self.next_char() {
            if ch == quote {
                return Ok(out);
            }
            if ch == '\\' {
                match self.next_char() {
                    Some('n') => out.push('\n'),
                    Some('t') => out.push('\t'),
                    Some('r') => out.push('\r'),
                    Some(other) => out.push(other),
                    None => return Err("unterminated escape sequence".into()),
                }
            } else {
                out.push(ch);
            }
        }
        Err("unterminated string".into())
    }

    fn parse_value(&mut self, ident: String) -> Result<ValueExpr, String> {
        match ident.as_str() {
            "status" => Ok(ValueExpr::Status),
            "duration" => Ok(ValueExpr::Duration),
            "size" => Ok(ValueExpr::Size),
            "contentType" => Ok(ValueExpr::ContentType),
            "text" => Ok(ValueExpr::Text),
            "header" => {
                self.skip_ws();
                self.expect_char('(')?;
                let name = self.parse_string()?;
                self.skip_ws();
                self.expect_char(')')?;
                if name.trim().is_empty() {
                    return Err("header() requires a header name".into());
                }
                Ok(ValueExpr::Header(name))
            }
            "json" => {
                self.skip_ws();
                self.expect_char('(')?;
                self.skip_ws();
                let path = if self.peek() == Some(')') {
                    "$".to_string()
                } else {
                    let path = self.parse_string()?;
                    self.skip_ws();
                    path
                };
                self.expect_char(')')?;
                let path = path.trim();
                Ok(ValueExpr::Json(if path.is_empty() {
                    "$".to_string()
                } else {
                    path.to_string()
                }))
            }
            other => Err(format!("unknown expression: {other}")),
        }
    }
}

/// A bare assertion left side (no operator), reused by CLI `--pick` so a
/// selector and an assertion evaluate identically.
#[derive(Debug)]
pub struct LeafExpr(Expr);

impl LeafExpr {
    pub fn parse(raw: &str) -> Result<Self, String> {
        parse_expression(raw).map(Self)
    }

    pub fn needs_json(&self) -> bool {
        matches!(
            &self.0,
            Expr::Value(ValueExpr::Json(_)) | Expr::Length(ValueExpr::Json(_))
        )
    }

    pub fn eval(&self, response: &HttpResponse) -> Result<Option<Value>, String> {
        match eval_expr(&self.0, response)? {
            Actual::Missing => Ok(None),
            Actual::Value(value) => Ok(Some(value)),
        }
    }
}

fn eval_expr(expr: &Expr, response: &HttpResponse) -> Result<Actual, String> {
    match expr {
        Expr::Value(value) => eval_value(value, response),
        Expr::Length(inner) => match eval_value(inner, response)? {
            Actual::Missing => Ok(Actual::Missing),
            Actual::Value(Value::String(text)) => Ok(Actual::Value(Value::Number(
                (text.chars().count() as u64).into(),
            ))),
            Actual::Value(Value::Array(items)) => Ok(Actual::Value(Value::Number(
                (items.len() as u64).into(),
            ))),
            Actual::Value(Value::Object(map)) => Ok(Actual::Value(Value::Number(
                (map.len() as u64).into(),
            ))),
            Actual::Value(other) => Err(format!(
                "length() requires a string, array or object, got {}",
                display_value(&other)
            )),
        },
    }
}

fn eval_value(value: &ValueExpr, response: &HttpResponse) -> Result<Actual, String> {
    match value {
        ValueExpr::Status => Ok(Actual::Value(Value::Number(
            (response.status as u64).into(),
        ))),
        ValueExpr::Duration => Ok(Actual::Value(Value::Number(response.time_ms.into()))),
        ValueExpr::Size => Ok(Actual::Value(Value::Number(response.size.into()))),
        ValueExpr::ContentType => Ok(match &response.content_type {
            Some(content_type) => Actual::Value(Value::String(content_type.clone())),
            None => Actual::Missing,
        }),
        ValueExpr::Text => Ok(match &response.body_text {
            Some(text) => Actual::Value(Value::String(text.clone())),
            None => Actual::Missing,
        }),
        ValueExpr::Header(name) => {
            let wanted = name.trim();
            let values: Vec<Value> = response
                .headers
                .iter()
                .filter(|(key, _)| key.eq_ignore_ascii_case(wanted))
                .map(|(_, value)| Value::String(value.clone()))
                .collect();
            Ok(match values.len() {
                0 => Actual::Missing,
                1 => Actual::Value(values.into_iter().next().expect("one value")),
                _ => Actual::Value(Value::Array(values)),
            })
        }
        ValueExpr::Json(path) => {
            let Some(text) = &response.body_text else {
                return Err("Response has no body".into());
            };
            let root: Value =
                serde_json::from_str(text).map_err(|_| "Response body is not valid JSON".to_string())?;
            let values = jsonpath::query(&root, path);
            Ok(match values.len() {
                0 => Actual::Missing,
                1 => Actual::Value(values[0].clone()),
                _ => Actual::Value(Value::Array(
                    values.into_iter().cloned().collect(),
                )),
            })
        }
    }
}

fn scalar_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Null => Some("null".into()),
        _ => None,
    }
}

fn display_value(value: &Value) -> String {
    match value {
        Value::String(text) => {
            serde_json::to_string(text).unwrap_or_else(|_| format!("\"{text}\""))
        }
        Value::Null => "null".into(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        other => serde_json::to_string(other).unwrap_or_else(|_| "?".into()),
    }
}

fn display_expected(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return serde_json::to_string(raw).unwrap_or_else(|_| "\"\"".into());
    }
    if trimmed.parse::<f64>().is_ok() || matches!(trimmed, "true" | "false" | "null") {
        return trimmed.to_string();
    }
    if (trimmed.starts_with('{') || trimmed.starts_with('['))
        && serde_json::from_str::<Value>(trimmed).is_ok()
    {
        return trimmed.to_string();
    }
    serde_json::to_string(raw).unwrap_or_else(|_| format!("\"{raw}\""))
}

/// Parses a value expression without evaluating it, so writers can reject a
/// typo before it reaches a file. Shares the parser the evaluator uses, so a
/// string accepted here is a string `evaluate_all` can run.
pub fn check_expression(raw: &str) -> Result<(), String> {
    parse_expression(raw).map(|_| ())
}

fn validate_operator(operator: &str) -> Result<(), String> {
    match operator {
        "exists" | "notExists" | "equals" | "notEquals" | "contains" | "notContains"
        | "matches" | "gt" | "gte" | "lt" | "lte" => Ok(()),
        other => Err(format!("Unknown operator: {other}")),
    }
}

fn value_matches_expected(value: &Value, expected: &str) -> Result<bool, String> {
    match value {
        Value::Object(_) | Value::Array(_) => {
            let parsed: Value = serde_json::from_str(expected.trim()).map_err(|_| {
                "expected must be valid JSON for object/array comparison".to_string()
            })?;
            Ok(value == &parsed)
        }
        _ => Ok(scalar_text(value).unwrap_or_default() == expected),
    }
}

fn value_contains(value: &Value, expected: &str) -> Result<bool, String> {
    match value {
        Value::String(text) => Ok(text.contains(expected)),
        Value::Array(items) => {
            for item in items {
                if value_matches_expected(item, expected)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        _ => Err(format!(
            "contains requires a string or array, got {}",
            display_value(value)
        )),
    }
}

fn value_matches(value: &Value, expected: &str) -> Result<bool, String> {
    let Some(text) = scalar_text(value) else {
        return Err(format!(
            "matches requires a scalar value, got {}",
            display_value(value)
        ));
    };
    let regex = Regex::new(expected).map_err(|error| format!("Invalid regex: {error}"))?;
    Ok(regex.is_match(&text))
}

fn numeric_comparable(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => Some(text.chars().count() as f64),
        Value::Array(items) => Some(items.len() as f64),
        _ => None,
    }
}

fn compare_numeric(value: &Value, expected: &str, operator: &str) -> Result<bool, String> {
    let expected_number: f64 = expected
        .trim()
        .parse()
        .ok()
        .filter(|number: &f64| number.is_finite())
        .ok_or_else(|| "expected must be a number".to_string())?;
    let actual_number = numeric_comparable(value).ok_or_else(|| {
        format!(
            "{operator} requires a number, string or array, got {}",
            display_value(value)
        )
    })?;
    Ok(match operator {
        "gt" => actual_number > expected_number,
        "gte" => actual_number >= expected_number,
        "lt" => actual_number < expected_number,
        "lte" => actual_number <= expected_number,
        _ => false,
    })
}

fn failure_message(
    operator: &str,
    actual: &str,
    expected: &str,
    expected_display: &str,
) -> String {
    match operator {
        "equals" => format!("expected {expected_display}, got {actual}"),
        "notEquals" => format!("expected not {expected_display}, got {actual}"),
        "contains" => format!("expected to contain {expected_display}, got {actual}"),
        "notContains" => format!(
            "expected not to contain {expected_display}, got {actual}"
        ),
        "matches" => format!("expected to match {expected_display}, got {actual}"),
        "gt" => format!("expected > {expected_display}, got {actual}"),
        "gte" => format!("expected >= {expected_display}, got {actual}"),
        "lt" => format!("expected < {expected_display}, got {actual}"),
        "lte" => format!("expected <= {expected_display}, got {actual}"),
        _ => format!("expected {expected}, got {actual}"),
    }
}

fn format_expression(assertion: &Assertion) -> String {
    let left = assertion.expression.trim();
    let operator = assertion.operator.trim();
    if matches!(operator, "exists" | "notExists") {
        format!("{left} {operator}")
    } else {
        format!(
            "{left} {operator} {}",
            display_expected(&assertion.expected)
        )
    }
}

fn evaluate_one(
    assertion: &Assertion,
    response: &HttpResponse,
    variables: &HashMap<String, String>,
) -> AssertionRun {
    let left = assertion.expression.trim();
    let operator = assertion.operator.trim();
    let name = if assertion.name.trim().is_empty() {
        "Untitled assertion".to_string()
    } else {
        assertion.name.clone()
    };
    let mut run = AssertionRun {
        assertion_id: assertion.id.clone(),
        name,
        expression: format_expression(assertion),
        status: "skipped".into(),
        actual: None,
        expected: None,
        message: None,
    };
    if !assertion.enabled {
        run.message = Some("Disabled".into());
        return run;
    }
    if let Err(error) = validate_operator(operator) {
        run.status = "failed".into();
        run.message = Some(error);
        return run;
    }
    let expression = match parse_expression(left) {
        Ok(expression) => expression,
        Err(error) => {
            run.status = "failed".into();
            run.message = Some(format!("Invalid expression: {error}"));
            return run;
        }
    };
    let uses_expected = !matches!(operator, "exists" | "notExists");
    let mut expected = assertion.expected.clone();
    let mut expected_display: Option<String> = None;
    if uses_expected {
        let mut missing = Vec::new();
        expected = wire::interpolate(&assertion.expected, variables, &mut missing);
        let display = display_expected(&expected);
        run.expected = Some(display.clone());
        run.expression = format!("{left} {operator} {display}");
        if !missing.is_empty() {
            run.status = "failed".into();
            run.message = Some(format!("Unresolved variable: {}", missing.join(", ")));
            return run;
        }
        expected_display = Some(display);
    } else {
        run.expression = format!("{left} {operator}");
    }

    let actual = match eval_expr(&expression, response) {
        Ok(actual) => actual,
        Err(error) => {
            run.status = "failed".into();
            run.message = Some(error);
            return run;
        }
    };
    let value = match actual {
        Actual::Missing => {
            if operator == "notExists" {
                run.status = "ok".into();
            } else {
                run.status = "failed".into();
                run.message = Some(format!("Not found: {left}"));
            }
            return run;
        }
        Actual::Value(value) => value,
    };
    let actual_display = display_value(&value);
    run.actual = Some(actual_display.clone());
    if operator == "notExists" {
        run.status = "failed".into();
        run.message = Some(format!("Expected not to exist, got {actual_display}"));
        return run;
    }
    let outcome = match operator {
        "exists" => Ok(true),
        "equals" => value_matches_expected(&value, &expected),
        "notEquals" => value_matches_expected(&value, &expected).map(|matched| !matched),
        "contains" => value_contains(&value, &expected),
        "notContains" => value_contains(&value, &expected).map(|matched| !matched),
        "matches" => value_matches(&value, &expected),
        "gt" | "gte" | "lt" | "lte" => compare_numeric(&value, &expected, operator),
        _ => unreachable!("operator validated above"),
    };
    match outcome {
        Ok(true) => {
            run.status = "ok".into();
        }
        Ok(false) => {
            run.status = "failed".into();
            run.message = Some(failure_message(
                operator,
                &actual_display,
                &expected,
                expected_display.as_deref().unwrap_or(""),
            ));
        }
        Err(error) => {
            run.status = "failed".into();
            run.message = Some(error);
        }
    }
    run
}

pub fn evaluate_all(
    assertions: &[Assertion],
    response: &HttpResponse,
    variables: &HashMap<String, String>,
) -> Vec<AssertionRun> {
    assertions
        .iter()
        .map(|assertion| evaluate_one(assertion, response, variables))
        .collect()
}

/// Failure summary used by flow step errors and CLI exit messages.
pub fn failure_summary(run: &AssertionRun) -> String {
    format!(
        "Assertion \"{}\" failed: {}",
        run.name,
        run.message.clone().unwrap_or_else(|| run.expression.clone())
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn response(body: &str) -> HttpResponse {
        HttpResponse {
            request_id: "req_test".into(),
            ok: true,
            status: 200,
            status_text: "OK".into(),
            http_version: "HTTP/2".into(),
            headers: vec![
                ("Content-Type".into(), "application/json; charset=utf-8".into()),
                ("X-Tag".into(), "a".into()),
                ("X-Tag".into(), "b".into()),
            ],
            body_text: Some(body.into()),
            body_base64: None,
            content_type: Some("application/json; charset=utf-8".into()),
            size: 1234,
            time_ms: 186,
            header_time_ms: 100,
            final_url: "https://api.test/orders".into(),
            truncated: false,
            cookies: vec![],
            cookie_jar: None,
            error: None,
        }
    }

    fn assertion(expression: &str, operator: &str, expected: &str) -> Assertion {
        Assertion {
            id: "ast_1".into(),
            name: "test".into(),
            enabled: true,
            expression: expression.into(),
            operator: operator.into(),
            expected: expected.into(),
        }
    }

    #[test]
    fn evaluates_builtin_expressions() {
        let body = r#"{"code":0,"data":{"status":"PAID","items":[{"id":1},{"id":2}],"empty":[]},"tags":["ok","done"]}"#;
        let response = response(body);
        let vars = HashMap::new();
        let cases = [
            ("status", "equals", "200", "ok"),
            ("duration", "lt", "500", "ok"),
            ("size", "gte", "1000", "ok"),
            ("contentType", "contains", "json", "ok"),
            ("text", "contains", "PAID", "ok"),
            (r#"header("content-type")"#, "contains", "application/json", "ok"),
            (r#"header("x-tag")"#, "contains", "b", "ok"),
            (r#"json("$.code")"#, "equals", "0", "ok"),
            (r#"json("$.data.status")"#, "equals", "PAID", "ok"),
            (r#"json("$.data.status")"#, "equals", "PENDING", "failed"),
            (r#"json("$.data.items[*].id")"#, "equals", "[1,2]", "ok"),
            (r#"json("$.data.items[*].id")"#, "contains", "2", "ok"),
            (r#"json("$.data.items")"#, "gt", "0", "ok"),
            (r#"length(json("$.data.items"))"#, "equals", "2", "ok"),
            (r#"length(text)"#, "gt", "10", "ok"),
            (r#"json("$.tags")"#, "contains", "ok", "ok"),
            (r#"json("$.data.empty")"#, "notExists", "", "failed"),
            (r#"json("$.missing")"#, "notExists", "", "ok"),
            (r#"json("$.missing")"#, "equals", "0", "failed"),
            (r#"json("$.data.status")"#, "matches", "^P.ID$", "ok"),
        ];
        for (expression, operator, expected, status) in cases {
            let run = evaluate_one(&assertion(expression, operator, expected), &response, &vars);
            assert_eq!(run.status, status, "{expression} {operator} {expected}: {:?}", run.message);
        }
    }

    #[test]
    fn interpolates_expected_and_rejects_unknown_variables() {
        let response = response(r#"{"id":"ord_1"}"#);
        let mut vars = HashMap::new();
        vars.insert("id".to_string(), "ord_1".to_string());
        let run = evaluate_one(&assertion(r#"json("$.id")"#, "equals", "{{id}}"), &response, &vars);
        assert_eq!(run.status, "ok");
        assert_eq!(run.expression, r#"json("$.id") equals "ord_1""#);

        let missing = evaluate_one(
            &assertion(r#"json("$.id")"#, "equals", "{{missing}}"),
            &response,
            &vars,
        );
        assert_eq!(missing.status, "failed");
        assert!(missing.message.unwrap().contains("Unresolved variable"));
    }

    #[test]
    fn rejects_bad_expressions_and_length_on_numbers() {
        let response = response("{}");
        let vars = HashMap::new();
        for expression in ["", "nope", "json(", "length(status)", r#"header("")"#] {
            let run = evaluate_one(&assertion(expression, "equals", "0"), &response, &vars);
            assert_eq!(run.status, "failed", "{expression}");
            assert!(run.message.is_some());
        }
    }

    #[test]
    fn disabled_assertions_are_skipped_without_evaluating() {
        let response = response("not json");
        let mut item = assertion(r#"json("$.code")"#, "equals", "0");
        item.enabled = false;
        let run = evaluate_one(&item, &response, &HashMap::new());
        assert_eq!(run.status, "skipped");
        assert_eq!(run.actual, None);
    }

    #[test]
    fn invalid_json_body_fails_body_assertions() {
        let response = response("plain text");
        let run = evaluate_one(
            &assertion(r#"json("$.code")"#, "exists", ""),
            &response,
            &HashMap::new(),
        );
        assert_eq!(run.status, "failed");
        assert_eq!(run.message.as_deref(), Some("Response body is not valid JSON"));
    }

    #[test]
    fn result_serializes_expected_shape() {
        let response = response(r#"{"code":0}"#);
        let run = evaluate_one(
            &assertion(r#"json("$.code")"#, "equals", "1"),
            &response,
            &HashMap::new(),
        );
        let value = serde_json::to_value(&run).unwrap();
        assert_eq!(value["status"], json!("failed"));
        assert_eq!(value["actual"], json!("0"));
        assert_eq!(value["expected"], json!("1"));
        assert_eq!(value["expression"], json!(r#"json("$.code") equals 1"#));
    }
}
