//! OpenAPI 3.x and Swagger 2.0 documents (JSON or YAML).

use super::{
    description, form_body, kv, plain_body, pretty, resolve_ref, schema_sample, text,
    ImportedEnvironment, ImportedNode, ImportedProject, ImportedRequest,
};
use crate::models::{AuthConfig, FormField, KeyValue, RequestBody};
use serde_json::Value;

const METHODS: [&str; 8] = [
    "get", "post", "put", "patch", "delete", "head", "options", "trace",
];

pub fn convert(document: &Value) -> Result<ImportedProject, String> {
    let swagger = document.get("swagger").and_then(Value::as_str) == Some("2.0");
    let name = non_empty(
        &text(
            document
                .get("info")
                .and_then(|info| info.get("title")),
        ),
        "OpenAPI import",
    );
    let environments = environments(document, swagger, &name);
    let security = auth_for(document, None);

    let mut direct = Vec::new();
    let mut groups: Vec<(String, Vec<ImportedNode>)> = Vec::new();
    let paths = document
        .get("paths")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (path, path_item) in paths {
        let path_item = resolve(&path_item, document);
        let shared_parameters = path_item.get("parameters").and_then(Value::as_array);
        for method in METHODS {
            let Some(operation) = path_item.get(method) else {
                continue;
            };
            let request = convert_request(
                &path,
                method,
                operation,
                shared_parameters,
                document,
                swagger,
                security.as_ref(),
            );
            let tag = operation
                .get("tags")
                .and_then(Value::as_array)
                .and_then(|tags| tags.first())
                .map(|tag| text(Some(tag)))
                .unwrap_or_default();
            if tag.is_empty() {
                direct.push(ImportedNode::Request(request));
            } else {
                push_group(&mut groups, tag, ImportedNode::Request(request));
            }
        }
    }

    let mut children = direct;
    children.extend(groups.into_iter().map(|(name, children)| ImportedNode::Container {
        name,
        children,
    }));

    Ok(ImportedProject {
        format: if swagger { "Swagger" } else { "OpenAPI" }.into(),
        name,
        children,
        environments,
    })
}

fn push_group(groups: &mut Vec<(String, Vec<ImportedNode>)>, name: String, node: ImportedNode) {
    if let Some((_, children)) = groups.iter_mut().find(|(tag, _)| tag == &name) {
        children.push(node);
    } else {
        groups.push((name, vec![node]));
    }
}

fn convert_request(
    path: &str,
    method: &str,
    operation: &Value,
    shared_parameters: Option<&Vec<Value>>,
    document: &Value,
    swagger: bool,
    security: Option<&AuthConfig>,
) -> ImportedRequest {
    let mut parameters: Vec<Value> = shared_parameters
        .into_iter()
        .flatten()
        .map(|parameter| resolve(parameter, document).clone())
        .collect();
    for parameter in operation
        .get("parameters")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let parameter = resolve(parameter, document).clone();
        let name = text(parameter.get("name"));
        let location = text(parameter.get("in"));
        if let Some(existing) = parameters
            .iter_mut()
            .find(|existing| {
                text(existing.get("name")) == name && text(existing.get("in")) == location
            })
        {
            *existing = parameter;
        } else {
            parameters.push(parameter);
        }
    }

    let mut url = format!("{{{{baseUrl}}}}{}", path);
    for parameter in &parameters {
        if param_in(parameter) != Some("path") {
            continue;
        }
        let name = text(parameter.get("name"));
        if name.is_empty() {
            continue;
        }
        if let Some(value) = parameter_value(parameter) {
            url = url.replace(&format!("{{{name}}}"), &value);
        }
    }

    let params: Vec<KeyValue> = parameters
        .iter()
        .filter(|parameter| param_in(parameter) == Some("query"))
        .filter_map(|parameter| {
            let key = text(parameter.get("name"));
            if key.is_empty() {
                return None;
            }
            Some(kv(
                key,
                parameter_value(parameter).unwrap_or_default(),
                true,
                description(parameter.get("description")),
            ))
        })
        .collect();
    let headers: Vec<KeyValue> = parameters
        .iter()
        .filter(|parameter| param_in(parameter) == Some("header"))
        .filter_map(|parameter| {
            let key = text(parameter.get("name"));
            if key.is_empty() {
                return None;
            }
            Some(kv(
                key,
                parameter_value(parameter).unwrap_or_default(),
                true,
                description(parameter.get("description")),
            ))
        })
        .collect();

    let body = request_body(operation, &parameters, document, swagger);
    let mut docs = Vec::new();
    for key in ["summary", "description"] {
        let value = text(operation.get(key));
        if !value.trim().is_empty() && !docs.contains(&value) {
            docs.push(value);
        }
    }

    ImportedRequest {
        name: request_name(path, method, operation),
        method: method.to_uppercase(),
        url,
        params,
        headers,
        body,
        auth: if operation.get("security").is_some() {
            auth_for(document, Some(operation)).unwrap_or_default()
        } else {
            security.cloned().unwrap_or_default()
        },
        docs: docs.join("\n\n"),
    }
}

fn request_name(path: &str, method: &str, operation: &Value) -> String {
    for key in ["summary", "operationId"] {
        let value = text(operation.get(key));
        if !value.trim().is_empty() {
            return value;
        }
    }
    format!("{} {path}", method.to_uppercase())
}

fn param_in(parameter: &Value) -> Option<&str> {
    parameter.get("in").and_then(Value::as_str)
}

fn parameter_value(parameter: &Value) -> Option<String> {
    for key in ["example", "x-example"] {
        if let Some(value) = parameter.get(key) {
            if !value.is_null() {
                return Some(text(Some(value)));
            }
        }
    }
    if let Some(value) = parameter
        .get("examples")
        .and_then(|examples| examples.as_object())
        .and_then(|examples| examples.values().next())
    {
        if let Some(value) = value.get("value") {
            return Some(text(Some(value)));
        }
    }
    let schema = parameter.get("schema").unwrap_or(parameter);
    for key in ["example", "default"] {
        if let Some(value) = schema.get(key) {
            if !value.is_null() {
                return Some(text(Some(value)));
            }
        }
    }
    schema
        .get("enum")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .map(|value| text(Some(value)))
}

fn request_body(
    operation: &Value,
    parameters: &[Value],
    document: &Value,
    swagger: bool,
) -> RequestBody {
    if swagger {
        return swagger_body(operation, parameters, document);
    }
    let Some(request_body) = operation.get("requestBody") else {
        return RequestBody::default();
    };
    let request_body = resolve(request_body, document);
    let Some(content) = request_body.get("content").and_then(Value::as_object) else {
        return RequestBody::default();
    };
    let Some((content_type, media)) = preferred_media(content) else {
        return RequestBody::default();
    };
    let sample = media
        .get("example")
        .cloned()
        .or_else(|| {
            media
                .get("examples")
                .and_then(|examples| examples.as_object())
                .and_then(|examples| examples.values().next())
                .and_then(|example| example.get("value"))
                .cloned()
        })
        .or_else(|| {
            media
                .get("schema")
                .map(|schema| schema_sample(schema, document, 0))
        })
        .unwrap_or(Value::Null);
    media_body(content_type, media.get("schema"), &sample, document)
}

fn preferred_media(content: &serde_json::Map<String, Value>) -> Option<(&String, &Value)> {
    let order = [
        "application/json",
        "application/x-www-form-urlencoded",
        "multipart/form-data",
        "application/xml",
        "text/xml",
        "text/plain",
    ];
    for wanted in order {
        if let Some((content_type, media)) = content
            .iter()
            .find(|(content_type, _)| content_type.eq_ignore_ascii_case(wanted))
        {
            return Some((content_type, media));
        }
    }
    content.iter().next()
}

fn media_body(
    content_type: &str,
    schema: Option<&Value>,
    sample: &Value,
    document: &Value,
) -> RequestBody {
    let content_type = content_type.to_lowercase();
    if content_type.contains("json") {
        return plain_body("json", pretty(sample));
    }
    if content_type.contains("x-www-form-urlencoded") {
        return form_body(
            "x-www-form-urlencoded",
            schema_form_fields(schema, document, false),
        );
    }
    if content_type.contains("multipart/form-data") {
        return form_body("form-data", schema_form_fields(schema, document, true));
    }
    if content_type.contains("xml") {
        return plain_body("xml", text(Some(sample)));
    }
    if content_type.starts_with("text/") {
        return plain_body("text", text(Some(sample)));
    }
    RequestBody {
        body_type: "binary".into(),
        ..Default::default()
    }
}

fn schema_form_fields(schema: Option<&Value>, document: &Value, allow_files: bool) -> Vec<FormField> {
    let Some(schema) = schema.map(|schema| resolve(schema, document)) else {
        return Vec::new();
    };
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return Vec::new();
    };
    properties
        .iter()
        .map(|(key, property)| {
            let is_file = allow_files
                && matches!(
                    property.get("format").and_then(Value::as_str),
                    Some("binary") | Some("byte")
                );
            FormField {
                key: key.clone(),
                value: if is_file {
                    String::new()
                } else {
                    text(Some(&schema_sample(property, document, 0)))
                },
                enabled: true,
                field_type: if is_file { "file" } else { "text" }.into(),
                file_path: None,
                file_name: None,
            }
        })
        .collect()
}

fn swagger_body(operation: &Value, parameters: &[Value], document: &Value) -> RequestBody {
    let consumes: Vec<String> = operation
        .get("consumes")
        .or_else(|| document.get("consumes"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|value| text(Some(value)))
        .collect();
    let content_type = consumes.first().cloned().unwrap_or_default();

    if let Some(parameter) = parameters
        .iter()
        .find(|parameter| param_in(parameter) == Some("body"))
    {
        let schema = parameter.get("schema");
        let sample = schema
            .map(|schema| schema_sample(schema, document, 0))
            .unwrap_or(Value::Null);
        return media_body(
            if content_type.is_empty() {
                "application/json"
            } else {
                &content_type
            },
            schema,
            &sample,
            document,
        );
    }

    let form: Vec<FormField> = parameters
        .iter()
        .filter(|parameter| param_in(parameter) == Some("formData"))
        .filter_map(|parameter| {
            let key = text(parameter.get("name"));
            if key.is_empty() {
                return None;
            }
            let is_file = text(parameter.get("type")) == "file";
            Some(FormField {
                key,
                value: if is_file {
                    String::new()
                } else {
                    parameter_value(parameter).unwrap_or_default()
                },
                enabled: true,
                field_type: if is_file { "file" } else { "text" }.into(),
                file_path: None,
                file_name: None,
            })
        })
        .collect();
    if form.is_empty() {
        RequestBody::default()
    } else if content_type.contains("multipart/form-data") {
        form_body("form-data", form)
    } else {
        form_body("x-www-form-urlencoded", form)
    }
}

fn auth_for(document: &Value, operation: Option<&Value>) -> Option<AuthConfig> {
    let security = operation
        .and_then(|operation| operation.get("security"))
        .or_else(|| document.get("security"))
        .and_then(Value::as_array)?;
    if security.is_empty() {
        return Some(AuthConfig::default());
    }
    let requirement = security.first()?.as_object()?;
    let scheme_name = requirement.keys().next()?;
    let schemes = document
        .get("components")
        .and_then(|components| components.get("securitySchemes"))
        .or_else(|| document.get("securityDefinitions"))?;
    let scheme = resolve(schemes.get(scheme_name)?, document);
    let scheme_type = text(scheme.get("type"));
    let mut config = AuthConfig::default();
    match scheme_type.as_str() {
        "http" | "basic" => {
            let http_scheme = text(scheme.get("scheme")).to_lowercase();
            if http_scheme == "bearer" || scheme_type == "http" && http_scheme.is_empty() {
                config.auth_type = "bearer".into();
            } else if http_scheme == "basic" || scheme_type == "basic" {
                config.auth_type = "basic".into();
            } else {
                return None;
            }
        }
        "apiKey" => {
            config.auth_type = "apiKey".into();
            config.key = text(scheme.get("name"));
            if text(scheme.get("in")) == "query" {
                config.add_to = "query".into();
            }
        }
        _ => return None,
    }
    Some(config)
}

fn environments(document: &Value, swagger: bool, name: &str) -> Vec<ImportedEnvironment> {
    if swagger {
        return vec![ImportedEnvironment {
            name: format!("{name} environment"),
            variables: vec![("baseUrl".into(), swagger_base_url(document))],
        }];
    }
    let servers = document
        .get("servers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if servers.is_empty() {
        return vec![ImportedEnvironment {
            name: format!("{name} environment"),
            variables: vec![("baseUrl".into(), String::new())],
        }];
    }
    servers
        .iter()
        .enumerate()
        .map(|(index, server)| {
            let label = {
                let description = text(server.get("description"));
                if !description.trim().is_empty() {
                    description
                } else if servers.len() == 1 {
                    format!("{name} environment")
                } else {
                    format!("{name} server {}", index + 1)
                }
            };
            ImportedEnvironment {
                name: label,
                variables: vec![("baseUrl".into(), server_url(server))],
            }
        })
        .collect()
}

fn swagger_base_url(document: &Value) -> String {
    let host = text(document.get("host"));
    if host.is_empty() {
        return String::new();
    }
    let scheme = document
        .get("schemes")
        .and_then(Value::as_array)
        .and_then(|schemes| schemes.first())
        .map(|scheme| text(Some(scheme)))
        .unwrap_or_else(|| "https".into());
    let base_path = text(document.get("basePath"));
    format!(
        "{scheme}://{}{}",
        host,
        if base_path == "/" { "" } else { &base_path }
    )
}

fn server_url(server: &Value) -> String {
    let mut url = text(server.get("url"));
    if let Some(variables) = server.get("variables").and_then(Value::as_object) {
        for (key, variable) in variables {
            let value = text(variable.get("default"));
            if !value.is_empty() {
                url = url.replace(&format!("{{{key}}}"), &value);
            }
        }
    }
    url
}

fn resolve<'a>(value: &'a Value, document: &'a Value) -> &'a Value {
    let mut current = value;
    for _ in 0..8 {
        let Some(reference) = current.get("$ref").and_then(Value::as_str) else {
            break;
        };
        match resolve_ref(document, reference) {
            Some(next) => current = next,
            None => break,
        }
    }
    current
}

fn non_empty(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}