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
//! Each step executes against a draft copy of its request: `script` and the
//! other hook types mutate the draft, which is what gets sent, while the
//! request's own assertions keep reading the stored request — the same split
//! the app uses.

use crate::assertions;
use crate::http;
use crate::jsonpath;
use crate::models::*;
use crate::script_hook;
use crate::state::AppState;
use crate::wire::{self, WireOverrides};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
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
    /// Whether a failure stops the run. Only a failed assertion or a
    /// `--fail-on-http` status is survivable: a dead host or a failing hook
    /// leaves later steps without the variables they may depend on.
    fn halts(self, survivable_failure: bool) -> bool {
        match self {
            Self::Stop => true,
            Self::Continue => !survivable_failure,
        }
    }
}

/// `--fail-on-http[=CODES]`: which response statuses fail their step. The bare
/// switch means 5xx; an explicit list (`4xx,5xx`, `404`) replaces that default.
#[derive(Clone, Debug)]
pub struct HttpFailPolicy {
    ranges: Vec<(u16, u16)>,
}

impl HttpFailPolicy {
    pub fn parse(raw: Option<&str>) -> Result<Self, String> {
        let Some(raw) = raw else {
            return Ok(Self { ranges: vec![(500, 599)] });
        };
        let mut ranges = Vec::new();
        for token in raw.split(',').map(str::trim) {
            ranges.push(parse_status_token(token)?);
        }
        Ok(Self { ranges })
    }

    pub fn matches(&self, status: u16) -> bool {
        self.ranges.iter().any(|(low, high)| (*low..=*high).contains(&status))
    }
}

/// `4xx` / `5xx` (any digit + `xx`) or one exact code. Anything else is a usage
/// error, so a typo cannot silently match nothing.
fn parse_status_token(token: &str) -> Result<(u16, u16), String> {
    let lower = token.to_ascii_lowercase();
    if let Some(class) = lower.strip_suffix("xx").filter(|class| class.len() == 1) {
        let digit: u16 = class
            .parse()
            .ok()
            .filter(|digit: &u16| (1..=5).contains(digit))
            .ok_or_else(|| format!("Invalid --fail-on-http code {token:?}: use 4xx, 5xx or a status code"))?;
        let low = digit * 100;
        return Ok((low, low + 99));
    }
    let code: u16 = token
        .parse()
        .map_err(|_| format!("Invalid --fail-on-http code {token:?}: use 4xx, 5xx or a status code"))?;
    if !(100..=599).contains(&code) {
        return Err(format!("Invalid --fail-on-http code {token:?}: must be 100-599"));
    }
    Ok((code, code))
}

/// `fail_on_http` is the CLI's `--fail-on-http`: a step whose status matches
/// the policy fails as if an assertion had failed. `None` is off.
#[allow(clippy::too_many_arguments)]
pub async fn run_flow(
    state: &AppState,
    data: &WorkspaceData,
    flow: &FlowNode,
    env_name: Option<&str>,
    vars: &BTreeMap<String, String>,
    overrides: WireOverrides,
    mode: FlowRunMode,
    from: usize,
    to: Option<usize>,
    fail_on_http: Option<&HttpFailPolicy>,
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
    // One batch up front, before any variable is read: a key neither the
    // environment nor an enabled hook of a step that will run can supply is a
    // typo, and the run must not send anything under it.
    let requests: Vec<&RequestNode> = flow
        .steps
        .iter()
        .skip(from)
        .filter_map(|step| find_request(&data.tree, &step.request_id))
        .collect();
    validate_var_keys(data, env, &requests, vars)?;
    let mut variables = wire::env_variables(env);
    pin_var_overrides(&mut variables, vars);
    // Variables whose value lives in `.secrets.yaml`; a script that rewrites
    // one of them keeps it masked unless it says otherwise.
    let mut secret_keys = secret_variable_keys(env);
    let scope = crate::cookies::CookieScope::Workspace(data.workspace.id.clone());
    let mut steps = Vec::new();
    let mut status = "ok";
    let mut stopped: Option<String> = None;

    for (index, step) in flow.steps.iter().enumerate() {
        let request = find_request(&data.tree, &step.request_id);
        let truncated = to.filter(|last| index > *last);
        let skip = if index < from {
            Some((format!("Skipped — the run started at step {}", from + 1), "before-from"))
        } else if let Some(last) = truncated {
            Some((format!("Truncated — the run stopped at step {}", last + 1), "after-to"))
        } else {
            None
        };
        if let Some((reason, skip_reason)) = skip {
            steps.push(FlowStepRun {
                request_id: step.request_id.clone(),
                request_name: request.map(|item| item.name.clone()).unwrap_or_else(|| step.request_id.clone()),
                status: "skipped".into(),
                skip_reason: Some(skip_reason.into()),
                sent_request: None,
                response: None,
                hooks: Vec::new(),
                assertions: Vec::new(),
                error: Some(reason),
                duration_ms: 0,
            });
            continue;
        }
        if let Some(reason) = &stopped {
            steps.push(FlowStepRun {
                request_id: step.request_id.clone(),
                request_name: request.map(|item| item.name.clone()).unwrap_or_else(|| step.request_id.clone()),
                status: "skipped".into(),
                skip_reason: Some("aborted".into()),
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
                skip_reason: None,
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
        // Hooks mutate this draft, never the stored request.
        let mut draft = request.clone();

        let phase = run_hook_phase(
            state,
            &scope,
            data,
            request,
            "pre",
            &mut variables,
            &mut secret_keys,
            &mut draft,
            None,
            overrides.clone(),
            vars,
            None,
        )
        .await;
        hooks.extend(phase.runs);
        if let Some(reason) = phase.failure {
            failure = Some(reason.flow_message());
        }

        let mut response = None;
        let mut sent_request = None;
        if failure.is_none() {
            let mut step_overrides = overrides.clone();
            match crate::oauth::ensure_token_for_auth(
                state,
                &data.workspace.id,
                &draft.auth,
                &variables,
            )
            .await
            {
                Ok(token) => step_overrides.oauth_token = token,
                Err(error) => failure = Some(error),
            }
            if failure.is_none() {
                let (input, _missing) = wire::build_send_input_with_variables(
                    &draft,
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
            let phase = run_hook_phase(
                state,
                &scope,
                data,
                request,
                "post",
                &mut variables,
                &mut secret_keys,
                &mut draft,
                Some(main_response),
                overrides.clone(),
                vars,
                None,
            )
            .await;
            hooks.extend(phase.runs);
            if let Some(reason) = phase.failure {
                failure = Some(reason.flow_message());
            }
        }

        let mut assertion_runs = Vec::new();
        let mut survivable_failure = false;
        if let Some(received) = response.as_ref() {
            if received.error.is_none() {
                assertion_runs = assertions::evaluate_all(&request.assertions, received, &variables);
                if failure.is_none() {
                    if let Some(failed) = assertion_runs.iter().find(|run| run.status == "failed") {
                        survivable_failure = true;
                        failure = Some(assertions::failure_summary(failed));
                    }
                }
            }
        }

        // `--fail-on-http` judges the status like a failed assertion: it fails
        // the step, and `--continue-on-error` keeps going past it.
        if failure.is_none() {
            if let (Some(policy), Some(received)) = (fail_on_http, response.as_ref()) {
                if received.error.is_none() && policy.matches(received.status) {
                    survivable_failure = true;
                    failure = Some(format!("HTTP {} (--fail-on-http)", received.status));
                }
            }
        }

        if let Some(reason) = &failure {
            status = "failed";
            if mode.halts(survivable_failure) {
                stopped = Some(reason.clone());
            }
        }
        steps.push(FlowStepRun {
            request_id: request.id.clone(),
            request_name: request.name.clone(),
            status: if failure.is_some() { "failed".into() } else { "ok".into() },
            skip_reason: None,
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
        to_step: to.map(|last| last + 1),
        steps,
        variables: variables.into_iter().collect(),
    })
}

/// `--var` outranks everything else for this run, including a hook that writes
/// the same key, so it is put back after every hook.
fn pin_var_overrides(variables: &mut HashMap<String, String>, vars: &BTreeMap<String, String>) {
    for (key, value) in vars {
        variables.insert(key.clone(), value.clone());
    }
}

/// Hooks that apply to a request: globals the request did not disable, then
/// its own. The same filter both the run applies and the `--var` check reads.
pub(crate) fn applicable_hooks<'a>(
    data: &'a WorkspaceData,
    request: &'a RequestNode,
) -> impl Iterator<Item = &'a Hook> {
    let disabled = &request.disabled_global_hook_ids;
    data.hooks
        .iter()
        .filter(move |hook| !disabled.contains(&hook.id))
        .chain(request.hooks.iter())
}

/// Whether a key can come out of a hook. Only enabled `extract`, `request`,
/// `oauth` and `set` hooks write variables.
pub(crate) fn collect_hook_keys(hook: &Hook, keys: &mut HashSet<String>, secret_only: bool) {
    if !hook.enabled {
        return;
    }
    let variable = hook.variable.trim();
    if hook.hook_type == "oauth" && !variable.is_empty() {
        keys.insert(variable.to_string());
    }
    if matches!(hook.hook_type.as_str(), "extract" | "request") {
        for extraction in &hook.extractions {
            let variable = extraction.variable.trim();
            if !variable.is_empty() && (!secret_only || extraction.secret) {
                keys.insert(variable.to_string());
            }
        }
    }
    if hook.hook_type == "set" {
        for variable in &hook.variables {
            let key = variable.key.trim();
            if !key.is_empty() && (!secret_only || variable.secret) {
                keys.insert(key.to_string());
            }
        }
    }
}

/// Rejects a `--var` key no environment variable or enabled hook declares, so
/// a typo cannot silently resolve to nothing.
pub(crate) fn check_var_keys(
    vars: &BTreeMap<String, String>,
    allowed: &HashSet<String>,
) -> Result<(), String> {
    if let Some(unknown) = vars.keys().find(|key| !allowed.contains(*key)) {
        return Err(format!(
            "Unknown --var key \"{unknown}\": not defined in the selected environment \
             and no enabled hook writes it"
        ));
    }
    Ok(())
}

/// The `--var` check for one run: enabled variables of the environment being
/// read, plus keys written by enabled hooks of the steps that will run.
fn validate_var_keys(
    data: &WorkspaceData,
    env: Option<&Environment>,
    requests: &[&RequestNode],
    vars: &BTreeMap<String, String>,
) -> Result<(), String> {
    if vars.is_empty() {
        return Ok(());
    }
    let mut allowed: HashSet<String> = env
        .into_iter()
        .flat_map(|environment| environment.variables.iter())
        .filter(|variable| variable.enabled && !variable.key.is_empty())
        .map(|variable| variable.key.clone())
        .collect();
    for request in requests {
        for hook in applicable_hooks(data, request) {
            collect_hook_keys(hook, &mut allowed, false);
        }
    }
    check_var_keys(vars, &allowed)
}

fn fails_step(run: &FlowHookRun, hook: &Hook) -> bool {
    matches!(run.status.as_str(), "error" | "warn") && !hook.continue_on_error
}

/// Hook types single-request `run` runs. `script` and `request` need the flow
/// runtime and are reported as skipped instead.
pub(crate) const RUN_HOOK_TYPES: &[&str] = &["oauth", "extract", "set", "delay"];

/// `assert suggest` keeps its historical pre-request oauth-only behavior.
pub(crate) const SUGGEST_HOOK_TYPES: &[&str] = &["oauth"];

/// A failing hook plus the details each runner phrases its own way.
pub(crate) struct HookFailure {
    name: String,
    status: String,
    error: Option<String>,
    message: Option<String>,
}

impl HookFailure {
    fn from_run(hook: &Hook, run: &FlowHookRun) -> Self {
        Self {
            name: hook.name.clone(),
            status: run.status.clone(),
            error: run.error.clone(),
            message: run.message.clone(),
        }
    }

    fn detail(&self) -> &str {
        self.error
            .as_deref()
            .or(self.message.as_deref())
            .unwrap_or_default()
    }

    pub(crate) fn flow_message(&self) -> String {
        match &self.error {
            Some(error) => format!("Hook \"{}\" failed: {error}", self.name),
            None => format!(
                "Hook \"{}\" {}: {}",
                self.name,
                self.status,
                self.message.clone().unwrap_or_default()
            ),
        }
    }

    pub(crate) fn run_message(&self) -> String {
        format!("hook \"{}\" failed: {}", self.name, self.detail())
    }

    pub(crate) fn raw_message(&self) -> String {
        self.detail().to_string()
    }
}

pub(crate) struct HookPhase {
    pub runs: Vec<FlowHookRun>,
    pub failure: Option<HookFailure>,
}

/// Runs one timing's applicable hooks in their canonical order; `allowed`
/// narrows the types a caller executes, and `vars` is replayed after every
/// hook so `--var` stays on top. Shared by `flow run`, `run` and `assert suggest`.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_hook_phase(
    state: &AppState,
    scope: &crate::cookies::CookieScope,
    data: &WorkspaceData,
    request: &RequestNode,
    timing: &str,
    variables: &mut HashMap<String, String>,
    secret_keys: &mut HashSet<String>,
    draft: &mut RequestNode,
    main_response: Option<&HttpResponse>,
    overrides: WireOverrides,
    vars: &BTreeMap<String, String>,
    allowed: Option<&[&str]>,
) -> HookPhase {
    let mut phase = HookPhase {
        runs: Vec::new(),
        failure: None,
    };
    for (hook, global) in ordered_hooks(data, request, timing) {
        if allowed.is_some_and(|types| !types.contains(&hook.hook_type.as_str())) {
            continue;
        }
        let run = execute_hook(
            state,
            scope,
            data,
            variables,
            secret_keys,
            draft,
            hook,
            global,
            timing,
            main_response,
            overrides.clone(),
        )
        .await;
        pin_var_overrides(variables, vars);
        let failure = fails_step(&run, hook).then(|| HookFailure::from_run(hook, &run));
        phase.runs.push(run);
        if let Some(failure) = failure {
            phase.failure = Some(failure);
            break;
        }
    }
    phase
}

/// Enabled hooks neither `run` nor its caller executes, in hook order.
pub(crate) fn skipped_hook_names(
    data: &WorkspaceData,
    request: &RequestNode,
    allowed: &[&str],
) -> Vec<String> {
    ["pre", "post"]
        .into_iter()
        .flat_map(|timing| ordered_hooks(data, request, timing))
        .filter(|(hook, _)| hook.enabled && !allowed.contains(&hook.hook_type.as_str()))
        .map(|(hook, _)| hook.name.clone())
        .collect()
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
    secret_keys: &mut HashSet<String>,
    draft: &mut RequestNode,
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
        logs: Vec::new(),
        duration_ms: 0,
    };
    if !hook.enabled {
        run.status = "skipped".into();
        run.message = Some("Hook is disabled".into());
        return run;
    }

    let outcome: Result<FlowHookRun, String> = match hook.hook_type.as_str() {
        "script" => {
            let before = script_request(draft);
            let output = script_hook::run_script(&script_hook::ScriptInput {
                code: hook.script.clone(),
                variables: variables.clone(),
                secret_keys: secret_keys.iter().cloned().collect(),
                request: Some(before.clone()),
                response: main_response.map(script_response),
            });
            if !output.ok {
                Err(output
                    .error
                    .unwrap_or_else(|| "Script failed".into()))
            } else {
                let mutated = matches!(&output.request, Some(after) if *after != before);
                if mutated {
                    if let Some(after) = &output.request {
                        apply_script_request(draft, after);
                    }
                }
                for write in &output.env_sets {
                    variables.insert(write.key.clone(), write.value.clone());
                    if write.secret {
                        secret_keys.insert(write.key.clone());
                    } else {
                        secret_keys.remove(&write.key);
                    }
                }
                for key in &output.env_unsets {
                    variables.remove(key);
                    secret_keys.remove(key);
                }
                let mut next = run.clone();
                next.writes = mask(
                    output
                        .env_sets
                        .iter()
                        .map(|write| FlowVariableWrite {
                            key: write.key.clone(),
                            value: write.value.clone(),
                            secret: write.secret,
                        })
                        .collect(),
                );
                next.logs = output.logs;
                next.message = if let Some(first) = next.logs.first() {
                    Some(first.clone())
                } else if !output.env_sets.is_empty() || !output.env_unsets.is_empty() {
                    Some(writes_summary(&next.writes))
                } else if mutated {
                    Some("Request mutated".into())
                } else {
                    None
                };
                Ok(next)
            }
        }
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
        "delay" => {
            let ms = hook.delay_ms.min(HOOK_DELAY_MAX_MS);
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            let mut next = run.clone();
            next.message = Some(format!("Waited {ms} ms"));
            Ok(next)
        }
        "set" => {
            // Resolve every row against a working copy first so a missing
            // variable fails the hook without writing half of the rows.
            let mut working = variables.clone();
            let mut missing = Vec::new();
            let mut writes = Vec::new();
            for row in &hook.variables {
                let key = row.key.trim();
                if key.is_empty() {
                    continue;
                }
                let value = wire::interpolate(&row.value, &working, &mut missing);
                working.insert(key.to_string(), value.clone());
                writes.push(FlowVariableWrite {
                    key: key.to_string(),
                    value,
                    secret: row.secret,
                });
            }
            if !missing.is_empty() {
                Err(format!("Unresolved variables: {}", missing.join(", ")))
            } else {
                for write in &writes {
                    if write.secret {
                        secret_keys.insert(write.key.clone());
                    } else {
                        secret_keys.remove(&write.key);
                    }
                }
                *variables = working;
                let mut next = run.clone();
                next.writes = mask(writes);
                next.message = Some(writes_summary(&next.writes));
                Ok(next)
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
                    // --header/--param describe the run's own request, not a
                    // request this hook sends on its own behalf.
                    hook_overrides.headers.clear();
                    hook_overrides.params.clear();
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

/// Enabled variables that live in `.secrets.yaml`.
fn secret_variable_keys(env: Option<&Environment>) -> HashSet<String> {
    let mut keys = HashSet::new();
    if let Some(environment) = env {
        for variable in &environment.variables {
            if variable.enabled && variable.secret && !variable.key.is_empty() {
                keys.insert(variable.key.clone());
            }
        }
    }
    keys
}

/// The draft request in the shape a script sees it.
fn script_request(node: &RequestNode) -> script_hook::ScriptRequest {
    script_hook::ScriptRequest {
        method: node.method.clone(),
        url: node.url.clone(),
        body: node.body.raw.clone(),
        headers: node
            .headers
            .iter()
            .map(|header| script_hook::ScriptHeader {
                key: header.key.clone(),
                value: header.value.clone(),
                enabled: header.enabled,
                description: header.description.clone(),
            })
            .collect(),
    }
}

/// The main response in the shape a script sees it.
fn script_response(response: &HttpResponse) -> script_hook::ScriptResponse {
    script_hook::ScriptResponse {
        status: response.status,
        status_text: response.status_text.clone(),
        headers: response.headers.clone(),
        body_text: response.body_text.clone().unwrap_or_default(),
        time_ms: response.time_ms,
    }
}

/// Writes a script's request back onto the draft. Mirrors the app's
/// `applyScriptRequest`: an empty method falls back to GET, headers without a
/// key are dropped, and a body written onto a `none` body becomes `text`.
fn apply_script_request(node: &mut RequestNode, script: &script_hook::ScriptRequest) {
    node.method = if script.method.is_empty() {
        "GET".into()
    } else {
        script.method.to_uppercase()
    };
    node.url = script.url.clone();
    node.headers = script
        .headers
        .iter()
        .filter(|header| !header.key.trim().is_empty())
        .map(|header| KeyValue {
            key: header.key.clone(),
            value: header.value.clone(),
            enabled: header.enabled,
            description: header.description.clone(),
        })
        .collect();
    if script.body != node.body.raw {
        if node.body.body_type == "none" && !script.body.is_empty() {
            node.body.body_type = "text".into();
        }
        node.body.raw = script.body.clone();
    }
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
        let mut draft = RequestNode {
            id: "req_main".into(),
            name: "req_main".into(),
            method: "GET".into(),
            url: String::new(),
            params: Vec::new(),
            headers: Vec::new(),
            body: RequestBody::default(),
            auth: AuthConfig::default(),
            docs: String::new(),
            hooks: Vec::new(),
            assertions: Vec::new(),
            disabled_global_hook_ids: Vec::new(),
            use_cookie_jar: true,
            timeout_ms: None,
            order: 0,
            created_at: String::new(),
            rel_path: String::new(),
        };
        let run = execute_hook(
            &state,
            &CookieScope::Ephemeral,
            &data,
            &mut variables,
            &mut HashSet::new(),
            &mut draft,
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
        let mut draft = RequestNode {
            id: "req_main".into(),
            name: "req_main".into(),
            method: "GET".into(),
            url: String::new(),
            params: Vec::new(),
            headers: Vec::new(),
            body: RequestBody::default(),
            auth: AuthConfig::default(),
            docs: String::new(),
            hooks: Vec::new(),
            assertions: Vec::new(),
            disabled_global_hook_ids: Vec::new(),
            use_cookie_jar: true,
            timeout_ms: None,
            order: 0,
            created_at: String::new(),
            rel_path: String::new(),
        };
        let run = execute_hook(
            &state,
            &CookieScope::Ephemeral,
            &data,
            &mut variables,
            &mut HashSet::new(),
            &mut draft,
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
        let result = run_flow(&state, &data, &flow, None, &BTreeMap::new(), WireOverrides::default(), FlowRunMode::Stop, 0, None, None)
            .await
            .expect("flow run");
        assert_eq!(result.status, "failed");
        assert_eq!(result.mode, "stop");
        assert_eq!(statuses(&result), ["failed", "skipped"]);
        assert!(result.steps[1].error.is_some());
        assert_eq!(result.steps[1].skip_reason.as_deref(), Some("aborted"));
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
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Continue,
            0, None,
            None,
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
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Continue,
            0, None,
            None,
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
            let result = run_flow(&state, &data, &flow, None, &BTreeMap::new(), WireOverrides::default(), mode, 0, None, None)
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
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            1, None,
            None,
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
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            1, None,
            None,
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
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Continue,
            1, None,
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(result.status, "failed");
        assert_eq!(statuses(&result), ["skipped", "failed", "ok"]);
    }

    fn with_environment(mut data: WorkspaceData, pairs: &[(&str, &str)]) -> WorkspaceData {
        data.environments.push(Environment {
            id: "env_1".into(),
            name: "Default".into(),
            order: 0,
            variables: pairs
                .iter()
                .map(|(key, value)| EnvironmentVariable {
                    key: (*key).into(),
                    value: (*value).into(),
                    enabled: true,
                    secret: false,
                })
                .collect(),
            rel_path: "environments/Default.env.yaml".into(),
        });
        data
    }

    fn set_hook(variable: &str, value: &str) -> Hook {
        Hook {
            id: format!("hook_{variable}"),
            name: format!("set {variable}"),
            enabled: true,
            timing: "pre".into(),
            hook_type: "set".into(),
            variables: vec![HookVariable {
                key: variable.into(),
                value: value.into(),
                secret: false,
            }],
            ..Default::default()
        }
    }

    fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
            .collect()
    }

    #[tokio::test]
    async fn var_overrides_the_environment_and_outranks_a_set_hook() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let mut first = request("req_one", &format!("{url}/{{{{id}}}}"), "0");
        first.hooks.push(set_hook("id", "7"));
        let second = request("req_two", &url, "0");
        let (data, flow) = workspace_of(vec![first, second]);
        let data = with_environment(data, &[("id", "1")]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &vars(&[("id", "42")]),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(result.status, "ok");
        assert_eq!(result.variables.get("id").map(String::as_str), Some("42"));
        let sent = result.steps[0].sent_request.as_ref().expect("sent request");
        assert_eq!(sent.url, format!("{url}/42"));
    }

    #[tokio::test]
    async fn an_unknown_var_key_is_rejected_before_anything_is_sent() {
        let state = state();
        // Nothing listens here: reaching the network would report a transport
        // failure instead of the usage error.
        let first = request("req_one", "http://127.0.0.1:1/run", "0");
        let (data, flow) = workspace_of(vec![first]);
        let error = run_flow(
            &state,
            &data,
            &flow,
            None,
            &vars(&[("nope", "1")]),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect_err("unknown key");
        assert!(error.contains("Unknown --var key \"nope\""), "{error}");
    }

    #[tokio::test]
    async fn a_key_an_enabled_hook_writes_is_an_allowed_override() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let mut first = request("req_one", &url, "0");
        first.hooks.push(set_hook("token", "hook-value"));
        let (data, flow) = workspace_of(vec![first]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &vars(&[("token", "42")]),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(result.variables.get("token").map(String::as_str), Some("42"));
    }

    #[tokio::test]
    async fn a_skipped_steps_hook_does_not_make_a_var_key_allowed() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let mut first = request("req_one", &url, "0");
        first.hooks.push(set_hook("token", "hook-value"));
        let second = request("req_two", &url, "0");
        let (data, flow) = workspace_of(vec![first, second]);
        let error = run_flow(
            &state,
            &data,
            &flow,
            None,
            &vars(&[("token", "42")]),
            WireOverrides::default(),
            FlowRunMode::Stop,
            1, None,
            None,
        )
        .await
        .expect_err("token is only written by the skipped step");
        assert!(error.contains("Unknown --var key \"token\""), "{error}");
    }

    #[tokio::test]
    async fn to_truncates_the_run_after_the_given_step() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let (data, flow) = workspace_of(vec![
            request("req_one", &url, "0"),
            request("req_two", &url, "0"),
            request("req_three", &url, "0"),
        ]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0,
            Some(1),
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(result.status, "ok");
        assert_eq!(result.to_step, Some(2));
        assert_eq!(statuses(&result), ["ok", "ok", "skipped"]);
        assert!(result.steps[2].sent_request.is_none());
        assert_eq!(result.steps[2].skip_reason.as_deref(), Some("after-to"));
        assert!(result.steps[2].error.as_deref().unwrap().contains("step 2"));
    }

    #[tokio::test]
    async fn from_and_to_run_only_the_range_in_between() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let (data, flow) = workspace_of(vec![
            request("req_one", &url, "0"),
            request("req_two", &url, "0"),
            request("req_three", &url, "0"),
            request("req_four", &url, "0"),
        ]);
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            1,
            Some(2),
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(statuses(&result), ["skipped", "ok", "ok", "skipped"]);
        let reasons: Vec<Option<&str>> =
            result.steps.iter().map(|step| step.skip_reason.as_deref()).collect();
        assert_eq!(
            reasons,
            [Some("before-from"), None, None, Some("after-to")]
        );
        assert!(result.steps[0].error.as_deref().unwrap().contains("started at step 2"));
        assert!(result.steps[3].error.as_deref().unwrap().contains("stopped at step 3"));
    }

    #[tokio::test]
    async fn a_key_written_after_the_to_cut_is_still_an_allowed_override() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let first = request("req_one", &url, "0");
        let mut second = request("req_two", &url, "0");
        second.hooks.push(set_hook("token", "hook-value"));
        let (data, flow) = workspace_of(vec![first, second]);
        // The whole flow is checked, so a key only written past the cut is not
        // reported as a typo.
        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &vars(&[("token", "42")]),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0,
            Some(0),
            None,
        )
        .await
        .expect("flow run");
        assert_eq!(statuses(&result), ["ok", "skipped"]);
        assert_eq!(result.steps[1].skip_reason.as_deref(), Some("after-to"));
    }
}

#[cfg(test)]
mod script_hook_tests {
    use super::*;
    use crate::state::GitRuntime;
    use serde_json::{json, Value};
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
            root: std::env::temp_dir().join(format!("yame-flow-script-{}", uuid::Uuid::new_v4())),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(HashMap::new()),
            git: GitRuntime::default(),
            cookies: std::sync::Mutex::new(HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    fn request(id: &str, url: &str, hooks: Value) -> RequestNode {
        serde_json::from_value(json!({
            "id": id,
            "name": id,
            "method": "POST",
            "url": url,
            "params": [],
            "headers": [],
            "body": {"type": "none", "raw": "", "form": []},
            "auth": {"type": "none"},
            "docs": "",
            "hooks": hooks,
            "assertions": [],
            "disabledGlobalHookIds": [],
            "order": 0,
            "createdAt": "2026-01-01T00:00:00Z",
            "relPath": format!("Demo/{id}.req.yaml"),
        }))
        .expect("request node")
    }

    fn workspace_of(requests: Vec<RequestNode>, variables: Value) -> (WorkspaceData, FlowNode) {
        let flow = FlowNode {
            id: "flow_1".into(),
            name: "Demo".into(),
            steps: requests
                .iter()
                .map(|item| FlowStep { request_id: item.id.clone() })
                .collect(),
            order: 0,
            created_at: "2026-01-01T00:00:00Z".into(),
            rel_path: "Demo/Demo.flow.yaml".into(),
        };
        let data = WorkspaceData {
            workspace: serde_json::from_value(json!({
                "id": "ws_1", "name": "Demo", "slug": "demo",
                "createdAt": "2026-01-01T00:00:00Z", "activeEnvironmentId": "env_1",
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
            environments: vec![serde_json::from_value(json!({
                "id": "env_1", "name": "Test", "order": 0, "relPath": "env_1.env.yaml",
                "variables": variables,
            }))
            .expect("environment")],
            history: Vec::new(),
            hooks: Vec::new(),
            data_dir: String::new(),
        };
        (data, flow)
    }

    #[tokio::test]
    async fn script_pre_rewrites_the_request_that_is_sent() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let first = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_trace",
                "name": "Add trace",
                "timing": "pre",
                "type": "script",
                "script": "ym.request.headers.set('X-Trace', 'trace-1'); ym.request.url = ym.request.url + '?from=hook'; ym.request.body = JSON.stringify({ok:true}); ym.env.set('traceId', 'trace-1'); ym.console.log('prepared');",
            }]),
        );
        let second = request("req_two", &format!("{url}/{{{{traceId}}}}"), json!([]));
        let (data, flow) = workspace_of(vec![first, second], json!([]));

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        assert_eq!(result.status, "ok", "{:?}", result.steps[0].error);
        let sent = result.steps[0].sent_request.as_ref().expect("sent request");
        assert!(sent.url.ends_with("?from=hook"), "{}", sent.url);
        assert!(sent
            .headers
            .iter()
            .any(|header| header.key == "X-Trace" && header.value == "trace-1"));
        assert_eq!(sent.body.raw.as_deref(), Some("{\"ok\":true}"));
        assert_eq!(sent.body.kind, "text");

        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "ok", "{:?}", hook.error);
        assert_eq!(hook.logs, vec!["prepared".to_string()]);
        assert_eq!(hook.message.as_deref(), Some("prepared"));

        // The write is run-scoped and visible to the next step.
        assert_eq!(
            result.variables.get("traceId").map(String::as_str),
            Some("trace-1")
        );
        assert!(result.steps[1]
            .sent_request
            .as_ref()
            .expect("second send")
            .url
            .ends_with("/trace-1"));
    }

    #[tokio::test]
    async fn script_writes_keep_their_secret_flag() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let node = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_secret",
                "name": "Rotate",
                "timing": "pre",
                "type": "script",
                "script": "ym.env.set('token', 'rotated'); ym.env.set('apiKey', 'k');",
            }]),
        );
        let (data, flow) = workspace_of(
            vec![node],
            json!([
                {"key": "token", "value": "old", "enabled": true, "secret": true},
                {"key": "apiKey", "value": "old", "enabled": true, "secret": false},
            ]),
        );

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "ok", "{:?}", hook.error);
        assert_eq!(
            hook.writes
                .iter()
                .map(|write| (write.key.as_str(), write.value.as_str(), write.secret))
                .collect::<Vec<_>>(),
            vec![("token", "••••", true), ("apiKey", "k", false)]
        );
        // The first log wins; here there is none, so the write summary shows.
        assert_eq!(hook.message.as_deref(), Some("token, apiKey = k"));
        assert_eq!(
            result.variables.get("token").map(String::as_str),
            Some("rotated")
        );
    }

    #[tokio::test]
    async fn script_env_unset_drops_the_variable() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let node = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_unset",
                "name": "Drop",
                "timing": "pre",
                "type": "script",
                "script": "ym.env.unset('token');",
            }]),
        );
        let (data, flow) = workspace_of(
            vec![node],
            json!([{"key": "token", "value": "old", "enabled": true, "secret": true}]),
        );

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "ok", "{:?}", hook.error);
        assert!(hook.writes.is_empty());
        assert!(result.variables.get("token").is_none());
    }

    #[tokio::test]
    async fn script_post_reads_the_response() {
        let url = server(r#"{"code":7}"#);
        let state = state();
        let node = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_post",
                "name": "Read response",
                "timing": "post",
                "type": "script",
                "script": "ym.console.log(ym.response.status + ' ' + ym.response.json().code); ym.env.set('code', String(ym.response.json().code));",
            }]),
        );
        let (data, flow) = workspace_of(vec![node], json!([]));

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "ok", "{:?}", hook.error);
        assert_eq!(hook.logs, vec!["200 7".to_string()]);
        assert_eq!(
            result.variables.get("code").map(String::as_str),
            Some("7")
        );
        // A post hook sees the response but does not change what was sent.
        assert_eq!(hook.writes.len(), 1);
    }

    #[tokio::test]
    async fn a_failed_script_fails_the_step_unless_continue_on_error() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        for (continue_on_error, expected_step, expected_hook) in
            [(false, "failed", "error"), (true, "ok", "error")]
        {
            let node = request(
                "req_one",
                &url,
                json!([{
                    "id": "hook_boom",
                    "name": "Boom",
                    "timing": "pre",
                    "type": "script",
                    "script": "throw new Error('boom');",
                    "continueOnError": continue_on_error,
                }]),
            );
            let second = request("req_two", &url, json!([]));
            let (data, flow) = workspace_of(vec![node, second], json!([]));

            let result = run_flow(
                &state,
                &data,
                &flow,
                None,
                &BTreeMap::new(),
                WireOverrides::default(),
                FlowRunMode::Stop,
                0, None,
                None,
            )
            .await
            .expect("flow run");

            assert_eq!(result.steps[0].status, expected_step);
            assert_eq!(result.steps[0].hooks[0].status, expected_hook);
            let error = result.steps[0].hooks[0].error.clone().unwrap_or_default();
            assert!(error.contains("boom"), "{error}");
            assert_eq!(
                result.steps[0].sent_request.is_some(),
                continue_on_error,
                "a failing pre hook stops the send unless continueOnError"
            );
            assert_eq!(result.steps[1].status, if continue_on_error { "ok" } else { "skipped" });
        }
    }

    #[tokio::test]
    async fn a_disabled_script_hook_is_skipped() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let node = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_off",
                "name": "Off",
                "enabled": false,
                "timing": "pre",
                "type": "script",
                "script": "throw new Error('should not run');",
            }]),
        );
        let (data, flow) = workspace_of(vec![node], json!([]));

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        assert_eq!(result.steps[0].status, "ok");
        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "skipped");
        assert_eq!(hook.message.as_deref(), Some("Hook is disabled"));
        assert!(hook.logs.is_empty());
    }

    #[tokio::test]
    async fn a_set_hook_writes_literals_and_interpolations_in_order() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let first = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_set",
                "name": "Set vars",
                "timing": "pre",
                "type": "set",
                "variables": [
                    {"key": "debug", "value": "true"},
                    {"key": "apiVersion", "value": "v{{ver}}"},
                    {"key": "chain", "value": "{{debug}}-x"},
                    {"key": "signKey", "value": "{{apiKey}}", "secret": true},
                    {"key": "  ", "value": "dropped"}
                ]
            }]),
        );
        let second = request("req_two", &format!("{url}?v={{{{apiVersion}}}}&c={{{{chain}}}}"), json!([]));
        let (data, flow) = workspace_of(
            vec![first, second],
            json!([
                {"key": "ver", "value": "2", "enabled": true, "secret": false},
                {"key": "apiKey", "value": "shh", "enabled": true, "secret": false}
            ]),
        );

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        assert_eq!(result.status, "ok", "{:?}", result.steps[0].error);
        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "ok", "{:?}", hook.error);
        let writes: Vec<(&str, &str)> = hook
            .writes
            .iter()
            .map(|write| (write.key.as_str(), write.value.as_str()))
            .collect();
        assert_eq!(
            writes,
            vec![
                ("debug", "true"),
                ("apiVersion", "v2"),
                ("chain", "true-x"),
                ("signKey", "••••")
            ]
        );
        let sent = result.steps[1].sent_request.as_ref().expect("sent request");
        assert!(sent.url.contains("v=v2"), "{}", sent.url);
        assert!(sent.url.contains("c=true-x"), "{}", sent.url);
    }

    #[tokio::test]
    async fn a_set_hook_with_an_unresolved_variable_writes_nothing() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let node = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_set",
                "name": "Set vars",
                "timing": "pre",
                "type": "set",
                "variables": [
                    {"key": "first", "value": "1"},
                    {"key": "second", "value": "{{missing}}"}
                ]
            }]),
        );
        let (data, flow) = workspace_of(vec![node], json!([]));

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        assert_eq!(result.status, "failed");
        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "error");
        assert!(
            hook.error
                .as_deref()
                .unwrap_or_default()
                .contains("Unresolved variables: missing"),
            "{:?}",
            hook.error
        );
        assert!(hook.writes.is_empty());
    }

    #[tokio::test]
    async fn a_delay_hook_waits_before_sending() {
        let url = server(r#"{"code":0}"#);
        let state = state();
        let node = request(
            "req_one",
            &url,
            json!([{
                "id": "hook_delay",
                "name": "Throttle",
                "timing": "pre",
                "type": "delay",
                "delayMs": 40
            }]),
        );
        let (data, flow) = workspace_of(vec![node], json!([]));

        let result = run_flow(
            &state,
            &data,
            &flow,
            None,
            &BTreeMap::new(),
            WireOverrides::default(),
            FlowRunMode::Stop,
            0, None,
            None,
        )
        .await
        .expect("flow run");

        assert_eq!(result.steps[0].status, "ok", "{:?}", result.steps[0].error);
        let hook = &result.steps[0].hooks[0];
        assert_eq!(hook.status, "ok");
        assert_eq!(hook.message.as_deref(), Some("Waited 40 ms"));
        assert!(hook.duration_ms >= 35, "duration {} ms", hook.duration_ms);
    }
}
