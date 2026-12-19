//! Import API definitions from common export formats.
//!
//! Every converter produces the same intermediate tree, so the writer only
//! needs to know how to create collections, folders, requests and
//! environments through the regular storage layer.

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
pub enum ImportedNode {
    Folder {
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
        folders: count_folders(&project.children),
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
    let collection = storage::create_node(
        state,
        CreateNodeInput {
            workspace_id: workspace_id.to_string(),
            parent_id: None,
            node_type: "collection".into(),
            name: project.name.clone(),
        },
    )?;
    let collection_id = match collection {
        TreeNode::Collection(node) => node.id,
        _ => return Err("Failed to create the imported collection".into()),
    };
    write_nodes(state, workspace_id, &collection_id, &project.children)?;

    let mut imported_env_ids = Vec::new();
    for environment in &project.environments {
        let saved = storage::save_environment(
            state,
            SaveEnvironmentInput {
                workspace_id: workspace_id.to_string(),
                env: EnvironmentInput {
                    id: None,
                    name: environment.name.clone(),
                    variables: environment
                        .variables
                        .iter()
                        .map(|(key, value)| EnvironmentVariable {
                            key: key.clone(),
                            value: value.clone(),
                            enabled: true,
                            secret: false,
                        })
                        .collect(),
                    make_active: false,
                },
            },
        )?;
        imported_env_ids.push(saved.id);
    }

    let active = storage::load_workspace(state, workspace_id)?
        .workspace
        .active_environment_id;
    if active.is_none() {
        if let Some(env_id) = imported_env_ids.first() {
            storage::set_active_environment(state, workspace_id, Some(env_id.clone()))?;
        }
    }
    Ok(())
}

fn write_nodes(
    state: &AppState,
    workspace_id: &str,
    parent_id: &str,
    nodes: &[ImportedNode],
) -> Result<(), String> {
    for node in nodes {
        match node {
            ImportedNode::Folder { name, children } => {
                let created = storage::create_node(
                    state,
                    CreateNodeInput {
                        workspace_id: workspace_id.to_string(),
                        parent_id: Some(parent_id.to_string()),
                        node_type: "folder".into(),
                        name: name.clone(),
                    },
                )?;
                let folder_id = match created {
                    TreeNode::Folder(node) => node.id,
                    _ => return Err("Failed to create an imported folder".into()),
                };
                write_nodes(state, workspace_id, &folder_id, children)?;
            }
            ImportedNode::Request(request) => {
                let created = storage::create_node(
                    state,
                    CreateNodeInput {
                        workspace_id: workspace_id.to_string(),
                        parent_id: Some(parent_id.to_string()),
                        node_type: "request".into(),
                        name: request.name.clone(),
                    },
                )?;
                let request_id = match created {
                    TreeNode::Request(node) => node.id,
                    _ => return Err("Failed to create an imported request".into()),
                };
                storage::update_request(
                    state,
                    workspace_id,
                    &request_id,
                    RequestPatch {
                        name: Some(request.name.clone()),
                        method: Some(request.method.clone()),
                        url: Some(request.url.clone()),
                        params: Some(request.params.clone()),
                        headers: Some(request.headers.clone()),
                        body: Some(request.body.clone()),
                        auth: Some(request.auth.clone()),
                        docs: Some(request.docs.clone()),
                        hooks: None,
                        disabled_global_hook_ids: None,
                    },
                )?;
            }
        }
    }
    Ok(())
}

fn count_folders(nodes: &[ImportedNode]) -> usize {
    nodes
        .iter()
        .map(|node| match node {
            ImportedNode::Folder { children, .. } => 1 + count_folders(children),
            ImportedNode::Request(_) => 0,
        })
        .sum()
}

fn count_requests(nodes: &[ImportedNode]) -> usize {
    nodes
        .iter()
        .map(|node| match node {
            ImportedNode::Folder { children, .. } => count_requests(children),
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
                ImportedNode::Folder { children, .. } => {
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
            fs_lock: std::sync::Mutex::new(()),
            git: crate::state::GitRuntime::default(),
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
            TreeNode::Collection(collection) if collection.name == "Pet API"
        )));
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
        assert_eq!(count_folders(&project.children), 1);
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
        assert_eq!(count_folders(&project.children), 1);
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
}
