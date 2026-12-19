//! Apifox project export (`.apifox.json`).

use super::{
    description, form_body, kv, plain_body, pretty, schema_sample, text, ImportedEnvironment,
    ImportedNode, ImportedProject, ImportedRequest,
};
use crate::models::{AuthConfig, FormField, KeyValue, RequestBody};
use serde_json::{Map, Value};

pub fn convert(document: &Value) -> Result<ImportedProject, String> {
    let info = document.get("info").unwrap_or(&Value::Null);
    let name = text(info.get("name"));
    let name = if name.trim().is_empty() {
        "Apifox import".to_string()
    } else {
        name
    };

    let servers = Servers::from_document(document);
    let common_headers = common_headers(document);
    let definitions = definitions_document(document);

    let mut children = Vec::new();
    let root_context = Context {
        server_ref: String::new(),
        auth: AuthConfig::default(),
    };
    for root in document
        .get("apiCollection")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let context = root_context.enter(root);
        if root.get("api").is_some() {
            children.push(ImportedNode::Request(request(
                root,
                &context,
                &servers,
                &common_headers,
                &definitions,
            )));
        } else {
            walk_items(
                root.get("items").and_then(Value::as_array),
                &context,
                &servers,
                &common_headers,
                &definitions,
                &mut children,
            );
        }
    }

    Ok(ImportedProject {
        format: "Apifox".into(),
        name,
        children,
        environments: environments(document, &servers),
    })
}

fn walk_items(
    items: Option<&Vec<Value>>,
    context: &Context,
    servers: &Servers,
    common_headers: &[KeyValue],
    definitions: &Value,
    out: &mut Vec<ImportedNode>,
) {
    for item in items.into_iter().flatten() {
        if item.get("api").is_some() {
            out.push(ImportedNode::Request(request(
                item,
                context,
                servers,
                common_headers,
                definitions,
            )));
            continue;
        }
        let child_context = context.enter(item);
        let mut children = Vec::new();
        walk_items(
            item.get("items").and_then(Value::as_array),
            &child_context,
            servers,
            common_headers,
            definitions,
            &mut children,
        );
        let folder_name = text(item.get("name"));
        if folder_name.trim().is_empty() && children.len() == 1 {
            out.extend(children);
            continue;
        }
        out.push(ImportedNode::Folder {
            name: non_empty(&folder_name, "Folder"),
            children,
        });
    }
}

#[derive(Clone)]
struct Context {
    server_ref: String,
    auth: AuthConfig,
}

impl Context {
    fn enter(&self, node: &Value) -> Self {
        let mut next = self.clone();
        if let Some(server) = node.get("serverId").and_then(Value::as_str) {
            if !server.is_empty() {
                next.server_ref = server.to_string();
            }
        }
        if let Some(auth) = auth_from(node.get("auth")) {
            next.auth = auth;
        }
        next
    }
}

fn request(
    node: &Value,
    context: &Context,
    servers: &Servers,
    common_headers: &[KeyValue],
    definitions: &Value,
) -> ImportedRequest {
    let api = node.get("api").unwrap_or(&Value::Null);
    let context = context.enter(api);
    let name = non_empty(&text(node.get("name")), "Request");
    let method = {
        let method = text(api.get("method")).to_uppercase();
        if method.is_empty() {
            "GET".to_string()
        } else {
            method
        }
    };
    let parameters = api.get("parameters").unwrap_or(&Value::Null);

    let mut url = servers.url_for(&context.server_ref, &text(api.get("path")));
    for parameter in parameters
        .get("path")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let name = text(parameter.get("name"));
        if name.is_empty() {
            continue;
        }
        if let Some(value) = parameter_value(parameter) {
            url = url
                .replace(&format!("{{{name}}}"), &value)
                .replace(&format!(":{name}"), &value);
        }
    }

    let mut params = key_values(parameters.get("query"), false);
    params.retain(|param| !param.key.is_empty());
    let mut headers = key_values(parameters.get("header"), false);
    for common in common_headers {
        if !headers
            .iter()
            .any(|header| header.key.eq_ignore_ascii_case(&common.key))
        {
            headers.push(common.clone());
        }
    }
    headers.retain(|header| !header.key.is_empty());

    ImportedRequest {
        name,
        method,
        url,
        params,
        headers,
        body: request_body(api.get("requestBody"), definitions),
        auth: context.auth.clone(),
        docs: text(api.get("description")),
    }
}

fn key_values(list: Option<&Value>, skip_disabled: bool) -> Vec<KeyValue> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let key = text(item.get("name"));
            if key.is_empty() {
                return None;
            }
            let enabled = item.get("enable").and_then(Value::as_bool).unwrap_or(true);
            if skip_disabled && !enabled {
                return None;
            }
            Some(kv(
                key,
                parameter_value(item).unwrap_or_default(),
                enabled,
                description(item.get("description")),
            ))
        })
        .collect()
}

fn parameter_value(item: &Value) -> Option<String> {
    for key in ["example", "defaultValue"] {
        if let Some(value) = item.get(key) {
            if !value.is_null() {
                return Some(text(Some(value)));
            }
        }
    }
    item.get("schema")
        .and_then(|schema| schema.get("default"))
        .map(|value| text(Some(value)))
}

fn request_body(body: Option<&Value>, definitions: &Value) -> RequestBody {
    let Some(body) = body else {
        return RequestBody::default();
    };
    let content_type = text(body.get("type"));
    let parameters = body.get("parameters").and_then(Value::as_array);
    let example = body
        .get("examples")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .map(|example| text(example.get("value")))
        .unwrap_or_default();

    match content_type.as_str() {
        "none" | "" => RequestBody::default(),
        "application/json" | "application/ld+json" => {
            let raw = if !example.trim().is_empty() {
                example
            } else {
                body.get("jsonSchema")
                    .map(|schema| pretty(&schema_sample(schema, definitions, 0)))
                    .unwrap_or_default()
            };
            plain_body("json", raw)
        }
        "multipart/form-data" => form_body("form-data", form_fields(parameters, true)),
        "application/x-www-form-urlencoded" => {
            form_body("x-www-form-urlencoded", form_fields(parameters, false))
        }
        "application/octet-stream" => RequestBody {
            body_type: "binary".into(),
            ..Default::default()
        },
        "application/xml" | "text/xml" => plain_body("xml", example),
        other if other.starts_with("text/") => plain_body("text", example),
        _ => {
            if body.get("jsonSchema").is_some() {
                let raw = if !example.trim().is_empty() {
                    example
                } else {
                    body.get("jsonSchema")
                        .map(|schema| pretty(&schema_sample(schema, definitions, 0)))
                        .unwrap_or_default()
                };
                plain_body("json", raw)
            } else {
                plain_body("text", example)
            }
        }
    }
}

fn form_fields(parameters: Option<&Vec<Value>>, allow_files: bool) -> Vec<FormField> {
    parameters
        .into_iter()
        .flatten()
        .filter_map(|parameter| {
            let key = text(parameter.get("name"));
            if key.is_empty() {
                return None;
            }
            let is_file = allow_files
                && (text(parameter.get("type")) == "file"
                    || parameter
                        .get("schema")
                        .and_then(|schema| schema.get("format"))
                        .and_then(Value::as_str)
                        == Some("binary"));
            Some(FormField {
                key,
                value: if is_file {
                    String::new()
                } else {
                    parameter_value(parameter).unwrap_or_default()
                },
                enabled: parameter
                    .get("enable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                field_type: if is_file { "file" } else { "text" }.into(),
                file_path: None,
                file_name: None,
            })
        })
        .collect()
}

fn auth_from(auth: Option<&Value>) -> Option<AuthConfig> {
    let auth = auth?;
    let auth_type = text(auth.get("type")).to_lowercase();
    if auth_type.is_empty() || auth_type == "inherit" {
        return None;
    }
    if auth_type == "none" {
        return Some(AuthConfig::default());
    }
    let mut config = AuthConfig::default();
    match auth_type.as_str() {
        "bearer" => {
            config.auth_type = "bearer".into();
            config.token = text(
                auth.get("bearer")
                    .and_then(|value| value.get("token")),
            );
        }
        "basic" => {
            config.auth_type = "basic".into();
            let basic = auth.get("basic").unwrap_or(&Value::Null);
            config.username = text(basic.get("username"));
            config.password = text(basic.get("password"));
        }
        "apikey" => {
            config.auth_type = "apiKey".into();
            let apikey = auth.get("apikey").unwrap_or(&Value::Null);
            let entry = apikey
                .as_array()
                .and_then(|items| items.first())
                .unwrap_or(apikey);
            config.key = text(entry.get("key"));
            config.value = text(entry.get("value"));
            if text(entry.get("in")) == "query" {
                config.add_to = "query".into();
            }
        }
        _ => return None,
    }
    Some(config)
}

fn common_headers(document: &Value) -> Vec<KeyValue> {
    document
        .get("commonParameters")
        .and_then(|parameters| parameters.get("parameters"))
        .and_then(|parameters| parameters.get("header"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|header| {
            let key = text(header.get("name"));
            if key.is_empty() {
                return None;
            }
            let enabled = header
                .get("defaultEnable")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut value = text(header.get("defaultValue"));
            // Apifox mock scripts are not portable; leave the value blank.
            if value.contains("{%") {
                value = String::new();
            }
            Some(kv(key, value, enabled, None))
        })
        .collect()
}

fn definitions_document(document: &Value) -> Value {
    let mut definitions = Map::new();
    for collection in document
        .get("schemaCollection")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        collect_definitions(collection, &mut definitions);
    }
    serde_json::json!({ "definitions": definitions })
}

fn collect_definitions(node: &Value, out: &mut Map<String, Value>) {
    for item in node
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(schema) = item.get("schema").and_then(|schema| schema.get("jsonSchema")) {
            let id = text(item.get("id"));
            if let Some(key) = id.strip_prefix("#/definitions/") {
                out.insert(key.to_string(), schema.clone());
            }
        }
        collect_definitions(item, out);
    }
}

#[derive(Default)]
struct Servers {
    entries: Vec<ServerEntry>,
}

struct ServerEntry {
    /// Identifiers used by APIs / folders to reference this server.
    refs: Vec<String>,
    variable: String,
    env_key: String,
}

impl Servers {
    fn from_document(document: &Value) -> Self {
        let mut entries = Vec::new();
        let mut used_names = Vec::new();
        for server in document
            .get("projectSetting")
            .and_then(|setting| setting.get("servers"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let id = text(server.get("id"));
            let name = text(server.get("name"));
            let module_id = server
                .get("moduleId")
                .map(|value| text(Some(value)))
                .unwrap_or_default();
            let is_default = id == "default" || entries.is_empty();
            let variable = if is_default {
                unique_name("baseUrl", &mut used_names)
            } else {
                let base = format!("baseUrl_{}", sanitize(&name));
                unique_name(&base, &mut used_names)
            };
            let mut refs = vec![id.clone()];
            if is_default {
                refs.push("default".into());
                refs.push(String::new());
                if !module_id.is_empty() {
                    refs.push(module_id.clone());
                }
            }
            entries.push(ServerEntry {
                refs,
                variable,
                env_key: if is_default { module_id } else { id },
            });
        }
        if entries.is_empty() {
            entries.push(ServerEntry {
                refs: vec![String::new(), "default".into()],
                variable: "baseUrl".into(),
                env_key: String::new(),
            });
        }
        Self { entries }
    }

    fn variable(&self, reference: &str) -> &str {
        self.entries
            .iter()
            .find(|entry| entry.refs.iter().any(|item| item == reference))
            .map(|entry| entry.variable.as_str())
            .unwrap_or("baseUrl")
    }

    fn url_for(&self, reference: &str, path: &str) -> String {
        let path = path.trim();
        if path.starts_with("http://") || path.starts_with("https://") {
            return path.to_string();
        }
        let base = format!("{{{{{}}}}}", self.variable(reference));
        if path.is_empty() {
            return base;
        }
        if path.starts_with('/') {
            format!("{base}{path}")
        } else {
            format!("{base}/{path}")
        }
    }
}

fn environments(document: &Value, servers: &Servers) -> Vec<ImportedEnvironment> {
    document
        .get("environments")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|environment| {
            let mut variables: Vec<(String, String)> = Vec::new();
            variables.push(("baseUrl".into(), text(environment.get("baseUrl"))));
            if let Some(base_urls) = environment.get("baseUrls").and_then(Value::as_object) {
                for entry in &servers.entries {
                    if entry.variable == "baseUrl" || entry.env_key.is_empty() {
                        continue;
                    }
                    let value = base_urls
                        .get(&entry.env_key)
                        .map(|value| text(Some(value)))
                        .unwrap_or_default();
                    if !value.is_empty() {
                        variables.push((entry.variable.clone(), value));
                    }
                }
            }
            for variable in environment
                .get("variables")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let key = text(variable.get("name"));
                if key.is_empty() || variables.iter().any(|(existing, _)| existing == &key) {
                    continue;
                }
                variables.push((key, text(variable.get("value"))));
            }
            ImportedEnvironment {
                name: non_empty(
                    &text(environment.get("name")),
                    "Imported environment",
                ),
                variables,
            }
        })
        .collect()
}

fn non_empty(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize(value: &str) -> String {
    let mut output: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect();
    while output.contains("__") {
        output = output.replace("__", "_");
    }
    let output = output.trim_matches('_').to_string();
    if output.is_empty() {
        "server".into()
    } else {
        output
    }
}

fn unique_name(base: &str, used: &mut Vec<String>) -> String {
    if !used.iter().any(|name| name == base) {
        used.push(base.to_string());
        return base.to_string();
    }
    let mut index = 2;
    loop {
        let candidate = format!("{base}_{index}");
        if !used.iter().any(|name| name == &candidate) {
            used.push(candidate.clone());
            return candidate;
        }
        index += 1;
    }
}