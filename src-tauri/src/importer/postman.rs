//! Postman Collection v2.1 export.

use super::{
    description, form_body, kv, plain_body, text, ImportedEnvironment, ImportedNode,
    ImportedProject, ImportedRequest,
};
use crate::models::{AuthConfig, FormField, KeyValue, RequestBody};
use serde_json::Value;

pub fn convert(document: &Value) -> Result<ImportedProject, String> {
    let name = non_empty(
        &text(
            document
                .get("info")
                .and_then(|info| info.get("name")),
        ),
        "Postman import",
    );
    let collection_auth = auth_from(document.get("auth"));
    let mut children = Vec::new();
    walk_items(
        document.get("item").and_then(Value::as_array),
        collection_auth.as_ref(),
        &mut children,
    );

    let mut environments = Vec::new();
    let variables: Vec<(String, String)> = document
        .get("variable")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|variable| {
            let key = text(variable.get("key"));
            if key.is_empty() {
                return None;
            }
            Some((key, text(variable.get("value"))))
        })
        .collect();
    if !variables.is_empty() {
        environments.push(ImportedEnvironment {
            name: format!("{name} variables"),
            variables,
        });
    }

    Ok(ImportedProject {
        format: "Postman".into(),
        name,
        children,
        environments,
    })
}

fn walk_items(
    items: Option<&Vec<Value>>,
    inherited_auth: Option<&AuthConfig>,
    out: &mut Vec<ImportedNode>,
) {
    for item in items.into_iter().flatten() {
        if let Some(request) = item.get("request") {
            out.push(ImportedNode::Request(convert_request(
                item,
                request,
                inherited_auth,
            )));
            continue;
        }
        let folder_auth = auth_from(item.get("auth")).or_else(|| inherited_auth.cloned());
        let mut children = Vec::new();
        walk_items(
            item.get("item").and_then(Value::as_array),
            folder_auth.as_ref(),
            &mut children,
        );
        out.push(ImportedNode::Container {
            name: non_empty(&text(item.get("name")), "Folder"),
            children,
        });
    }
}

fn convert_request(item: &Value, request: &Value, inherited_auth: Option<&AuthConfig>) -> ImportedRequest {
    let mut url = build_url(request.get("url"));
    let params = query_params(request.get("url"));
    let headers = header_list(request.get("header"));
    ImportedRequest {
        name: non_empty(&text(item.get("name")), "Request"),
        method: {
            let method = text(request.get("method")).to_uppercase();
            if method.is_empty() {
                "GET".into()
            } else {
                method
            }
        },
        url: {
            // Path variables are kept in the URL when Postman provides no value.
            if let Some(variables) = request
                .get("url")
                .and_then(|url| url.get("variable"))
                .and_then(Value::as_array)
            {
                for variable in variables {
                    let key = text(variable.get("key"));
                    if key.is_empty() {
                        continue;
                    }
                    let value = text(variable.get("value"));
                    if !value.is_empty() {
                        url = url.replace(&format!(":{key}"), &value);
                    }
                }
            }
            url
        },
        params,
        headers,
        body: request_body(request.get("body"), request.get("header")),
        auth: auth_from(request.get("auth"))
            .or_else(|| inherited_auth.cloned())
            .unwrap_or_default(),
        docs: request
            .get("description")
            .and_then(|value| description(Some(value)))
            .unwrap_or_default(),
    }
}

fn build_url(url: Option<&Value>) -> String {
    let Some(url) = url else {
        return String::new();
    };
    if let Some(raw) = url.as_str() {
        return raw.to_string();
    }
    let has_params = url
        .get("query")
        .and_then(Value::as_array)
        .map(|items| !items.is_empty())
        .unwrap_or(false);
    let mut raw = text(url.get("raw"));
    if raw.is_empty() {
        let protocol = text(url.get("protocol"));
        let host = match url.get("host") {
            Some(Value::Array(parts)) => parts
                .iter()
                .map(|part| text(Some(part)))
                .collect::<Vec<_>>()
                .join("."),
            Some(Value::String(host)) => host.clone(),
            _ => String::new(),
        };
        let port = text(url.get("port"));
        let path = match url.get("path") {
            Some(Value::Array(parts)) => parts
                .iter()
                .map(|part| text(Some(part)))
                .collect::<Vec<_>>()
                .join("/"),
            Some(Value::String(path)) => path.clone(),
            _ => String::new(),
        };
        let mut base = if protocol.is_empty() {
            host
        } else {
            format!("{protocol}://{host}")
        };
        if !port.is_empty() {
            base.push(':');
            base.push_str(&port);
        }
        if !path.is_empty() {
            base = format!("{}/{}", base.trim_end_matches('/'), path.trim_start_matches('/'));
        }
        raw = base;
    }
    if has_params {
        strip_query(&raw)
    } else {
        raw
    }
}

fn strip_query(raw: &str) -> String {
    let cut = raw
        .char_indices()
        .find(|(_, character)| *character == '?' || *character == '#')
        .map(|(index, _)| index);
    match cut {
        Some(index) => raw[..index].to_string(),
        None => raw.to_string(),
    }
}

fn query_params(url: Option<&Value>) -> Vec<KeyValue> {
    url.and_then(|url| url.get("query"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|param| {
            let key = text(param.get("key"));
            if key.is_empty() {
                return None;
            }
            Some(kv(
                key,
                text(param.get("value")),
                !param
                    .get("disabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                description(param.get("description")),
            ))
        })
        .collect()
}

fn header_list(headers: Option<&Value>) -> Vec<KeyValue> {
    headers
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|header| {
            let key = text(header.get("key"));
            if key.is_empty() {
                return None;
            }
            Some(kv(
                key,
                text(header.get("value")),
                !header
                    .get("disabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                description(header.get("description")),
            ))
        })
        .collect()
}

fn request_body(body: Option<&Value>, headers: Option<&Value>) -> RequestBody {
    let Some(body) = body else {
        return RequestBody::default();
    };
    match text(body.get("mode")).as_str() {
        "raw" => {
            let language = body
                .get("options")
                .and_then(|options| options.get("raw"))
                .and_then(|raw| raw.get("language"))
                .map(|language| text(Some(language)))
                .unwrap_or_default();
            let raw = text(body.get("raw"));
            let body_type = match language.as_str() {
                "json" => "json",
                "xml" => "xml",
                _ => {
                    if header_value(headers, "content-type")
                        .map(|value| value.contains("json"))
                        .unwrap_or(false)
                    {
                        "json"
                    } else {
                        "text"
                    }
                }
            };
            plain_body(body_type, raw)
        }
        "urlencoded" => form_body("x-www-form-urlencoded", form_fields(body.get("urlencoded"), false)),
        "formdata" => form_body("form-data", form_fields(body.get("formdata"), true)),
        "file" => {
            let file = body.get("file").unwrap_or(&Value::Null);
            let source = text(file.get("src"));
            RequestBody {
                body_type: "binary".into(),
                file_path: if source.is_empty() { None } else { Some(source.clone()) },
                file_name: source.rsplit('/').next().map(str::to_string),
                ..Default::default()
            }
        }
        "graphql" => plain_body(
            "text",
            body
                .get("graphql")
                .map(|graphql| text(graphql.get("query")))
                .unwrap_or_default(),
        ),
        _ => RequestBody::default(),
    }
}

fn header_value(headers: Option<&Value>, name: &str) -> Option<String> {
    headers
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|header| text(header.get("key")).eq_ignore_ascii_case(name))
        .map(|header| text(header.get("value")))
}

fn form_fields(list: Option<&Value>, allow_files: bool) -> Vec<FormField> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|field| {
            let key = text(field.get("key"));
            if key.is_empty() {
                return None;
            }
            let is_file = allow_files && text(field.get("type")) == "file";
            let source = text(field.get("src"));
            Some(FormField {
                key,
                value: if is_file {
                    String::new()
                } else {
                    text(field.get("value"))
                },
                enabled: !field
                    .get("disabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                field_type: if is_file { "file" } else { "text" }.into(),
                file_path: if is_file && !source.is_empty() {
                    Some(source.clone())
                } else {
                    None
                },
                file_name: if is_file {
                    source.rsplit('/').next().map(str::to_string)
                } else {
                    None
                },
            })
        })
        .collect()
}

fn auth_from(auth: Option<&Value>) -> Option<AuthConfig> {
    let auth = auth?;
    let auth_type = text(auth.get("type")).to_lowercase();
    if auth_type == "noauth" {
        return Some(AuthConfig::default());
    }
    let mut config = AuthConfig::default();
    match auth_type.as_str() {
        "bearer" => {
            config.auth_type = "bearer".into();
            config.token = auth_value(auth, "bearer", "token");
        }
        "basic" => {
            config.auth_type = "basic".into();
            config.username = auth_value(auth, "basic", "username");
            config.password = auth_value(auth, "basic", "password");
        }
        "apikey" => {
            config.auth_type = "apiKey".into();
            config.key = auth_value(auth, "apikey", "key");
            config.value = auth_value(auth, "apikey", "value");
            if auth_value(auth, "apikey", "in") == "query" {
                config.add_to = "query".into();
            }
        }
        _ => return None,
    }
    Some(config)
}

fn auth_value(auth: &Value, auth_type: &str, key: &str) -> String {
    auth.get(auth_type)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|entry| text(entry.get("key")) == key)
        .map(|entry| text(entry.get("value")))
        .unwrap_or_default()
}

fn non_empty(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}