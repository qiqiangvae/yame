//! File-driven end-to-end regression suite for the Public API Lab workspace.
//!
//! The suite copies the checked-in fixture into an isolated YAME_HOME, boots
//! the real storage layer, resolves environment variables and auth exactly like
//! the app's wire builder, executes every request through the real Rust HTTP
//! engine, writes history through the real storage layer, and finally commits
//! the generated data with the real Git integration.
//!
//! Run with:
//!   cargo test --lib public_api_regression -- --ignored --nocapture
//! or:
//!   npm run test:e2e

use crate::assertions;
use crate::git;
use crate::http;
use crate::models::{
    AppConfig, AssertionRun, FlowNode, FlowRunResult, RequestNode, TreeNode, WorkspaceData,
};
use crate::state::{AppState, GitRuntime};
use crate::wire::{self, WireOverrides};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

/// Fixture flows whose last run is expected to fail, paired with the assertion
/// id that must be reported as failed by the first step.
const FAILING_FLOWS: &[(&str, &str)] = &[("flow_assertion_failure", "ast_e2e_fail")];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct E2ECase {
    id: String,
    name: String,
    #[serde(default)]
    expect_status: Option<u16>,
    #[serde(default)]
    contains: Option<String>,
    #[serde(default)]
    content_type_prefix: Option<String>,
    #[serde(default)]
    expect_error_kind: Option<String>,
    #[serde(default)]
    min_size: Option<u64>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    follow_redirects: Option<bool>,
    /// Assertion id (or name) that is expected to fail; every other enabled
    /// assertion must still pass.
    #[serde(default)]
    expect_assertion_failure: Option<String>,
}

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn collect_requests(nodes: &[TreeNode], out: &mut Vec<RequestNode>) {
    for node in nodes {
        match node {
            TreeNode::Request(request) => out.push(request.clone()),
            TreeNode::Folder(folder) => collect_requests(&folder.children, out),
            TreeNode::Flow(_) => {}
        }
    }
}

fn collect_flows(nodes: &[TreeNode], out: &mut Vec<FlowNode>) {
    for node in nodes {
        match node {
            TreeNode::Flow(flow) => out.push(flow.clone()),
            TreeNode::Folder(folder) => collect_flows(&folder.children, out),
            TreeNode::Request(_) => {}
        }
    }
}

fn assertion_detail(run: &AssertionRun) -> String {
    run.message
        .clone()
        .unwrap_or_else(|| run.expression.clone())
}

/// Check one request's assertion runs against the case expectations.
///
/// Without `expectAssertionFailure` every enabled assertion has to pass. With
/// it, the matched assertion has to fail and everything else has to pass.
fn assertion_issues(case: &E2ECase, runs: &[AssertionRun]) -> Vec<String> {
    let mut issues = Vec::new();
    let expected_failure = match &case.expect_assertion_failure {
        None => None,
        Some(expected) => {
            let index = runs
                .iter()
                .position(|run| run.assertion_id == *expected)
                .or_else(|| runs.iter().position(|run| run.name == *expected));
            match index {
                Some(index) => {
                    let run = &runs[index];
                    if run.status != "failed" {
                        issues.push(format!(
                            "expected assertion {:?} to fail, got {}",
                            expected, run.status
                        ));
                    }
                    Some(index)
                }
                None => {
                    issues.push(format!("expected failing assertion {expected:?} not found"));
                    None
                }
            }
        }
    };
    for (index, run) in runs.iter().enumerate() {
        if run.status == "skipped" || Some(index) == expected_failure {
            continue;
        }
        if run.status != "ok" {
            issues.push(format!(
                "assertion \"{}\" {}: {}",
                run.name,
                run.status,
                assertion_detail(run)
            ));
        }
    }
    issues
}

/// Check a flow run against the expectations recorded in [`FAILING_FLOWS`].
fn flow_issues(result: &FlowRunResult, expected_failing_assertion: Option<&str>) -> Vec<String> {
    let mut issues = Vec::new();
    let Some(failing_assertion) = expected_failing_assertion else {
        if result.status != "ok" {
            issues.push(format!("expected flow status ok, got {}", result.status));
        }
        for (index, step) in result.steps.iter().enumerate() {
            if step.status != "ok" {
                issues.push(format!(
                    "step {index} {} status {} {}",
                    step.request_name,
                    step.status,
                    step.error.clone().unwrap_or_default()
                ));
            }
            for run in step
                .assertions
                .iter()
                .filter(|run| run.status != "skipped" && run.status != "ok")
            {
                issues.push(format!(
                    "step {index} {}: assertion \"{}\" {}: {}",
                    step.request_name,
                    run.name,
                    run.status,
                    assertion_detail(run)
                ));
            }
        }
        return issues;
    };

    if result.status != "failed" {
        issues.push(format!("expected flow status failed, got {}", result.status));
    }
    for (index, step) in result.steps.iter().enumerate() {
        if index == 0 {
            if step.status != "failed" {
                issues.push(format!(
                    "step 0 {} should fail, got {}",
                    step.request_name, step.status
                ));
            }
            match step
                .assertions
                .iter()
                .find(|run| run.assertion_id == failing_assertion)
            {
                Some(run) if run.status == "failed" => {}
                Some(run) => issues.push(format!(
                    "step 0 assertion {failing_assertion} should fail, got {}",
                    run.status
                )),
                None => issues.push(format!("step 0 has no assertion {failing_assertion}")),
            }
            for run in step.assertions.iter().filter(|run| {
                run.assertion_id != failing_assertion
                    && run.status != "skipped"
                    && run.status != "ok"
            }) {
                issues.push(format!(
                    "step 0 assertion \"{}\" {}: {}",
                    run.name,
                    run.status,
                    assertion_detail(run)
                ));
            }
            continue;
        }
        if step.status != "skipped" {
            issues.push(format!(
                "step {index} {} should be skipped, got {}",
                step.request_name, step.status
            ));
        }
    }
    issues
}

async fn run_flows(
    state: &AppState,
    data: &WorkspaceData,
    flows: &[FlowNode],
    failures: &mut Vec<String>,
) {
    for flow in flows {
        let expected = FAILING_FLOWS
            .iter()
            .find(|(flow_id, _)| *flow_id == flow.id)
            .map(|(_, assertion_id)| *assertion_id);
        match crate::flow::run_flow(
            state,
            data,
            flow,
            None,
            &std::collections::BTreeMap::new(),
            WireOverrides::default(),
            crate::flow::FlowRunMode::Stop,
            0,
            None,
            None,
        )
        .await
        {
            Err(error) => {
                failures.push(format!("flow {}: {error}", flow.name));
                println!("{:<38} ERROR  {error}", flow.name);
            }
            Ok(result) => {
                let steps = result
                    .steps
                    .iter()
                    .enumerate()
                    .map(|(index, step)| format!("{index}:{}", step.status))
                    .collect::<Vec<_>>()
                    .join(" ");
                println!(
                    "{:<38} {:<6} {:>2} steps  {}",
                    result.flow_name,
                    result.status,
                    result.steps.len(),
                    steps
                );
                let issues = flow_issues(&result, expected);
                if !issues.is_empty() {
                    failures.push(format!("flow {}: {}", result.flow_name, issues.join("; ")));
                }
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "network access: file-driven Public API Lab e2e"]
async fn public_api_regression() {
    let fixture = manifest_dir().join("../e2e/fixtures/home-template");
    let cases_path = manifest_dir().join("../e2e/cases.json");
    let cases: Vec<E2ECase> = serde_json::from_str(
        &fs::read_to_string(&cases_path)
            .unwrap_or_else(|error| panic!("cannot read {}: {error}", cases_path.display())),
    )
    .unwrap_or_else(|error| panic!("cannot parse {}: {error}", cases_path.display()));

    let root = std::env::temp_dir().join(format!("yame-e2e-{}", uuid::Uuid::new_v4()));
    let _ = fs::remove_dir_all(&root);
    copy_dir(&fixture, &root).expect("copy e2e fixture");

    let state = AppState {
        root: root.clone(),
        config: Mutex::new(AppConfig::default()),
        cancels: Mutex::new(HashMap::new()),
        git: GitRuntime::default(),
        cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
        scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
    };

    crate::storage::init(&state).expect("storage init");
    git::ensure_repo(&state).expect("git init");
    let boot = crate::storage::bootstrap(&state).expect("bootstrap");
    let data = boot.active_workspace.expect("active workspace");
    let workspace_id = data.workspace.id.clone();
    let env = wire::active_environment(&data);
    let config = state.config();
    let mut requests = Vec::new();
    collect_requests(&data.tree, &mut requests);
    let mut flows = Vec::new();
    collect_flows(&data.tree, &mut flows);
    println!(
        "\nPublic API regression · workspace={} · env={} · requests={} · cases={} · flows={}\n",
        data.workspace.name,
        env.map(|item| item.name.as_str()).unwrap_or("none"),
        requests.len(),
        cases.len(),
        flows.len()
    );

    let mut failures: Vec<String> = Vec::new();
    let mut completed = 0usize;
    for (index, case) in cases.iter().enumerate() {
        let request = requests
            .iter()
            .find(|request| request.id == case.id || request.name == case.name)
            .or_else(|| requests.iter().find(|request| request.id == case.id));
        let Some(request) = request else {
            failures.push(format!("{}: request {} not found", case.name, case.id));
            println!("{:<38} MISSING", case.name);
            continue;
        };

        let request_id = format!("e2e-{index}-{}", case.id);
        let overrides = WireOverrides {
            timeout_ms: case.timeout_ms,
            follow_redirects: case.follow_redirects,
            ..Default::default()
        };
        let (input, missing) =
            match wire::build_send_input_with_variables(
                request,
                &wire::env_variables(env),
                &config,
                &request_id,
                overrides,
            ) {
            Ok(result) => result,
            Err(error) => {
                failures.push(format!("{}: {error}", case.name));
                println!("{:<38} BUILD  {error}", case.name);
                continue;
            }
        };
        if !missing.is_empty() {
            failures.push(format!(
                "{}: unresolved variables {:?}",
                case.name, missing
            ));
        }

        let started = Instant::now();
        let snapshot_input = input.clone();
        let response = http::execute(&state, crate::cookies::CookieScope::Ephemeral, input).await;
        let elapsed = started.elapsed().as_millis();
        let note = response
            .error
            .as_ref()
            .map(|error| format!("{}: {}", error.kind, error.message))
            .unwrap_or_else(|| response.http_version.clone());

        let mut case_failures = Vec::new();
        if let Some(expected_kind) = &case.expect_error_kind {
            let actual = response.error.as_ref().map(|error| error.kind.as_str());
            if actual != Some(expected_kind.as_str()) {
                case_failures.push(format!(
                    "expected error kind {expected_kind}, got {actual:?}"
                ));
            }
        } else {
            if let Some(expected) = case.expect_status {
                if response.status != expected {
                    case_failures.push(format!("expected status {expected}, got {}", response.status));
                }
            }
            if response.error.is_some() {
                case_failures.push(format!("transport error: {}", note));
            }
            if let Some(needle) = &case.contains {
                let text = response.body_text.as_deref().unwrap_or_default();
                if !text.contains(needle) {
                    case_failures.push(format!("body missing {needle:?}"));
                }
            }
            if let Some(prefix) = &case.content_type_prefix {
                let content_type = response.content_type.as_deref().unwrap_or_default();
                if !content_type.starts_with(prefix) {
                    case_failures.push(format!(
                        "content type {content_type:?} does not start with {prefix:?}"
                    ));
                }
            }
            if let Some(min_size) = case.min_size {
                if response.size < min_size {
                    case_failures.push(format!(
                        "size {} is below required {min_size}",
                        response.size
                    ));
                }
            }
        }

        // Transport errors never reach assertion evaluation: the CLI does the
        // same, and the timeout case relies on it.
        let assertion_runs = if response.error.is_none() {
            assertions::evaluate_all(
                &request.assertions,
                &response,
                &wire::env_variables(env),
            )
        } else {
            Vec::new()
        };
        case_failures.extend(assertion_issues(case, &assertion_runs));
        let assertion_note = if assertion_runs.is_empty() {
            String::new()
        } else {
            let enabled = assertion_runs
                .iter()
                .filter(|run| run.status != "skipped")
                .count();
            let passed = assertion_runs
                .iter()
                .filter(|run| run.status == "ok")
                .count();
            format!("  {passed}/{enabled} assertions")
        };

        println!(
            "{:<38} {:>3}  {:>7}ms  {:>9}B  {}{}",
            case.name, response.status, elapsed, response.size, note, assertion_note
        );
        if !case_failures.is_empty() {
            failures.push(format!("{}: {}", case.name, case_failures.join("; ")));
        }

        let history = crate::storage::record_send(
            &state,
            &workspace_id,
            &snapshot_input,
            &response,
            Some(case.name.clone()),
            Some(env.map(|environment| environment.name.clone())),
        );
        if let Err(error) = history {
            failures.push(format!("{}: history failed: {error}", case.name));
        }
        completed += 1;
    }

    // Flows run after the single-request cases, against the same workspace and
    // environment. Their variables stay in memory, so flows never leak state
    // into each other.
    println!("\nFlows · {}", flows.len());
    run_flows(&state, &data, &flows, &mut failures).await;

    let persisted = crate::storage::load_workspace(&state, &workspace_id).expect("reload");
    if persisted.history.len() < completed {
        failures.push(format!(
            "history persisted {} entries, expected at least {completed}",
            persisted.history.len()
        ));
    }

    // History and config are gitignored, so give the commit step a tracked
    // change to commit.
    let note_path = root
        .join("workspaces")
        .join(&data.workspace.slug)
        .join("e2e-note.txt");
    let _ = fs::write(&note_path, "e2e run\n");

    let workspace_root = root.join("workspaces").join(&data.workspace.slug);
    match git::commit(&state, &workspace_root, "e2e: public API regression").await {
        Ok(result) if result.committed => println!("\nGit commit: {} {}", result.message, result.commit.map(|commit| commit.hash).unwrap_or_default()),
        Ok(result) => failures.push(format!("git commit skipped: {}", result.message)),
        Err(error) => failures.push(format!("git commit failed: {error}")),
    }

    println!(
        "\n{} cases executed, {} flows run, {} failed · history={} · temp={}\n",
        completed,
        flows.len(),
        failures.len(),
        persisted.history.len(),
        root.display()
    );
    if !failures.is_empty() {
        eprintln!("Failures:");
        for failure in &failures {
            eprintln!("  - {failure}");
        }
    }
    if std::env::var("YAME_E2E_KEEP").is_err() {
        let _ = fs::remove_dir_all(&root);
    }
    assert!(failures.is_empty(), "public API e2e failures: {failures:#?}");
}

// Offline checks for the assertion expectations; the network suite above covers
// the wiring end to end.
#[cfg(test)]
mod tests {
    use super::*;

    fn case(expect_assertion_failure: Option<&str>) -> E2ECase {
        E2ECase {
            id: "case".into(),
            name: "case".into(),
            expect_status: None,
            contains: None,
            content_type_prefix: None,
            expect_error_kind: None,
            min_size: None,
            timeout_ms: None,
            follow_redirects: None,
            expect_assertion_failure: expect_assertion_failure.map(str::to_string),
        }
    }

    fn run(id: &str, status: &str) -> AssertionRun {
        AssertionRun {
            assertion_id: id.into(),
            name: format!("assertion {id}"),
            expression: "status equals 200".into(),
            status: status.into(),
            actual: None,
            expected: None,
            message: (status == "failed").then(|| "expected 201, got 200".to_string()),
        }
    }

    #[test]
    fn passes_when_every_enabled_assertion_is_ok() {
        let runs = [run("a", "ok"), run("b", "skipped")];
        assert!(assertion_issues(&case(None), &runs).is_empty());
    }

    #[test]
    fn fails_when_an_assertion_fails_unexpectedly() {
        let runs = [run("a", "ok"), run("b", "failed")];
        let issues = assertion_issues(&case(None), &runs);
        assert_eq!(issues.len(), 1, "{issues:?}");
        assert!(issues[0].contains("expected 201, got 200"), "{issues:?}");
    }

    #[test]
    fn accepts_the_declared_failing_assertion() {
        let runs = [run("ast_e2e_pass", "ok"), run("ast_e2e_fail", "failed")];
        assert!(assertion_issues(&case(Some("ast_e2e_fail")), &runs).is_empty());
    }

    #[test]
    fn rejects_a_case_whose_declared_assertion_passed() {
        let runs = [run("ast_e2e_pass", "ok"), run("ast_e2e_fail", "failed")];
        let issues = assertion_issues(&case(Some("ast_e2e_pass")), &runs);
        assert_eq!(issues.len(), 2, "{issues:?}");
    }

    #[test]
    fn rejects_an_unknown_declared_assertion() {
        let runs = [run("a", "ok")];
        let issues = assertion_issues(&case(Some("missing")), &runs);
        assert_eq!(issues.len(), 1, "{issues:?}");
        assert!(issues[0].contains("not found"), "{issues:?}");
    }
}