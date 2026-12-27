//! Flow execution for the CLI.
//!
//! Mirrors `src/lib/flow.ts`: steps run in order against one in-memory
//! variable set seeded from the environment. Writes never persist. Any hook
//! that reports `warn` or `error` fails its step unless `continueOnError` is
//! set, and in the default `stop` mode a failed step stops the flow.
//!
//! `FlowRunMode::Continue` maps to the app's "continue on error" batch
//! setting: a failed *assertion* does not stop the run, while a transport
//! failure, a failing hook or a missing request still does — the rest of the
//! run has nothing to stand on in those cases.
//!
//! `script` hooks are a browser Worker feature and are rejected here.

use crate::assertions;
use crate::http;
use crate::jsonpath;
use crate::models::*;
use crate::state::AppState;
use crate::wire::{self, WireOverrides};
use serde_json::Value;
use std::collections::HashMap;
use std::time::Instant;

/// How a failed step affects the rest of the flow. Mirrors the app's
/// `FlowRunMode` and the "Run flows" batch actions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlowRunMode {
    /// Stop at the first failed step; later steps are `skipped`.
    Stop,
    /// Keep going after a failed assertion. Every step is attempted, the run
    /// still reports `failed` if any step failed.
    Continue,
}

impl FlowRunMode {
    /// Whether a failure stops the run. Only a failed assertion is survivable:
    /// a dead host or a failing hook leaves later steps without the variables
    /// they may depend on.
    fn halts(self, assertion_failure: bool) -> bool {
        match self {
            Self::Stop => true,
            Self::Continue => !assertion_failure,
        }
    }
}

pub async fn run_flow(
    state: &AppState,
    data: &WorkspaceData,
    flow: &FlowNode,
    env_name: Option<&str>,
    overrides: WireOverrides,
    mode: FlowRunMode,
    from: usize,
) -> Result<FlowRunResult, String> {
    let from = from.min(flow.steps.len());
    let env = match env_name {
        Some(name) => Some(
            data.environments
                .iter()
                .find(|item| item.name == name || item.id == name)
                .ok_or_else(|| format!("Environment not found: {name}"))?,
        ),
        None => wire::active_environment(data),
    };
    let mut variables = wire::env_variables(env);
    let scope = crate::cookies::CookieScope::Workspace(data.workspace.id.clone());
    let mut steps = Vec::new();
    let mut status = "ok";
    let mut stopped: Option<String> = None;

    for (index, step) in flow.steps.iter().enumerate() {
        let request = find_request(&data.tree, &step.request_id);
        if index < from {
            steps.push(FlowStepRun {
                request_id: step.request_id.clone(),
                request_name: request.map(|item| item.name.clone()).unwrap_or_else(|| step.request_id.clone()),
                status: "skipped".into(),
                sent_request: None,
                response: None,
                hooks: Vec::new(),
                assertions: Vec::new(),
                error: Some(format!("Skipped — the run started at step {}", from + 1)),
                duration_ms: 0,
            });
            continue;
        }
        if let Some(reason) = &stopped {
            steps.push(FlowStepRun {
                request_id: step.request_id.clone(),
                request_name: request.map(|item| item.name.clone()).unwrap_or_else(|| step.request_id.clone()),
                status: "skipped".into(),
                sent_request: None,
                response: None,
                hooks: Vec::new(),
                assertions: Vec::new(),
                error: Some(reason.clone()),
                duration_ms: 0,
            });
            continue;
        }
        let Some(request) = request else {
            let reason = format!("Request not found: {}", step.request_id);
            status = "failed";
            stopped = Some(reason.clone());
            steps.push(FlowStepRun {
                request_id: step.request_id.clone(),
                request_name: step.request_id.clone(),
                status: "failed".into(),
                sent_request: None,
                response: None,
                hooks: Vec::new(),
                assertions: Vec::new(),
                error: Some(reason),
                duration_ms: 0,
            });
            continue;
        };

        let started = Instant::now();
        let mut hooks = Vec::new();
        let mut failure: Option<String> = None;

        for (hook, global) in ordered_hooks(data, request, "pre") {
            let run = execute_hook(state, &scope, data, &mut variables, hook, global, "pre", None, overrides.clone()).await;
            let stop = fails_step(&run, hook);
            let reason = if stop { Some(hook_failure(hook, &run)) } else { None };
            hooks.push(run);
            if let Some(reason) = reason {
                failure = Some(reason);
                break;
            }
        }

        let mut response = None;
        let mut sent_request = None;
        if failure.is_none() {
            let mut step_overrides = overrides.clone();
            match crate::oauth::ensure_token_for_auth(
                state,
                &data.workspace.id,
                &request.auth,
                &variables,
            )
            .await
            {
                Ok(token) => step_overrides.oauth_token = token,
                Err(error) => failure = Some(error),
            }
            if failure.is_none() {
                let (input, _missing) = wire::build_send_input_with_variables(
                    request,
                    &variables,
                    &state.config(),
                    &request.id,
                    step_overrides,
                )?;
                sent_request = Some(input.clone());
                let received = http::execute(state, scope.clone(), input).await;
                if let Some(error) = &received.error {
                    failure = Some(error.message.clone());
                }
                response = Some(received);
            }
        }

        if failure.is_none() {
            let main_response = response.as_ref().expect("response set above");
            for (hook, global) in ordered_hooks(data, request, "post") {
                let run = execute_hook(state, &scope, data, &mut variables, hook, global, "post", Some(main_response), overrides.clone()).await;
                let stop = fails_step(&run, hook);
                let reason = if stop { Some(hook_failure(hook, &run)) } else { None };
                hooks.push(run);
                if let Some(reason) = reason {
                    failure = Some(reason);
                    break;
                }
            }
        }

        let mut assertion_runs = Vec::new();
        let mut assertion_failed = false;
        if let Some(received) = response.as_ref() {
            if received.error.is_none() {
                assertion_runs = assertions::evaluate_all(&request.assertions, received, &variables);
                if failure.is_none() {
                    if let Some(failed) = assertion_runs.iter().find(|run| run.status == "failed") {
                        assertion_failed = true;
                        failure = Some(assertions::failure_summary(failed));
                    }
                }
            }
        }

        if let Some(reason) = &failure {
            status = "failed";
            if mode.halts(assertion_failed) {
                stopped = Some(reason.clone());
            }
        }
        steps.push(FlowStepRun {
            request_id: request.id.clone(),
            request_name: request.name.clone(),
            status: if failure.is_some() { "failed".into() } else { "ok".into() },
            sent_request,
            response,
            hooks,
            assertions: assertion_runs,
            error: failure,
            duration_ms: started.elapsed().as_millis() as u64,
        });
    }

    Ok(FlowRunResult {
        flow_id: flow.id.clone(),
        flow_name: flow.name.clone(),
        status: status.into(),
        mode: match mode {
            FlowRunMode::Stop => "stop".into(),
            FlowRunMode::Continue => "continue".into(),
        },
        from_step: from + 1,
        steps,
        variables: variables.into_iter().collect(),
    })
}

fn fails_step(run: &FlowHookRun, hook: &Hook) -> bool {
    matches!(run.status.as_str(), "error" | "warn") && !hook.continue_on_error
}

fn hook_failure(hook: &Hook, run: &FlowHookRun) -> String {
    match &run.error {
        Some(error) => format!("Hook \"{}\" failed: {error}", hook.name),
        None => format!(
            "Hook \"{}\" {}: {}",
            hook.name,
            run.status,
            run.message.clone().unwrap_or_default()
        ),
    }
}

fn find_request<'a>(tree: &'a [TreeNode], id: &str) -> Option<&'a RequestNode> {
    for node in tree {
        match node {
            TreeNode::Request(request) => {
                if request.id == id {
                    return Some(request);
                }
            }
            TreeNode::Folder(container) => {
                if let Some(found) = find_request(&container.children, id) {
                    return Some(found);
                }
            }
            TreeNode::Flow(_) => {}
        }
    }
    None
}

fn ordered_hooks<'a>(
    data: &'a WorkspaceData,
    request: &'a RequestNode,
    timing: &str,
) -> Vec<(&'a Hook, bool)> {
    let disabled = &request.disabled_global_hook_ids;
    let globals = data
        .hooks
        .iter()
        .filter(|hook| hook.timing == timing && !disabled.contains(&hook.id))
        .map(|hook| (hook, true));
    let locals = request
        .hooks
        .iter()
        .filter(|hook| hook.timing == timing)
        .map(|hook| (hook, false));
    if timing == "pre" {
        globals.chain(locals).collect()
    } else {
        locals.chain(globals).collect()
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_hook(
    state: &AppState,
    scope: &crate::cookies::CookieScope,
    data: &WorkspaceData,
    variables: &mut HashMap<String, String>,
    hook: &Hook,
    global: bool,
    timing: &str,
    main_response: Option<&HttpResponse>,
    overrides: WireOverrides,
) -> FlowHookRun {
    let started = Instant::now();
    let mut run = FlowHookRun {
        hook_id: hook.id.clone(),
        name: hook.name.clone(),
        timing: timing.into(),
        hook_type: hook.hook_type.clone(),
        global,
        status: "ok".into(),
        message: None,
        error: None,
        writes: Vec::new(),
        duration_ms: 0,
    };
    if !hook.enabled {
        run.status = "skipped".into();
        run.message = Some("Hook is disabled".into());
        return run;
    }

    let outcome: Result<FlowHookRun, String> = match hook.hook_type.as_str() {
        "script" => Err(
            "script hooks run in the Yame app; yame-cli supports extract and request hooks only"
                .into(),
        ),
        "oauth" => {
            if timing != "pre" {
                Err("OAuth hooks only run before the request".into())
            } else {
                let variable = hook.variable.trim().to_string();
                if variable.is_empty() {
                    Err("OAuth hook has no variable to write the token to".into())
                } else {
                    let input = crate::oauth::request_input_for_hook(
                        &data.workspace.id,
                        &hook.oauth2,
                        variables,
                    );
                    let grant = input.config.grant_type.clone();
                    match crate::oauth::ensure_token(state, input).await {
                        Err(error) => {
                            if grant == "authorization_code" {
                                Err(format!(
                                    "{error} Fetch a token in the Yame app first; OAuth hooks cannot open a browser."
                                ))
                            } else {
                                Err(error)
                            }
                        }
                        Ok(token) => {
                            variables.insert(variable.clone(), token.access_token.clone());
                            let mut next = run.clone();
                            next.writes = mask(vec![FlowVariableWrite {
                                key: variable,
                                value: token.access_token,
                                secret: true,
                            }]);
                            next.message = Some(writes_summary(&next.writes));
                            Ok(next)
                        }
                    }
                }
            }
        }
        "extract" => {
            if timing != "post" {
                Err("Extract hooks only run after the response".into())
            } else {
                match main_response {
                    None => Err("Extract hook has no response to read".into()),
                    Some(response) => match extract(response, &hook.extractions, variables) {
                        Ok((writes, missing)) => {
                            let mut next = run.clone();
                            next.writes = mask(writes);
                            if !missing.is_empty() {
                                next.status = "warn".into();
                                next.message = Some(format!("Path missing: {}", missing.join(", ")));
                            } else {
                                next.message = Some(writes_summary(&next.writes));
                            }
                            Ok(next)
                        }
                        Err(error) => Err(error),
                    },
                }
            }
        }
        "request" => {
            match hook
                .request_id
                .as_deref()
                .and_then(|id| find_request(&data.tree, id))
            {
                None => Err("Hook target request is missing".into()),
                Some(target) => {
                    let mut hook_overrides = overrides;
                    match crate::oauth::ensure_token_for_auth(
                        state,
                        &data.workspace.id,
                        &target.auth,
                        variables,
                    )
                    .await
                    {
                        Err(error) => Err(error),
                        Ok(token) => {
                            hook_overrides.oauth_token = token;
                            match wire::build_send_input_with_variables(
                                target,
                                variables,
                                &state.config(),
                                &format!("hook_{}", hook.id),
                                hook_overrides,
                            ) {
                                Err(error) => Err(error),
                                Ok((input, _missing)) => {
                                    let response = http::execute(state, scope.clone(), input).await;
                                    match &response.error {
                                        Some(error) => Err(error.message.clone()),
                                        None => match extract(&response, &hook.extractions, variables) {
                                            Err(error) => Err(error),
                                            Ok((writes, missing)) => {
                                                let mut next = run.clone();
                                                next.writes = mask(writes);
                                                let status_text = if response.status_text.is_empty() {
                                                    response.status.to_string()
                                                } else {
                                                    format!("{} {}", response.status, response.status_text)
                                                };
                                                if !missing.is_empty() {
                                                    next.status = "warn".into();
                                                    next.message = Some(format!(
                                                        "{status_text} · Path missing: {}",
                                                        missing.join(", ")
                                                    ));
                                                } else if next.writes.is_empty() {
                                                    next.message = Some(status_text);
                                                } else {
                                                    next.message = Some(format!(
                                                        "{status_text} · {}",
                                                        writes_summary(&next.writes)
                                                    ));
                                                }
                                                Ok(next)
                                            }
                                        },

                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        other => Err(format!("Unknown hook type: {other}")),
    };

    match outcome {
        Ok(mut next) => {
            next.duration_ms = started.elapsed().as_millis() as u64;
            next
        }
        Err(error) => {
            run.status = "error".into();
            run.error = Some(error);
            run.duration_ms = started.elapsed().as_millis() as u64;
            run
        }
    }
}

/// Returns the writes in declaration order plus the paths/headers that matched nothing.
fn extract(
    response: &HttpResponse,
    extractions: &[HookExtraction],
    variables: &mut HashMap<String, String>,
) -> Result<(Vec<FlowVariableWrite>, Vec<String>), String> {
    let mut writes = Vec::new();
    let mut missing = Vec::new();
    if extractions.is_empty() {
        return Ok((writes, missing));
    }

    let mut body: Option<Value> = None;
    for extraction in extractions {
        let variable = extraction.variable.trim();
        if variable.is_empty() {
            continue;
        }
        let value = match &extraction.header {
            Some(header) => response
                .headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(header.trim()))
                .map(|(_, value)| value.clone()),
            None => {
                if body.is_none() {
                    let text = response
                        .body_text
                        .as_deref()
                        .ok_or_else(|| "Response has no body".to_string())?;
                    body = Some(
                        serde_json::from_str(text)
                            .map_err(|_| "Response body is not valid JSON".to_string())?,
                    );
                }
                let root = body.as_ref().expect("body parsed above");
                let values = jsonpath::query(root, &extraction.json_path);
                if values.is_empty() {
                    None
                } else if values.len() == 1 {
                    Some(jsonpath::stringify(values[0]))
                } else {
                    Some(
                        serde_json::to_string(
                            &values.into_iter().cloned().collect::<Vec<Value>>(),
                        )
                        .unwrap_or_default(),
                    )
                }
            }
        };
        match value {
            Some(value) => {
                variables.insert(variable.to_string(), value.clone());
                writes.push(FlowVariableWrite {
                    key: variable.to_string(),
                    value,
                    secret: extraction.secret,
                });
            }
            None => missing.push(if extraction.header.is_some() {
                extraction.header.clone().unwrap_or_default()
            } else {
                extraction.json_path.clone()
            }),
        }
    }
    Ok((writes, missing))
}

fn mask(writes: Vec<FlowVariableWrite>) -> Vec<FlowVariableWrite> {
    writes
        .into_iter()
        .map(|mut write| {
            if write.secret {
                write.value = "••••".into();
            }
            write
        })
        .collect()
}

fn writes_summary(writes: &[FlowVariableWrite]) -> String {
    writes
        .iter()
        .take(4)
        .map(|write| {
            if write.secret {
                write.key.clone()
            } else {
                format!("{} = {}", write.key, write.value)
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod oauth_hook_tests {
    use super::*;
    use crate::cookies::CookieScope;
    use crate::models::{AppConfig, Hook, OAuth2Config, WorkspaceData};
    use crate::state::{AppState, GitRuntime};
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;

    fn token_server() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind token server");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let body = r#"{"access_token":"hook-token","token_type":"Bearer","expires_in":3600}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        format!("http://{addr}/oauth/token")
    }

    fn state() -> AppState {
        AppState {
            root: std::env::temp_dir().join(format!("yame-flow-oauth-{}", uuid::Uuid::new_v4())),
            config: Mutex::new(AppConfig::default()),
            cancels: Mutex::new(HashMap::new()),
            git: GitRuntime::default(),
            cookies: Mutex::new(HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    fn workspace(state: &AppState) -> WorkspaceData {
        crate::storage::init(state).expect("storage init");
        let meta = crate::storage::create_workspace(state, "OAuth").expect("workspace");
        WorkspaceData {
            workspace: meta,
            tree: Vec::new(),
            environments: Vec::new(),
            history: Vec::new(),
            hooks: Vec::new(),
            data_dir: String::new(),
        }
    }

    #[tokio::test]
    async fn oauth_hook_writes_the_token_masked() {
        let token_url = token_server();
        let hook = Hook {
            id: "hook_oauth".into(),
            name: "OAuth token".into(),
            enabled: true,
            timing: "pre".into(),
            hook_type: "oauth".into(),
            variable: "accessToken".into(),
            oauth2: OAuth2Config {
                grant_type: "client_credentials".into(),
                token_url,
                client_id: "client".into(),
                client_secret: "secret".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let state = state();
        let data = workspace(&state);
        let mut variables = HashMap::new();
        let run = execute_hook(
            &state,
            &CookieScope::Ephemeral,
            &data,
            &mut variables,
            &hook,
            true,
            "pre",
            None,
            WireOverrides::default(),
        )
        .await;

        assert_eq!(run.status, "ok", "hook failed: {:?}", run.error);
        assert_eq!(
            variables.get("accessToken").map(String::as_str),
            Some("hook-token")
        );
        assert_eq!(run.writes.len(), 1);
        assert_eq!(run.writes[0].key, "accessToken");
        assert_eq!(run.writes[0].value, "••••");
        assert!(!run.message.unwrap_or_default().contains("hook-token"));
    }

    #[tokio::test]
    async fn oauth_hook_without_a_variable_fails() {
        let hook = Hook {
            id: "hook_oauth".into(),
            name: "OAuth token".into(),
            enabled: true,
            timing: "pre".into(),
            hook_type: "oauth".into(),
            variable: String::new(),
            ..Default::default()
        };
        let state = state();
        let data = workspace(&state);
        let mut variables = HashMap::new();
        let run = execute_hook(
            &state,
            &CookieScope::Ephemeral,
            &data,
            &mut variables,
            &hook,
            false,
            "pre",
            None,
            WireOverrides::default(),
        )
        .await;
        assert_eq!(run.status, "error");
        assert!(run.error.unwrap_or_default().contains("variable"));
    }
}

#[cfg(test)]
mod run_mode_tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// One HTTP endpoint that answers every request with `body`.
    fn server(body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        format!("http://{addr}/run")
    }

    fn state() -> AppState {
        AppState {
            root: std::env::temp_dir().join(format!("yame-flow-mode-{}", uuid::Uuid::new_v4())),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    fn request(id: &str, url: &str, expected_code: &str) -> RequestNode {
        serde_json::from_value(json!({
            "id": id,
            "name": id,
            "method": "GET",
            "url": url,
            "params": [],
            "headers": [],
            "body": {"type": "none", "raw": "", "form": []},
            "auth": {"type": "none"},
            "docs": "",
            "hooks": [],
            "assertions": [{
                "id": format!("ast_{id}"),
                "name": format!("{id} code"),
                "enabled": true,
                "expression": "json(\"$.code\")",
                "operator": "equals",
                "expected": expected_code,
            }],
            "disabledGlobalHookIds": [],
            "order": 0,
            "createdAt": "2026-01-01T00:00:00Z",
            "relPath": format!("Demo/{id}.req.yaml"),
        }))
        .expect("request node")
    }

    fn workspace_data(url: &str, first_expected: &str) -> (WorkspaceData, FlowNode) {
        let first = request("req_one", url, first_expected);
        let second = request("req_two", url, "0");
        workspace_of(vec![first, second])
    }

    fn workspace_of(requests: Vec<RequestNode>) -> (WorkspaceData, FlowNode) {
        let flow = FlowNode {
            id: "flow_1".into(),
            name: "E2E/Checkout".into(),
            steps: requests
                .iter()
                .map(|item| FlowStep { request_id: item.id.clone() })
                .collect(),
            order: 0,
            created_at: "2026-01-01T00:00:00Z".into(),
            rel_path: "Demo/E2E.flow.yaml".into(),
        };
        let data = WorkspaceData {
            workspace: serde_json::from_value(json!({
                "id": "ws_1", "name": "Demo", "slug": "demo",
                "createdAt": "2026-01-01T00:00:00Z", "activeEnvironmentId": null,
                "color": "blue",
            }))
            .expect("workspace meta"),
            tree: vec![TreeNode::Folder(FolderNode {
                id: "dir_1".into(),
                name: "Demo".into(),
                description: String::new(),
                order: 0,
                rel_path: "Demo".into(),
                children: requests.into_iter().map(TreeNode::Request).collect(),
            })],
            environments: Vec::new(),
            history: Vec::new(),
            hooks: Vec::new(),
            data_dir: String::new(),
        };
        (data, flow)
    }

    fn statuses(result: &FlowRunResult) -> Vec<&str> {
        result.steps.iter().map(|step| step.status.as_str()).collect()
    }

    #[tokio::test]
    async fn stop_mode_skips_the_rest_after_a_failed_assertion() {
        let url = server(r#"{"code":1}"#);
        let state = state();
        let (data, flow) = workspace_data(&url, "0");
        let result = run_flow(&state, &data, &flow, None, WireOverrides::default(), FlowRunMode::Stop, 0)
            .await
            .expect("flow run");
        assert_eq!(result.status, "failed");
        assert_eq!(result.mode, "stop");
        assert_eq!(statuses(&result), ["failed", "skipped"]);
        assert!(result.steps[1].error.is_some());
    }

    #[tokio::test]
    async fn continue_mode_runs_every_step_and_still_fails() {
        let url = server(r#"{"code":1}"#);
        let state = state();
        let (data, flow) = workspace_data(&url, "0");
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            WireOverrides::default(),
            FlowRunMode::Continue,
            0,
        )
        .await
        .expect("flow run");
        // The run as a whole still failed, but the second step was attempted
        // and its own result is reported truthfully.
        assert_eq!(result.status, "failed");
        assert_eq!(result.mode, "continue");
        assert_eq!(statuses(&result), ["failed", "failed"]);
        assert_eq!(result.steps[1].assertions[0].status, "failed");
        assert!(result.steps[1].response.is_some());
    }

    #[tokio::test]
    async fn continue_mode_does_not_help_with_a_transport_failure() {
        // Nothing listens here, so both steps would be transport failures; the
        // second must stay skipped instead of hammering a dead host.
        let state = state();
        let (data, flow) = workspace_data("http://127.0.0.1:1/run", "0");
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            WireOverrides::default(),
            FlowRunMode::Continue,
            0,
        )
        .await
        .expect("flow run");
        assert_eq!(result.status, "failed");
        assert_eq!(statuses(&result), ["failed", "skipped"]);
    }

    #[tokio::test]
    async fn a_flow_with_no_steps_reports_ok_in_both_modes() {
        let state = state();
        let (data, mut flow) = workspace_data("http://127.0.0.1:1/run", "0");
        flow.steps.clear();
        for mode in [FlowRunMode::Stop, FlowRunMode::Continue] {
            let result = run_flow(&state, &data, &flow, None, WireOverrides::default(), mode, 0)
                .await
                .expect("flow run");
            assert_eq!(result.status, "ok");
            assert!(result.steps.is_empty());
        }
    }

    #[tokio::test]
    async fn from_skips_earlier_steps_without_sending_them() {
        // The first URL is unreachable: if the skipped step were sent anyway,
        // the run would fail instead of reporting it as skipped.
        let url = server(r#"{"code":0}"#);
        let state = state();
        let first = request("req_one", "http://127.0.0.1:1/unreachable", "0");
        let second = request("req_two", &url, "0");
        let third = request("req_three", &url, "0");
        let (data, flow) = workspace_of(vec![first, second, third]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            WireOverrides::default(),
            FlowRunMode::Stop,
            1,
        )
        .await
        .expect("flow run");
        assert_eq!(result.status, "ok");
        assert_eq!(result.from_step, 2);
        assert_eq!(statuses(&result), ["skipped", "ok", "ok"]);
        assert!(result.steps[0].sent_request.is_none());
        assert!(result.steps[0]
            .error
            .as_deref()
            .unwrap()
            .contains("started at step 2"));
    }

    #[tokio::test]
    async fn a_skipped_extraction_leaves_its_variable_missing() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let mut first = request("req_extract", &url, "0");
        first.hooks.push(Hook {
            id: "hook_token".into(),
            name: "token".into(),
            timing: "post".into(),
            hook_type: "extract".into(),
            extractions: vec![HookExtraction {
                json_path: "$.code".into(),
                header: None,
                variable: "token".into(),
                secret: false,
            }],
            ..Default::default()
        });
        let second = request("req_use", &format!("{url}/{{{{token}}}}"), "0");
        let (data, flow) = workspace_of(vec![first, second]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            WireOverrides::default(),
            FlowRunMode::Stop,
            1,
        )
        .await
        .expect("flow run");
        assert_eq!(statuses(&result), ["skipped", "failed"]);
        let error = result.steps[1].error.as_deref().unwrap();
        assert!(error.contains("unresolved environment variables"), "{error}");
        assert!(result.variables.get("token").is_none());
    }

    #[tokio::test]
    async fn from_composes_with_continue_mode() {
        let url = server(r#"{"code":1}"#);
        let state = state();
        let first = request("req_one", &url, "0");
        let second = request("req_two", &url, "0");
        let third = request("req_three", &url, "1");
        let (data, flow) = workspace_of(vec![first, second, third]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            WireOverrides::default(),
            FlowRunMode::Continue,
            1,
        )
        .await
        .expect("flow run");
        assert_eq!(result.status, "failed");
        assert_eq!(statuses(&result), ["skipped", "failed", "ok"]);
    }
}
