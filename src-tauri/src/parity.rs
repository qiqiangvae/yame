//! Shared golden fixtures for the TypeScript/Rust duplicated semantics.
//! `scripts/parity-e2e.mjs` runs the same `e2e/parity/cases.json` against the TS modules.

#[cfg(test)]
mod tests {
    use crate::assertions;
    use crate::jsonpath;
    use crate::models::{
        AppConfig, Assertion, Environment, FlowNode, HttpResponse, RequestNode, RequestOps,
        WorkspaceData,
    };
    use crate::wire::{self, WireOverrides};
    use serde_json::Value;
    use std::collections::HashMap;

    const CASES: &str = include_str!("../../e2e/parity/cases.json");

    /// Serializing a request writes `description: null`; the fixtures leave
    /// absent optional fields out.
    fn strip_nulls(value: &Value) -> Value {
        match value {
            Value::Object(map) => Value::Object(
                map.iter()
                    .filter(|(_, value)| !value.is_null())
                    .map(|(key, value)| (key.clone(), strip_nulls(value)))
                    .collect(),
            ),
            Value::Array(items) => Value::Array(items.iter().map(strip_nulls).collect()),
            other => other.clone(),
        }
    }

    fn cases() -> Value {
        serde_json::from_str(CASES).expect("valid parity cases")
    }

    #[test]
    fn jsonpath_matches_shared_cases() {
        let cases = cases();
        for item in cases["jsonpath"].as_array().expect("jsonpath cases") {
            let data = &item["data"];
            let path = item["path"].as_str().unwrap_or_default();
            let actual: Vec<String> = jsonpath::query(data, path)
                .into_iter()
                .map(jsonpath::stringify)
                .collect();
            let expected: Vec<String> = item["expected"]
                .as_array()
                .expect("expected array")
                .iter()
                .map(|value| value.as_str().unwrap_or_default().to_string())
                .collect();
            assert_eq!(actual, expected, "jsonpath {path}");
        }
    }

    #[test]
    fn assertions_match_shared_cases() {
        let cases = cases();
        let response: HttpResponse =
            serde_json::from_value(cases["assertions"]["response"].clone()).expect("response");
        let variables: HashMap<String, String> = cases["assertions"]["variables"]
            .as_object()
            .expect("variables")
            .iter()
            .map(|(key, value)| (key.clone(), value.as_str().unwrap_or_default().to_string()))
            .collect();
        for item in cases["assertions"]["cases"].as_array().expect("assertion cases") {
            let assertion = Assertion {
                id: "ast_1".into(),
                name: "test".into(),
                enabled: true,
                expression: item["expression"].as_str().unwrap_or_default().to_string(),
                operator: item["operator"].as_str().unwrap_or_default().to_string(),
                expected: item["expected"].as_str().unwrap_or_default().to_string(),
            };
            let runs = assertions::evaluate_all(&[assertion], &response, &variables);
            assert_eq!(
                runs[0].status,
                item["status"].as_str().unwrap_or_default(),
                "assertion {} {}",
                item["expression"].as_str().unwrap_or_default(),
                item["operator"].as_str().unwrap_or_default()
            );
        }
    }

    #[test]
    fn wire_matches_shared_cases() {
        let cases = cases();
        for item in cases["wire"].as_array().expect("wire cases") {
            let name = item["name"].as_str().unwrap_or_default();
            let env: Option<Environment> = if item["env"].is_null() {
                None
            } else {
                Some(serde_json::from_value(item["env"].clone()).expect("env"))
            };
            let request: RequestNode =
                serde_json::from_value(item["request"].clone()).expect("request");
            let config: AppConfig = serde_json::from_value(
                serde_json::json!({ "request": item["defaults"].clone() }),
            )
            .expect("config");
            let variables = wire::env_variables(env.as_ref());
            let overrides = WireOverrides {
                oauth_token: item["oauthToken"].as_str().map(str::to_string),
                ..Default::default()
            };
            let (input, missing) = wire::build_send_input_with_variables(
                &request,
                &variables,
                &config,
                "req_parity",
                overrides,
            )
            .expect("wire request");
            let expected = &item["expected"];
            assert_eq!(input.method, expected["method"].as_str().unwrap(), "{name}: method");
            assert_eq!(input.url, expected["url"].as_str().unwrap(), "{name}: url");
            let headers: Vec<(String, String)> = input
                .headers
                .iter()
                .filter(|header| header.enabled)
                .map(|header| (header.key.clone(), header.value.clone()))
                .collect();
            let expected_headers: Vec<(String, String)> = expected["headers"]
                .as_array()
                .expect("headers")
                .iter()
                .map(|pair| {
                    (
                        pair[0].as_str().unwrap_or_default().to_string(),
                        pair[1].as_str().unwrap_or_default().to_string(),
                    )
                })
                .collect();
            assert_eq!(headers, expected_headers, "{name}: headers");
            assert_eq!(input.body.kind, expected["bodyKind"].as_str().unwrap(), "{name}: body kind");
            assert_eq!(
                input.body.raw.clone().unwrap_or_default(),
                expected["bodyRaw"].as_str().unwrap_or_default(),
                "{name}: body raw"
            );
            let expected_missing: Vec<String> = expected["missing"]
                .as_array()
                .expect("missing")
                .iter()
                .map(|value| value.as_str().unwrap_or_default().to_string())
                .collect();
            assert_eq!(missing, expected_missing, "{name}: missing");
        }
    }

    /// `--ops` is Rust-only (no TypeScript twin), but its semantics belong in
    /// the shared fixture so the error classes and list rules are pinned next
    /// to the rest of the request behaviour.
    #[test]
    fn request_ops_match_shared_cases() {
        let cases = cases();
        let fixture = &cases["requestOps"];
        let base = &fixture["base"];
        for item in fixture["cases"].as_array().expect("request ops cases") {
            let name = item["name"].as_str().unwrap_or_default();
            let ops: RequestOps = serde_json::from_value(item["ops"].clone()).expect("ops");
            let request = item.get("request").unwrap_or(base);
            let result = crate::storage::apply_ops_json(request, ops);
            match item["error"].as_str() {
                Some(kind) => {
                    let error = result.err().unwrap_or_else(|| panic!("{name}: expected {kind}"));
                    let prefix = match kind {
                        "invalid" => crate::storage::OPS_INVALID,
                        "no-match" => crate::storage::OPS_NO_MATCH,
                        other => panic!("{name}: unknown fixture error {other}"),
                    };
                    assert!(error.starts_with(prefix), "{name}: {error}");
                }
                None => {
                    let value = result.unwrap_or_else(|e| panic!("{name}: {e}"));
                    let expected = &item["expected"];
                    for field in ["headers", "params", "assertions"] {
                        if !expected[field].is_null() {
                            assert_eq!(
                                strip_nulls(&value[field]),
                                strip_nulls(&expected[field]),
                                "{name}: {field}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[tokio::test]
    async fn flow_matches_shared_cases() {
        let cases = cases();
        let flow_case = &cases["flow"];
        let data: WorkspaceData =
            serde_json::from_value(flow_case["data"].clone()).expect("workspace data");
        let flow: FlowNode =
            serde_json::from_value(flow_case["flow"].clone()).expect("flow");
        let state = crate::state::AppState {
            root: std::env::temp_dir().join("yame-parity-flow"),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        };
        let result = crate::flow::run_flow(
            &state,
            &data,
            &flow,
            None,
            &std::collections::BTreeMap::new(),
            WireOverrides::default(),
            crate::flow::FlowRunMode::Stop,
            0,
            None,
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(
            result.status,
            flow_case["expected"]["status"].as_str().unwrap(),
            "flow status"
        );
        let statuses: Vec<String> = result.steps.into_iter().map(|step| step.status).collect();
        let expected: Vec<String> = flow_case["expected"]["stepStatuses"]
            .as_array()
            .expect("step statuses")
            .iter()
            .map(|value| value.as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(statuses, expected, "flow step statuses");
    }

    #[test]
    fn curl_matches_shared_cases() {
        let cases = cases();
        for item in cases["curl"].as_array().expect("curl cases") {
            let name = item["name"].as_str().unwrap_or_default();
            let input = item["input"].as_str().unwrap_or_default();
            let actual = match crate::curl::parse_curl(input) {
                Err(error) => {
                    let mut map = serde_json::Map::new();
                    map.insert("code".into(), serde_json::json!(error.code_name()));
                    if let Some(arg) = error.arg {
                        map.insert("arg".into(), serde_json::json!(arg));
                    }
                    serde_json::json!({ "error": map })
                }
                Ok(request) => serde_json::json!({
                    "method": request.method,
                    "url": request.url,
                    "headers": request
                        .headers
                        .iter()
                        .map(|header| serde_json::json!([header.key, header.value, header.enabled]))
                        .collect::<Vec<_>>(),
                    "body": {
                        "type": request.body.body_type,
                        "raw": request.body.raw,
                        "form": request
                            .body
                            .form
                            .iter()
                            .map(|field| serde_json::json!([field.key, field.value, field.field_type]))
                            .collect::<Vec<_>>(),
                        "filePath": request.body.file_path,
                    },
                    "auth": {
                        "type": request.auth.auth_type,
                        "addTo": request.auth.add_to,
                        "username": request.auth.username,
                        "password": request.auth.password,
                    },
                }),
            };
            let expected = match item.get("error") {
                Some(error) => serde_json::json!({ "error": error }),
                None => item["expected"].clone(),
            };
            assert_eq!(actual, expected, "curl: {name}");
        }
    }

    /// `src/lib/textDiff.ts` runs the same cases; the normalisation rule cannot
    /// be shared as code, so the corpus is what keeps the two from drifting.
    #[test]
    fn text_diff_matches_shared_cases() {
        let cases = cases();
        for item in cases["diff"].as_array().expect("diff cases") {
            let name = item["name"].as_str().unwrap_or_default();
            let left = item["left"].as_str().unwrap_or_default();
            let right = item["right"].as_str().unwrap_or_default();
            let diff = crate::text_diff::diff_body(left, right);
            assert_eq!(diff.canonical, item["canonical"].as_bool().unwrap_or_default(), "canonical: {name}");
            assert_eq!(diff.raw, item["raw"].as_bool().unwrap_or_default(), "raw: {name}");
            assert_eq!(diff.added, item["added"].as_u64().unwrap_or_default() as usize, "added: {name}");
            assert_eq!(diff.removed, item["removed"].as_u64().unwrap_or_default() as usize, "removed: {name}");
            assert_eq!(diff.equal, item["equal"].as_u64().unwrap_or_default() as usize, "equal: {name}");
            assert_eq!(diff.same, item["same"].as_bool().unwrap_or_default(), "same: {name}");
        }
    }
}
