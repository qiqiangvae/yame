//! Import API definitions from common export formats.
//!
//! Every converter produces the same intermediate tree, so the writer only
//! needs to know how to create folders, requests and environments through the
//! regular storage layer.

mod apifox;
mod openapi;
mod postman;

use crate::models::*;
use crate::state::AppState;
use crate::storage;
use serde_json::Value;

#[derive(Debug)]
pub struct ImportedProject {
    pub format: String,
    pub name: String,
    pub children: Vec<ImportedNode>,
    pub environments: Vec<ImportedEnvironment>,
}

#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub enum ImportedNode {
    Container {
        name: String,
        children: Vec<ImportedNode>,
    },
    Request(ImportedRequest),
}

#[derive(Clone, Debug, Default)]
pub struct ImportedRequest {
    pub name: String,
    pub method: String,
    pub url: String,
    pub params: Vec<KeyValue>,
    pub headers: Vec<KeyValue>,
    pub body: RequestBody,
    pub auth: AuthConfig,
    pub docs: String,
}

#[derive(Debug)]
pub struct ImportedEnvironment {
    pub name: String,
    pub variables: Vec<(String, String)>,
}

enum Source {
    Apifox,
    Postman,
    OpenApi,
    Swagger,
}

pub fn import(
    state: &AppState,
    workspace_id: &str,
    path: &str,
) -> Result<ImportSummary, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {e}", path))?;
    let document = parse_document(&raw)?;
    let source = detect(&document)?;
    let project = match source {
        Source::Apifox => apifox::convert(&document)?,
        Source::Postman => postman::convert(&document)?,
        Source::OpenApi | Source::Swagger => openapi::convert(&document)?,
    };

    write_project(state, workspace_id, &project)?;
    Ok(ImportSummary {
        format: project.format,
        project: project.name,
        containers: count_containers(&project.children),
        requests: count_requests(&project.children),
        environments: project.environments.len(),
    })
}

fn parse_document(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err("The selected file is empty".into());
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return Ok(value);
    }
    serde_yaml::from_str::<Value>(trimmed)
        .map_err(|_| "The selected file is not valid JSON or YAML".to_string())
}

fn detect(document: &Value) -> Result<Source, String> {
    let apifox_app = document
        .get("$schema")
        .and_then(|schema| schema.get("app"))
        .and_then(Value::as_str);
    if apifox_app == Some("apifox") || document.get("apiCollection").is_some() {
        return Ok(Source::Apifox);
    }

    let postman_schema = document
        .get("info")
        .and_then(|info| info.get("schema"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    if postman_schema.contains("getpostman.com")
        || document
            .get("info")
            .and_then(|info| info.get("_postman_id"))
            .is_some()
    {
        return Ok(Source::Postman);
    }

    if document.get("openapi").is_some() {
        return Ok(Source::OpenApi);
    }
    if document.get("swagger").and_then(Value::as_str) == Some("2.0") {
        return Ok(Source::Swagger);
    }

    Err("Unrecognized API file. Supported formats: Apifox, Postman v2.1, OpenAPI 3, Swagger 2.0".into())
}

fn write_project(
    state: &AppState,
    workspace_id: &str,
    project: &ImportedProject,
) -> Result<(), String> {
    let nodes = batch_nodes(&project.children);
    storage::import_batch(state, workspace_id, &project.name, &nodes)?;

    let current = storage::load_workspace(state, workspace_id)?;
    let mut imported_env_ids = Vec::new();
    for environment in &project.environments {
        let imported_variables = environment_variables(environment);
        let existing = current
            .environments
            .iter()
            .find(|item| item.name.trim() == environment.name.trim());
        let (id, variables) = match existing {
            Some(existing) => (
                Some(existing.id.clone()),
                merge_variables(existing, imported_variables),
            ),
            None => (None, imported_variables),
        };
        let saved = storage::save_environment(
            state,
            SaveEnvironmentInput {
                workspace_id: workspace_id.to_string(),
                env: EnvironmentInput {
                    id,
                    name: environment.name.clone(),
                    variables,
                    make_active: false,
                },
            },
        )?;
        imported_env_ids.push(saved.id);
    }

    if current.workspace.active_environment_id.is_none() {
        if let Some(env_id) = imported_env_ids.first() {
            storage::set_active_environment(state, workspace_id, Some(env_id.clone()))?;
        }
    }
    Ok(())
}

fn environment_variables(environment: &ImportedEnvironment) -> Vec<EnvironmentVariable> {
    let mut variables: Vec<EnvironmentVariable> = Vec::new();
    for (key, value) in &environment.variables {
        if variables.iter().any(|variable| variable.key == *key) {
            continue;
        }
        variables.push(EnvironmentVariable {
            key: key.clone(),
            value: value.clone(),
            enabled: true,
            secret: false,
        });
    }
    variables
}

/// Re-importing refreshes ordinary values but never overwrites secrets the
/// user already filled in; variables missing from the import are kept.
fn merge_variables(
    existing: &Environment,
    imported: Vec<EnvironmentVariable>,
) -> Vec<EnvironmentVariable> {
    let mut merged = existing.variables.clone();
    let mut remaining = imported;
    for variable in &mut merged {
        let Some(index) = remaining
            .iter()
            .position(|candidate| candidate.key == variable.key)
        else {
            continue;
        };
        let imported = remaining.remove(index);
        if variable.secret && !variable.value.trim().is_empty() {
            continue;
        }
        *variable = imported;
    }
    merged.extend(remaining);
    merged
}

fn batch_nodes(nodes: &[ImportedNode]) -> Vec<storage::ImportBatchNode> {
    nodes
        .iter()
        .map(|node| match node {
            ImportedNode::Container { name, children } => storage::ImportBatchNode {
                name: name.clone(),
                request: None,
                children: batch_nodes(children),
            },
            ImportedNode::Request(request) => storage::ImportBatchNode {
                name: request.name.clone(),
                request: Some(storage::ImportBatchRequest {
                    method: request.method.clone(),
                    url: request.url.clone(),
                    params: request.params.clone(),
                    headers: request.headers.clone(),
                    body: request.body.clone(),
                    auth: request.auth.clone(),
                    docs: request.docs.clone(),
                }),
                children: Vec::new(),
            },
        })
        .collect()
}

fn count_containers(nodes: &[ImportedNode]) -> usize {
    nodes
        .iter()
        .map(|node| match node {
            ImportedNode::Container { children, .. } => 1 + count_containers(children),
            ImportedNode::Request(_) => 0,
        })
        .sum()
}

fn count_requests(nodes: &[ImportedNode]) -> usize {
    nodes
        .iter()
        .map(|node| match node {
            ImportedNode::Container { children, .. } => count_requests(children),
            ImportedNode::Request(_) => 1,
        })
        .sum()
}

/* ------------------------------------------------------------------ */
/* shared helpers                                                      */
/* ------------------------------------------------------------------ */

pub(crate) fn kv(
    key: impl Into<String>,
    value: impl Into<String>,
    enabled: bool,
    description: Option<String>,
) -> KeyValue {
    KeyValue {
        key: key.into(),
        value: value.into(),
        enabled,
        description,
    }
}

pub(crate) fn plain_body(body_type: &str, raw: String) -> RequestBody {
    RequestBody {
        body_type: body_type.to_string(),
        raw,
        ..Default::default()
    }
}

pub(crate) fn form_body(body_type: &str, form: Vec<FormField>) -> RequestBody {
    RequestBody {
        body_type: body_type.to_string(),
        form,
        ..Default::default()
    }
}

pub(crate) fn text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(value)) => value.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

pub(crate) fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

pub(crate) fn description(value: Option<&Value>) -> Option<String> {
    let text = match value {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(Value::Object(map)) => map
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string(),
        _ => String::new(),
    };
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Resolve a local JSON pointer such as `#/components/schemas/Pet`.
pub(crate) fn resolve_ref<'a>(document: &'a Value, reference: &str) -> Option<&'a Value> {
    let pointer = reference.strip_prefix('#')?;
    document.pointer(pointer)
}

/// Sample value generated from a JSON Schema, resolving local `$ref`s.
pub(crate) fn schema_sample(schema: &Value, document: &Value, depth: usize) -> Value {
    if depth > 12 {
        return Value::Null;
    }
    if let Some(reference) = schema.get("$ref").and_then(Value::as_str) {
        if let Some(resolved) = resolve_ref(document, reference) {
            return schema_sample(resolved, document, depth + 1);
        }
    }
    if let Some(example) = schema.get("example") {
        return example.clone();
    }
    if let Some(default) = schema.get("default") {
        return default.clone();
    }
    if let Some(first) = schema.get("enum").and_then(Value::as_array).and_then(|items| items.first()) {
        return first.clone();
    }
    if let Some(all_of) = schema.get("allOf").and_then(Value::as_array) {
        let mut merged = serde_json::Map::new();
        for part in all_of {
            if let Value::Object(map) = schema_sample(part, document, depth + 1) {
                merged.extend(map);
            }
        }
        return Value::Object(merged);
    }
    for key in ["oneOf", "anyOf"] {
        if let Some(first) = schema.get(key).and_then(Value::as_array).and_then(|items| items.first()) {
            return schema_sample(first, document, depth + 1);
        }
    }

    match schema.get("type").and_then(Value::as_str).unwrap_or_default() {
        "object" | "" => {
            let mut object = serde_json::Map::new();
            if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
                for (name, property) in properties {
                    object.insert(name.clone(), schema_sample(property, document, depth + 1));
                }
            }
            Value::Object(object)
        }
        "array" => {
            let item = schema
                .get("items")
                .map(|items| schema_sample(items, document, depth + 1))
                .unwrap_or(Value::Null);
            Value::Array(vec![item])
        }
        "integer" | "number" => Value::from(0),
        "boolean" => Value::Bool(false),
        "null" => Value::Null,
        _ => Value::String(String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request_in<'a>(nodes: &'a [ImportedNode], name: &str) -> &'a ImportedRequest {
        for node in nodes {
            match node {
                ImportedNode::Request(request) if request.name == name => return request,
                ImportedNode::Container { children, .. } => {
                    if let Some(found) = children.iter().find_map(|child| match child {
                        ImportedNode::Request(request) if request.name == name => Some(request),
                        _ => None,
                    }) {
                        return found;
                    }
                }
                _ => {}
            }
        }
        panic!("request {name} not found");
    }

    #[test]
    fn writes_import_into_temporary_workspace() {
        let root = std::env::temp_dir().join(format!(
            "yame-import-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let state = AppState {
            root: root.clone(),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        };
        storage::init(&state).unwrap();
        let workspace = storage::create_workspace(&state, "Import test").unwrap();
        let file = root.join("collection.json");
        std::fs::write(
            &file,
            json!({
                "info": {
                    "name": "Pet API",
                    "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
                },
                "item": [{
                    "name": "List pets",
                    "request": { "method": "get", "url": "https://example.com/pets" }
                }]
            })
            .to_string(),
        )
        .unwrap();
        let summary = import(&state, &workspace.id, file.to_str().unwrap()).unwrap();
        assert_eq!(summary.format, "Postman");
        assert_eq!(summary.requests, 1);
        assert_eq!(summary.environments, 0);
        let data = storage::load_workspace(&state, &workspace.id).unwrap();
        assert!(data.tree.iter().any(|node| matches!(
            node,
            TreeNode::Folder(collection) if collection.name == "Pet API"
        )));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reimport_updates_matching_environments() {
        let root = std::env::temp_dir().join(format!(
            "yame-import-env-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let state = AppState {
            root: root.clone(),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        };
        storage::init(&state).unwrap();
        let workspace = storage::create_workspace(&state, "Env import").unwrap();
        let file = root.join("apifox.json");

        let write_document = |base_url: &str, token: &str, added: bool| {
            let mut variables = vec![
                json!({ "name": "baseUrl", "value": base_url }),
                json!({ "name": "token", "value": token }),
            ];
            if added {
                variables.push(json!({ "name": "added", "value": "new" }));
            }
            std::fs::write(
                &file,
                json!({
                    "$schema": { "app": "apifox" },
                    "info": { "name": "Kun" },
                    "projectSetting": { "servers": [] },
                    "apiCollection": [],
                    "environments": [{ "name": "Dev", "variables": variables }]
                })
                .to_string(),
            )
            .unwrap();
        };

        write_document("https://one", "placeholder", false);
        import(&state, &workspace.id, file.to_str().unwrap()).unwrap();

        let data = storage::load_workspace(&state, &workspace.id).unwrap();
        let dev = data
            .environments
            .iter()
            .find(|environment| environment.name == "Dev")
            .unwrap()
            .clone();
        storage::save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: workspace.id.clone(),
                env: EnvironmentInput {
                    id: Some(dev.id),
                    name: "Dev".into(),
                    variables: vec![
                        EnvironmentVariable {
                            key: "baseUrl".into(),
                            value: "manual".into(),
                            enabled: true,
                            secret: false,
                        },
                        EnvironmentVariable {
                            key: "token".into(),
                            value: "real-secret".into(),
                            enabled: true,
                            secret: true,
                        },
                        EnvironmentVariable {
                            key: "extra".into(),
                            value: "keep".into(),
                            enabled: true,
                            secret: false,
                        },
                    ],
                    make_active: false,
                },
            },
        )
        .unwrap();

        write_document("https://two", "placeholder-2", true);
        import(&state, &workspace.id, file.to_str().unwrap()).unwrap();

        let data = storage::load_workspace(&state, &workspace.id).unwrap();
        let collections: Vec<&str> = data
            .tree
            .iter()
            .filter_map(|node| match node {
                TreeNode::Folder(collection) => Some(collection.name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(collections, vec!["Kun", "Kun-2"]);
        assert_eq!(
            data.environments
                .iter()
                .filter(|environment| environment.name == "Dev")
                .count(),
            1
        );
        let dev = data
            .environments
            .iter()
            .find(|environment| environment.name == "Dev")
            .unwrap();
        let variable = |key: &str| dev.variables.iter().find(|item| item.key == key).unwrap();
        assert_eq!(variable("baseUrl").value, "https://two");
        assert_eq!(variable("token").value, "real-secret");
        assert!(variable("token").secret);
        assert_eq!(variable("extra").value, "keep");
        assert_eq!(variable("added").value, "new");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_supported_formats() {
        assert!(matches!(
            detect(&json!({"$schema": {"app": "apifox"}, "apiCollection": []})),
            Ok(Source::Apifox)
        ));
        assert!(matches!(
            detect(&json!({"info": {"schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"}})),
            Ok(Source::Postman)
        ));
        assert!(matches!(
            detect(&json!({"openapi": "3.0.0", "paths": {}})),
            Ok(Source::OpenApi)
        ));
        assert!(matches!(
            detect(&json!({"swagger": "2.0", "paths": {}})),
            Ok(Source::Swagger)
        ));
        assert!(detect(&json!({"hello": "world"})).is_err());
    }

    #[test]
    fn converts_postman_collection() {
        let document = json!({
            "info": {
                "name": "Pet API",
                "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
            },
            "variable": [{ "key": "baseUrl", "value": "https://api.example.com" }],
            "auth": { "type": "bearer", "bearer": [{ "key": "token", "value": "tkn" }] },
            "item": [{
                "name": "Pets",
                "item": [{
                    "name": "Create pet",
                    "request": {
                        "method": "post",
                        "url": {
                            "raw": "https://api.example.com/pets?debug=1",
                            "query": [{ "key": "debug", "value": "1" }]
                        },
                        "header": [{ "key": "X-Trace", "value": "1" }],
                        "body": {
                            "mode": "raw",
                            "raw": "{\"name\":\"Ada\"}",
                            "options": { "raw": { "language": "json" } }
                        }
                    }
                }]
            }]
        });
        let project = postman::convert(&document).unwrap();
        assert_eq!(project.name, "Pet API");
        assert_eq!(count_containers(&project.children), 1);
        assert_eq!(count_requests(&project.children), 1);
        assert_eq!(project.environments.len(), 1);
        let request = request_in(&project.children, "Create pet");
        assert_eq!(request.method, "POST");
        assert_eq!(request.url, "https://api.example.com/pets");
        assert_eq!(request.params[0].key, "debug");
        assert_eq!(request.headers[0].key, "X-Trace");
        assert_eq!(request.body.body_type, "json");
        assert_eq!(request.auth.auth_type, "bearer");
        assert_eq!(request.auth.token, "tkn");
    }

    #[test]
    fn converts_openapi_document() {
        let document = json!({
            "openapi": "3.0.0",
            "info": { "title": "Pets" },
            "servers": [{
                "url": "https://api.example.com/{version}",
                "variables": { "version": { "default": "v1" } }
            }],
            "paths": {
                "/pets/{id}": {
                    "get": {
                        "tags": ["pets"],
                        "summary": "Get pet",
                        "parameters": [
                            { "name": "id", "in": "path", "schema": { "default": "7" } },
                            { "name": "q", "in": "query", "schema": { "default": "ada" } }
                        ]
                    }
                }
            }
        });
        let project = openapi::convert(&document).unwrap();
        assert_eq!(project.name, "Pets");
        assert_eq!(project.environments[0].variables[0].1, "https://api.example.com/v1");
        assert_eq!(count_containers(&project.children), 1);
        let request = request_in(&project.children, "Get pet");
        assert_eq!(request.url, "{{baseUrl}}/pets/7");
        assert_eq!(request.method, "GET");
        assert_eq!(request.params[0].key, "q");
        assert_eq!(request.params[0].value, "ada");
    }

    #[test]
    fn converts_apifox_project() {
        let document = json!({
            "$schema": { "app": "apifox" },
            "info": { "name": "Kun" },
            "projectSetting": {
                "servers": [
                    { "id": "default", "name": "默认服务", "moduleId": 1 },
                    { "id": "py", "name": "Python Service", "moduleId": 1 }
                ]
            },
            "commonParameters": {
                "parameters": { "header": [
                    { "name": "X-Common", "defaultEnable": true, "defaultValue": "v" }
                ] }
            },
            "apiCollection": [{
                "name": "根目录",
                "serverId": "",
                "auth": {},
                "items": [{
                    "name": "Python",
                    "serverId": "py",
                    "auth": { "type": "bearer", "bearer": { "token": "{{token}}" } },
                    "items": [{
                        "name": "Run",
                        "api": {
                            "method": "post",
                            "path": "/run",
                            "serverId": "",
                            "parameters": {
                                "query": [{ "name": "q", "example": "x", "enable": true }]
                            },
                            "requestBody": {
                                "type": "application/json",
                                "examples": [{ "value": "{\"a\":1}" }],
                                "jsonSchema": { "type": "object" }
                            },
                            "cases": [{
                                "name": "案例",
                                "path": null,
                                "parameters": {
                                    "query": [{ "name": "q", "value": "case-q", "enable": true }],
                                    "header": [{ "relatedName": "X-Common", "value": "case-v", "enable": true }]
                                },
                                "requestBody": { "data": "{\"a\":2}", "parameters": [] },
                                "auth": {}
                            }],
                            "description": "Run it"
                        }
                    }]
                }]
            }],
            "environments": [{
                "name": "Dev",
                "baseUrl": "https://dev.example.com",
                "baseUrls": { "1": "https://dev.example.com", "py": "http://python:8080" },
                "variables": [{ "name": "token", "value": "tkn" }]
            }],
            "schemaCollection": []
        });
        let project = apifox::convert(&document).unwrap();
        assert_eq!(project.name, "Kun");
        assert_eq!(project.environments.len(), 1);
        assert_eq!(project.environments[0].variables[0].0, "baseUrl");
        assert_eq!(project.environments[0].variables[1].0, "baseUrl_Python_Service");
        let request = request_in(&project.children, "Run");
        assert_eq!(request.url, "{{baseUrl_Python_Service}}/run");
        assert_eq!(request.method, "POST");
        assert_eq!(request.auth.auth_type, "bearer");
        assert_eq!(request.params[0].value, "x");
        assert_eq!(request.headers[0].key, "X-Common");
        assert_eq!(request.body.body_type, "json");
        assert!(request.body.raw.contains("\"a\":1"));
        assert_eq!(request.docs, "Run it");
    }

    #[test]
    fn imports_requests_inside_nested_and_duplicate_folders() {
        let root = std::env::temp_dir().join(format!(
            "yame-import-nested-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let state = AppState {
            root: root.clone(),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        };
        storage::init(&state).unwrap();
        let workspace = storage::create_workspace(&state, "Nested import").unwrap();
        let file = root.join("apifox.json");
        std::fs::write(
            &file,
            json!({
                "info": { "name": "Nested" },
                "apiCollection": [{
                    "name": "根目录",
                    "items": [{
                        "name": "用户",
                        "items": [{
                            "name": "列表",
                            "api": { "method": "get", "path": "/users" }
                        }]
                    }, {
                        "name": "用户",
                        "items": [{
                            "name": "详情",
                            "api": { "method": "get", "path": "/users/1" }
                        }]
                    }]
                }],
                "environments": []
            })
            .to_string(),
        )
        .unwrap();
        let summary = import(&state, &workspace.id, file.to_str().unwrap()).unwrap();
        assert_eq!(summary.requests, 2);

        let data = storage::load_workspace(&state, &workspace.id).unwrap();
        let mut names = Vec::new();
        let mut stack: Vec<&[TreeNode]> = data
            .tree
            .iter()
            .filter(|node| matches!(node, TreeNode::Folder(_)))
            .map(std::slice::from_ref)
            .collect();
        while let Some(nodes) = stack.pop() {
            for node in nodes {
                match node {
                    TreeNode::Folder(folder) => {
                        names.push(folder.name.as_str());
                        stack.push(&folder.children);
                    }
                    TreeNode::Request(request) => names.push(request.name.as_str()),
                    _ => {}
                }
            }
        }
        assert!(names.contains(&"列表"), "nested request missing: {names:?}");
        assert!(names.contains(&"详情"), "nested request missing: {names:?}");
        let _ = std::fs::remove_dir_all(&root);
    }
}
