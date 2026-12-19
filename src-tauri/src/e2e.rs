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

use crate::git;
use crate::http;
use crate::models::{
    AppConfig, Environment, FormField, HistoryInput, KeyValue, RequestNode, SendRequestInput,
    TreeNode, WireBody, WorkspaceData,
};
use crate::state::{AppState, GitRuntime};
use base64::Engine as _;
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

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
            TreeNode::Collection(collection) => collect_requests(&collection.children, out),
            TreeNode::Folder(folder) => collect_requests(&folder.children, out),
        }
    }
}

fn interpolate(
    text: &str,
    variables: &HashMap<String, String>,
    missing: &mut Vec<String>,
) -> String {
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

fn build_input(
    request: &RequestNode,
    case: &E2ECase,
    env: Option<&Environment>,
    config: &AppConfig,
    request_id: &str,
) -> Result<(SendRequestInput, Vec<String>), String> {
    let mut variables = HashMap::new();
    if let Some(environment) = env {
        for variable in &environment.variables {
            if variable.enabled && !variable.key.is_empty() {
                variables.insert(variable.key.clone(), variable.value.clone());
            }
        }
    }
    let mut missing = Vec::new();

    let mut url = interpolate(&request.url, &variables, &mut missing);
    let mut query_pairs = Vec::new();
    for param in &request.params {
        if !param.enabled || param.key.trim().is_empty() {
            continue;
        }
        query_pairs.push((
            interpolate(&param.key, &variables, &mut missing),
            interpolate(&param.value, &variables, &mut missing),
        ));
    }
    let mut headers = resolved_headers(&request.headers, &variables, &mut missing);
    let auth = &request.auth;
    match auth.auth_type.as_str() {
        "bearer" => {
            let token = interpolate(&auth.token, &variables, &mut missing);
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
            let username = interpolate(&auth.username, &variables, &mut missing);
            let password = interpolate(&auth.password, &variables, &mut missing);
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
            let key = interpolate(&auth.key, &variables, &mut missing);
            let value = interpolate(&auth.value, &variables, &mut missing);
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

    let raw = interpolate(&request.body.raw, &variables, &mut missing);
    let form = resolved_form(&request.body.form, &variables, &mut missing);
    let body = WireBody {
        kind: request.body.body_type.clone(),
        raw: Some(raw),
        form,
        file_path: request.body.file_path.clone(),
        file_name: request.body.file_name.clone(),
    };

    let timeout_ms = case
        .timeout_ms
        .unwrap_or(config.request.timeout_ms)
        .clamp(1_000, 300_000);
    let follow_redirects = case
        .follow_redirects
        .unwrap_or(config.request.follow_redirects);

    let input = SendRequestInput {
        request_id: request_id.to_string(),
        method: request.method.clone(),
        url,
        headers,
        body,
        timeout_ms,
        follow_redirects,
        max_redirects: config.request.max_redirects,
        verify_tls: config.request.verify_tls,
    };
    Ok((input, missing))
}

fn active_environment(data: &WorkspaceData) -> Option<&Environment> {
    let active = data.workspace.active_environment_id.as_deref();
    data.environments
        .iter()
        .find(|environment| Some(environment.id.as_str()) == active)
        .or_else(|| data.environments.first())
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
        fs_lock: Mutex::new(()),
        git: GitRuntime::default(),
    };

    crate::storage::init(&state).expect("storage init");
    git::ensure_repo(&state).expect("git init");
    let boot = crate::storage::bootstrap(&state).expect("bootstrap");
    let data = boot.active_workspace.expect("active workspace");
    let workspace_id = data.workspace.id.clone();
    let env = active_environment(&data);
    let config = state.config();
    let mut requests = Vec::new();
    collect_requests(&data.tree, &mut requests);
    println!(
        "\nPublic API regression · workspace={} · env={} · requests={} · cases={}\n",
        data.workspace.name,
        env.map(|item| item.name.as_str()).unwrap_or("none"),
        requests.len(),
        cases.len()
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
        let (input, missing) = match build_input(request, case, env, &config, &request_id) {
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
        let response = http::execute(&state, input).await;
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

        println!(
            "{:<38} {:>3}  {:>7}ms  {:>9}B  {}",
            case.name, response.status, elapsed, response.size, note
        );
        if !case_failures.is_empty() {
            failures.push(format!("{}: {}", case.name, case_failures.join("; ")));
        }

        let history = crate::storage::add_history(
            &state,
            &workspace_id,
            HistoryInput {
                method: request.method.clone(),
                url: response.final_url.clone(),
                status: Some(response.status),
                time_ms: Some(response.time_ms),
                size: Some(response.size),
                request_id: Some(request.id.clone()),
                request_name: Some(case.name.clone()),
                error: response.error.as_ref().map(|error| error.message.clone()),
            },
        );
        if let Err(error) = history {
            failures.push(format!("{}: history failed: {error}", case.name));
        }
        completed += 1;
    }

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

    match git::commit(&state, "e2e: public API regression").await {
        Ok(result) if result.committed => println!("\nGit commit: {} {}", result.message, result.commit.map(|commit| commit.hash).unwrap_or_default()),
        Ok(result) => failures.push(format!("git commit skipped: {}", result.message)),
        Err(error) => failures.push(format!("git commit failed: {error}")),
    }

    println!(
        "\n{} cases executed, {} failed · history={} · temp={}\n",
        completed,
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