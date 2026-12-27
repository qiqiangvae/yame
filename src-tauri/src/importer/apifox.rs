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
            let definition = request(item, context, servers, common_headers, definitions);
            let api = item.get("api").unwrap_or(&Value::Null);
            let api_context = context.enter(api);
            let cases = case_requests(
                &definition,
                api,
                &api_context,
                servers,
                common_headers,
                definitions,
            );
            out.push(ImportedNode::Request(definition));
            out.extend(cases.into_iter().map(ImportedNode::Request));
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
        out.push(ImportedNode::Container {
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
    append_common_headers(&mut headers, common_headers);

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

/// Apifox stores interface cases under `api.cases`. Each case is imported as a
/// sibling request in the same folder, named after its parent API.
fn case_requests(
    definition: &ImportedRequest,
    api: &Value,
    context: &Context,
    servers: &Servers,
    common_headers: &[KeyValue],
    definitions: &Value,
) -> Vec<ImportedRequest> {
    let api_path = text(api.get("path"));
    let api_body = api.get("requestBody");
    api.get("cases")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(index, case)| {
            if !case.is_object() {
                return None;
            }
            Some(case_request(
                definition,
                &api_path,
                api_body,
                case,
                index,
                context,
                servers,
                common_headers,
                definitions,
            ))
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn case_request(
    definition: &ImportedRequest,
    api_path: &str,
    api_body: Option<&Value>,
    case: &Value,
    index: usize,
    context: &Context,
    servers: &Servers,
    common_headers: &[KeyValue],
    definitions: &Value,
) -> ImportedRequest {
    let parameters = case.get("parameters").unwrap_or(&Value::Null);
    let path = {
        let path = text(case.get("path"));
        if path.trim().is_empty() {
            api_path.to_string()
        } else {
            path
        }
    };
    let mut url = servers.url_for(&context.server_ref, &path);
    for parameter in parameters
        .get("path")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let key = parameter_key(parameter);
        if key.is_empty() {
            continue;
        }
        if let Some(value) = parameter_value(parameter) {
            url = url
                .replace(&format!("{{{key}}}"), &value)
                .replace(&format!(":{key}"), &value);
        }
    }

    let params = match parameters.get("query") {
        Some(_) => key_values(parameters.get("query"), false),
        None => definition.params.clone(),
    };
    let mut headers = match parameters.get("header") {
        Some(_) => key_values(parameters.get("header"), false),
        None => definition.headers.clone(),
    };
    append_common_headers(&mut headers, common_headers);

    ImportedRequest {
        name: case_name(definition, case, index),
        method: definition.method.clone(),
        url,
        params,
        headers,
        body: case_body(api_body, case.get("requestBody"), definitions)
            .unwrap_or_else(|| definition.body.clone()),
        auth: auth_from(case.get("auth")).unwrap_or_else(|| context.auth.clone()),
        docs: definition.docs.clone(),
    }
}

fn case_name(definition: &ImportedRequest, case: &Value, index: usize) -> String {
    let name = text(case.get("name"));
    let name = if name.trim().is_empty() {
        format!("Case {}", index + 1)
    } else {
        name.trim().to_string()
    };
    format!("{} - {}", definition.name, name)
}

fn append_common_headers(headers: &mut Vec<KeyValue>, common_headers: &[KeyValue]) {
    for common in common_headers {
        if !headers
            .iter()
            .any(|header| header.key.eq_ignore_ascii_case(&common.key))
        {
            headers.push(common.clone());
        }
    }
    headers.retain(|header| !header.key.is_empty());
}

/// Build a case body: JSON cases keep their raw `data`; form cases reuse the
/// API field definitions to tell text fields from file fields.
fn case_body(
    api_body: Option<&Value>,
    case_body: Option<&Value>,
    definitions: &Value,
) -> Option<RequestBody> {
    let case_body = case_body?;
    let content_type = {
        let content_type = text(case_body.get("type"));
        if content_type.is_empty() {
            api_body.map(|body| text(body.get("type"))).unwrap_or_default()
        } else {
            content_type
        }
    };
    let data = text(case_body.get("data"));
    let parameters = case_body.get("parameters");
    match content_type.as_str() {
        "application/json" | "application/ld+json" => Some(plain_body(
            "json",
            if data.trim().is_empty() {
                api_body
                    .map(|body| request_body(Some(body), definitions).raw)
                    .unwrap_or_default()
            } else {
                data
            },
        )),
        "multipart/form-data" => Some(form_body(
            "form-data",
            case_form_fields(parameters, api_body, true),
        )),
        "application/x-www-form-urlencoded" => Some(form_body(
            "x-www-form-urlencoded",
            case_form_fields(parameters, api_body, false),
        )),
        "application/xml" | "text/xml" => Some(plain_body("xml", data)),
        other if other.starts_with("text/") => Some(plain_body("text", data)),
        _ => None,
    }
}

struct BodyFieldKind {
    id: String,
    name: String,
    is_file: bool,
}

fn body_field_kinds(api_body: Option<&Value>) -> Vec<BodyFieldKind> {
    api_body
        .and_then(|body| body.get("parameters"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|parameter| BodyFieldKind {
            id: text(parameter.get("id")),
            name: text(parameter.get("name")),
            is_file: text(parameter.get("type")) == "file"
                || parameter
                    .get("schema")
                    .and_then(|schema| schema.get("format"))
                    .and_then(Value::as_str)
                    == Some("binary"),
        })
        .collect()
}

fn case_form_fields(
    parameters: Option<&Value>,
    api_body: Option<&Value>,
    allow_files: bool,
) -> Vec<FormField> {
    let kinds = body_field_kinds(api_body);
    parameters
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|parameter| {
            let key = parameter_key(parameter);
            if key.is_empty() {
                return None;
            }
            let related_id = text(parameter.get("relatedId"));
            let related_name = text(parameter.get("relatedName"));
            let kind = kinds.iter().find(|kind| {
                (!related_id.is_empty() && kind.id == related_id)
                    || (!related_name.is_empty() && kind.name == related_name)
                    || kind.name == key
            });
            let is_file = allow_files && kind.map(|kind| kind.is_file).unwrap_or(false);
            let (value, file_path, file_name) = if is_file {
                let source = parameter_value(parameter).unwrap_or_default();
                let source = source
                    .strip_prefix("file://")
                    .unwrap_or(&source)
                    .to_string();
                let name = source.rsplit('/').next().map(str::to_string);
                (String::new(), Some(source), name)
            } else {
                (parameter_value(parameter).unwrap_or_default(), None, None)
            };
            Some(FormField {
                key,
                value,
                enabled: parameter
                    .get("enable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                field_type: if is_file { "file" } else { "text" }.into(),
                file_path,
                file_name,
            })
        })
        .collect()
}

fn key_values(list: Option<&Value>, skip_disabled: bool) -> Vec<KeyValue> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let key = parameter_key(item);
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

fn parameter_key(item: &Value) -> String {
    let name = text(item.get("name"));
    if name.is_empty() {
        text(item.get("relatedName"))
    } else {
        name
    }
}

fn parameter_value(item: &Value) -> Option<String> {
    for key in ["value", "example", "defaultValue"] {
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
            let explicit: Vec<(String, String)> = environment
                .get("variables")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|variable| {
                    (
                        text(variable.get("name")),
                        text(variable.get("value")),
                    )
                })
                .filter(|(key, _)| !key.is_empty())
                .collect();
            let mut variables: Vec<(String, String)> = Vec::new();
            if !explicit.iter().any(|(key, _)| key == "baseUrl") {
                variables.push(("baseUrl".into(), text(environment.get("baseUrl"))));
            }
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
            for (key, value) in explicit {
                if variables.iter().any(|(existing, _)| existing == &key) {
                    continue;
                }
                variables.push((key, value));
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