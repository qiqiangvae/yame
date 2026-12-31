//! The `script` hook sandbox, shared by the app (`run_script_hook` Tauri
//! command) and the CLI (`flow run`).
//!
//! One embedded QuickJS runtime per execution: no timers, no filesystem, no
//! DOM and no network are reachable from a script (QuickJS provides none of
//! them and we add none), so the `ym` object built by
//! `script_hook_runtime.js` is the whole interface. The runtime is thrown away
//! after the run, so two hooks never share globals.
//!
//! The JSON shapes are `src/lib/hookProtocol.ts`; the `ym` semantics are the
//! ones the browser Worker used to implement, ported line by line.

use rquickjs::{Context, Function, Runtime, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Script time limit. Matches the app's `SCRIPT_TIMEOUT_MS`.
pub const SCRIPT_TIMEOUT: Duration = Duration::from_secs(5);

/// Heap ceiling for one script runtime.
pub const SCRIPT_MEMORY_LIMIT: usize = 64 * 1024 * 1024;

const RUNTIME_JS: &str = include_str!("script_hook_runtime.js");

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptHeader {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptRequest {
    pub method: String,
    pub url: String,
    pub body: String,
    pub headers: Vec<ScriptHeader>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body_text: String,
    pub time_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptEnvWrite {
    pub key: String,
    pub value: String,
    pub secret: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptInput {
    pub code: String,
    pub variables: HashMap<String, String>,
    /// Keys whose values live in `.secrets.yaml`.
    pub secret_keys: Vec<String>,
    pub request: Option<ScriptRequest>,
    pub response: Option<ScriptResponse>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptOutput {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub logs: Vec<String>,
    pub env_sets: Vec<ScriptEnvWrite>,
    pub env_unsets: Vec<String>,
    /// Absent when the script ran without a request to mutate.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<ScriptRequest>,
}

/// Runs `input.code` in the sandbox with the production 5s limit.
pub fn run_script(input: &ScriptInput) -> ScriptOutput {
    run_script_with_timeout(input, SCRIPT_TIMEOUT)
}

/// Same, with an explicit time limit — unit tests use a short one to exercise
/// the interrupt handler without waiting five seconds.
pub fn run_script_with_timeout(input: &ScriptInput, timeout: Duration) -> ScriptOutput {
    let input_json = match serde_json::to_string(input) {
        Ok(json) => json,
        Err(error) => return failure(format!("Could not encode the script input: {error}")),
    };
    let runtime = match Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => return failure(format!("Could not start the script sandbox: {error}")),
    };
    runtime.set_memory_limit(SCRIPT_MEMORY_LIMIT);

    let deadline = Instant::now() + timeout;
    let timed_out = Arc::new(AtomicBool::new(false));
    let flag = timed_out.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || {
        if Instant::now() >= deadline {
            flag.store(true, Ordering::Relaxed);
            true
        } else {
            false
        }
    })));

    let context = match Context::full(&runtime) {
        Ok(context) => context,
        Err(error) => return failure(format!("Could not start the script sandbox: {error}")),
    };

    let outcome = context.with(|ctx| {
        ctx.eval::<Value, _>(RUNTIME_JS)
            .map_err(|error| describe(&ctx, error))?;
        let start: Function = ctx
            .globals()
            .get("__yameStart")
            .map_err(|error| describe(&ctx, error))?;
        let started = start
            .call::<_, ()>((input_json,))
            .map_err(|error| describe(&ctx, error));
        // An interrupt (timeout) or an out-of-memory throw surfaces either from
        // the call above or from one of the queued promise jobs.
        let drained = ctx.drain_jobs();
        started?;
        if let Err(error) = drained {
            let message = match error.into_value(&ctx) {
                Ok(value) => value
                    .as_exception()
                    .and_then(|exception| exception.message()),
                Err(error) => Some(error.to_string()),
            };
            return Err(message.unwrap_or_else(|| "Script failed".into()));
        }
        let globals = ctx.globals();
        let result: Option<String> = globals.get("__yameResult").ok().flatten();
        let error: Option<String> = globals.get("__yameError").ok().flatten();
        match (result, error) {
            (Some(result), _) => Ok(result),
            (None, Some(error)) => Err(error),
            (None, None) => Err("Script did not finish".into()),
        }
    });

    if timed_out.load(Ordering::Relaxed) {
        return failure(format!(
            "Script timed out after {}",
            format_secs(timeout)
        ));
    }

    let result = match outcome {
        Ok(result) => result,
        Err(error) => return failure(error),
    };
    match serde_json::from_str::<ScriptOutput>(&result) {
        Ok(output) => output,
        Err(error) => failure(format!("Script returned an unreadable result: {error}")),
    }
}

/// `5s`, `0.2s` — the timeout as it appears in the error message.
fn format_secs(timeout: Duration) -> String {
    let millis = timeout.as_millis();
    if millis % 1000 == 0 {
        format!("{}s", millis / 1000)
    } else {
        let text = format!("{:.3}", timeout.as_secs_f64());
        format!("{}s", text.trim_end_matches('0').trim_end_matches('.'))
    }
}

fn failure(message: impl Into<String>) -> ScriptOutput {
    ScriptOutput {
        ok: false,
        error: Some(message.into()),
        ..Default::default()
    }
}

/// Best-effort text for an rquickjs error: the JavaScript exception when that
/// is what happened, the library error otherwise. A QuickJS stack trace does
/// not carry the message, so the message is prepended unless the stack already
/// contains it (in which case this is a V8-shaped stack).
fn describe(ctx: &rquickjs::Ctx<'_>, error: rquickjs::Error) -> String {
    if !error.is_exception() {
        return error.to_string();
    }
    let caught = ctx.catch();
    let Some(exception) = caught.as_exception() else {
        return "Script failed".into();
    };
    let message = exception.message().unwrap_or_default();
    match exception.stack() {
        Some(stack) if !stack.is_empty() => {
            if message.is_empty() || stack.contains(&message) {
                stack
            } else {
                format!("{message}\n{stack}")
            }
        }
        _ if !message.is_empty() => message,
        _ => "Script failed".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(code: &str) -> ScriptInput {
        ScriptInput {
            code: code.into(),
            ..Default::default()
        }
    }

    fn run(code: &str) -> ScriptOutput {
        run_script(&input(code))
    }

    fn request() -> ScriptRequest {
        ScriptRequest {
            method: "POST".into(),
            url: "https://api.example.com/orders".into(),
            body: "{\"a\":1}".into(),
            headers: vec![
                ScriptHeader {
                    key: "Accept".into(),
                    value: "application/json".into(),
                    enabled: true,
                    description: Some("what we accept".into()),
                },
                ScriptHeader {
                    key: "X-Off".into(),
                    value: "kept".into(),
                    enabled: false,
                    description: None,
                },
            ],
        }
    }

    #[test]
    fn logs_env_writes_and_request_mutation() {
        let mut source = input(
            r#"
            ym.env.set('traceId', 'trace-abc');
            ym.request.headers.set('X-Trace', ym.env.get('traceId'));
            ym.request.url = ym.request.url + '?from=hook';
            ym.request.body = JSON.stringify({ ok: true });
            ym.request.method = 'patch';
            ym.console.log('prepared', { ok: true });
            ym.console.warn('careful');
            ym.console.error('bad');
            "#,
        );
        source.request = Some(request());

        let output = run_script(&source);

        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(
            output.logs,
            vec!["prepared {\"ok\":true}", "[warn] careful", "[error] bad"]
        );
        assert_eq!(output.env_sets.len(), 1);
        assert_eq!(output.env_sets[0].key, "traceId");
        assert_eq!(output.env_sets[0].value, "trace-abc");
        assert!(!output.env_sets[0].secret);

        let mutated = output.request.expect("request echoed back");
        assert_eq!(mutated.method, "PATCH");
        assert_eq!(mutated.url, "https://api.example.com/orders?from=hook");
        assert_eq!(mutated.body, "{\"ok\":true}");
        assert_eq!(
            mutated
                .headers
                .iter()
                .map(|header| (header.key.as_str(), header.value.as_str(), header.enabled))
                .collect::<Vec<_>>(),
            vec![
                ("Accept", "application/json", true),
                ("X-Off", "kept", false),
                ("X-Trace", "trace-abc", true),
            ]
        );
        // The original description survives the merge.
        assert_eq!(
            mutated.headers[0].description.as_deref(),
            Some("what we accept")
        );
    }

    #[test]
    fn secret_writes_follow_the_secret_keys_set() {
        let mut source = input(
            r#"
            ym.env.set('token', 'rotated');
            ym.env.set('plain', 'x', { secret: true });
            ym.env.get('missing');
            "#,
        );
        source.variables = HashMap::from([("token".to_string(), "old".to_string())]);
        source.secret_keys = vec!["token".into()];

        let output = run_script(&source);

        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(
            output
                .env_sets
                .iter()
                .map(|write| (write.key.as_str(), write.value.as_str(), write.secret))
                .collect::<Vec<_>>(),
            vec![("token", "rotated", true), ("plain", "x", true)]
        );
    }

    #[test]
    fn env_unset_drops_the_variable_and_its_secret_flag() {
        let mut source = input(
            r#"
            ym.env.unset('token');
            if (ym.env.get('token') !== undefined) throw new Error('still there');
            "#,
        );
        source.variables = HashMap::from([("token".to_string(), "old".to_string())]);
        source.secret_keys = vec!["token".into()];

        let output = run_script(&source);

        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.env_unsets, vec!["token".to_string()]);
        assert!(output.env_sets.is_empty());
    }

    #[test]
    fn a_set_after_an_unset_wins() {
        let output = run(
            r#"
            ym.env.set('a', '1');
            ym.env.unset('a');
            "#,
        );
        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.env_unsets, vec!["a".to_string()]);
        assert!(output.env_sets.is_empty());
    }

    #[test]
    fn variables_is_a_snapshot_the_script_cannot_write_through() {
        let mut source = input(
            r#"
            ym.variables.name = 'changed';
            ym.env.set('name', 'real');
            "#,
        );
        source.variables = HashMap::from([("name".to_string(), "original".to_string())]);

        let output = run_script(&source);

        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.env_sets.len(), 1);
        assert_eq!(output.env_sets[0].value, "real");
    }

    #[test]
    fn a_thrown_error_fails_the_script_with_its_message() {
        let output = run("throw new Error('boom');");
        assert!(!output.ok);
        let error = output.error.expect("error text");
        assert!(error.contains("boom"), "{error}");
    }

    #[test]
    fn a_failure_names_the_variables_the_script_read_while_unset() {
        let output = run(
            r#"
            ym.env.set('present', '1');
            ym.env.get('present');
            ym.env.get('signature');
            throw new Error('sign is wrong');
            "#,
        );
        let error = output.error.expect("error text");
        assert!(error.contains("sign is wrong"), "{error}");
        assert!(error.contains("Missing variables: signature"), "{error}");
        assert!(!error.contains("present"), "{error}");
    }

    #[test]
    fn a_syntax_error_fails_the_script() {
        let output = run("this is not javascript(((");
        assert!(!output.ok);
        assert!(output.error.is_some());
    }

    #[test]
    fn an_error_after_a_write_reports_the_logs_but_no_writes() {
        let output = run(
            r#"
            ym.console.log('before');
            ym.env.set('a', '1');
            throw new Error('boom');
            "#,
        );
        assert!(!output.ok);
        assert_eq!(output.logs, vec!["before".to_string()]);
        assert!(output.env_sets.is_empty());
    }

    #[test]
    fn an_infinite_loop_is_interrupted() {
        let started = Instant::now();
        let output = run_script_with_timeout(&input("while (true) {}"), Duration::from_millis(150));
        assert!(!output.ok);
        assert!(
            output.error.as_deref().unwrap_or_default().contains("timed out"),
            "{:?}",
            output.error
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "the interrupt handler did not stop the script"
        );
    }

    #[test]
    fn an_infinite_loop_after_an_await_is_interrupted() {
        let started = Instant::now();
        let output = run_script_with_timeout(
            &input("await null; while (true) {}"),
            Duration::from_millis(150),
        );
        assert!(!output.ok);
        assert!(
            output.error.as_deref().unwrap_or_default().contains("timed out"),
            "{:?}",
            output.error
        );
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn the_timeout_message_names_the_limit() {
        assert_eq!(format_secs(Duration::from_secs(5)), "5s");
        assert_eq!(format_secs(Duration::from_millis(150)), "0.15s");
        let output = run_script_with_timeout(&input("while (true) {}"), Duration::from_millis(100));
        assert_eq!(
            output.error.as_deref(),
            Some("Script timed out after 0.1s")
        );
    }

    #[test]
    fn an_allocation_bomb_is_stopped_by_the_memory_limit() {
        let started = Instant::now();
        let output = run("const a = []; for (;;) a.push(new ArrayBuffer(1024 * 1024));");
        assert!(!output.ok);
        let error = output.error.unwrap_or_default().to_lowercase();
        assert!(error.contains("memory"), "{error}");
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "the memory limit did not stop the script"
        );
    }

    #[test]
    fn await_and_promises_work() {
        let output = run(
            r#"
            const value = await Promise.resolve(41);
            await null;
            ym.env.set('answer', String(value + 1));
            "#,
        );
        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.env_sets[0].value, "42");
    }

    #[test]
    fn two_executions_do_not_share_globals() {
        let first = run("globalThis.leaked = 'yes'; ym.env.set('a', '1');");
        assert!(first.ok, "script failed: {:?}", first.error);

        let second = run(
            r#"
            if (typeof leaked !== 'undefined') throw new Error('leaked ' + leaked);
            "#,
        );
        assert!(second.ok, "globals leaked between scripts: {:?}", second.error);
    }

    #[test]
    fn there_is_no_timer_network_or_dom() {
        let output = run(
            r#"
            const names = ['fetch', 'WebSocket', 'XMLHttpRequest', 'importScripts',
              'setTimeout', 'setInterval', 'document', 'window', 'require', 'process'];
            ym.console.log(names.map((name) => typeof globalThis[name]).join(','));
            "#,
        );
        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(
            output.logs,
            vec!["undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined"]
        );
    }

    #[test]
    fn the_post_hook_reads_the_response() {
        let mut source = input(
            r#"
            ym.console.log(ym.response.status, ym.response.statusText);
            ym.console.log(ym.response.headers['content-type']);
            ym.console.log(ym.response.json().id, ym.response.timeMs);
            ym.env.set('etag', ym.response.headers.etag);
            "#,
        );
        source.response = Some(ScriptResponse {
            status: 201,
            status_text: "Created".into(),
            headers: vec![
                ("content-type".into(), "application/json".into()),
                ("etag".into(), "\"etag_1\"".into()),
            ],
            body_text: "{\"id\":42}".into(),
            time_ms: 37,
        });

        let output = run_script(&source);

        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.logs, vec!["201 Created", "application/json", "42 37"]);
        assert_eq!(output.env_sets[0].key, "etag");
        assert_eq!(output.env_sets[0].value, "\"etag_1\"");
    }

    #[test]
    fn json_parses_the_body_and_throws_like_json_parse() {
        let mut source = input("ym.console.log(JSON.stringify(ym.response.json()));");
        source.response = Some(ScriptResponse {
            body_text: "{\"id\":42}".into(),
            ..Default::default()
        });
        let output = run_script(&source);
        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.logs, vec!["{\"id\":42}"]);

        // An empty body is not JSON: `json()` throws rather than guessing.
        let mut empty = input(
            r#"
            try { ym.response.json(); } catch (error) { ym.console.log('threw'); }
            "#,
        );
        empty.response = Some(ScriptResponse::default());
        let output = run_script(&empty);
        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.logs, vec!["threw"]);
    }

    #[test]
    fn a_script_without_a_request_sees_no_request_object() {
        let output = run("ym.console.log(String(ym.request === undefined));");
        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(output.logs, vec!["true"]);
        assert!(output.request.is_none());
    }

    #[test]
    fn header_bag_is_case_insensitive_and_skips_disabled_headers() {
        let mut source = input(
            r#"
            ym.console.log(String(ym.request.headers.get('accept')));
            ym.console.log(String(ym.request.headers.has('x-off')));
            ym.request.headers.set('accept', 'text/plain');
            ym.request.headers.delete('x-gone');
            ym.console.log(JSON.stringify(ym.request.headers.toJSON()));
            "#,
        );
        source.request = Some(request());

        let output = run_script(&source);

        assert!(output.ok, "script failed: {:?}", output.error);
        assert_eq!(
            output.logs,
            vec![
                "application/json",
                "false",
                "{\"Accept\":\"text/plain\"}",
            ]
        );
        let headers = output.request.expect("request").headers;
        assert_eq!(headers[0].value, "text/plain");
    }
}
