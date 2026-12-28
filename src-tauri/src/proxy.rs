//! System proxy support for outbound HTTP clients.
//!
//! `reqwest` is built without its `system-proxy` feature: on macOS that
//! matcher reads the proxy host and port but ignores the OS exception list, so
//! localhost and LAN requests would be sent to the proxy as well. This reads
//! the same system settings and hands `reqwest` an explicit [`Proxy`] with the
//! exception list as `no_proxy`. Proxy environment variables still win: when
//! any is set the builder is left untouched and `reqwest` reads them itself.

use reqwest::{ClientBuilder, NoProxy, Proxy};

/// Bypass list always added, whatever the OS says: loopback, private networks
/// and mDNS names must never leave the machine.
const LOCAL_BYPASS: &[&str] = &[
    "localhost",
    "127.0.0.1",
    "::1",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    ".local",
];

/// Adds the OS HTTP proxy (and its bypass list) to `builder` unless proxy
/// environment variables are set.
pub fn configure(builder: ClientBuilder) -> ClientBuilder {
    if env_proxy_set() {
        return builder;
    }
    let Some(system) = system_proxy() else {
        return builder;
    };
    let bypass = system.bypass;
    let mut builder = builder;
    if let Some(url) = system.https {
        if let Ok(proxy) = Proxy::https(&url) {
            builder = builder.proxy(proxy.no_proxy(NoProxy::from_string(&bypass)));
        }
    }
    if let Some(url) = system.http {
        if let Ok(proxy) = Proxy::http(&url) {
            builder = builder.proxy(proxy.no_proxy(NoProxy::from_string(&bypass)));
        }
    }
    builder
}

fn env_proxy_set() -> bool {
    const NAMES: &[&str] = &[
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ];
    NAMES
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
}

struct SystemProxy {
    http: Option<String>,
    https: Option<String>,
    /// Comma-separated `no_proxy` string, local defaults plus OS exceptions.
    bypass: String,
}

/// Merges the OS exception entries and the local defaults into a `no_proxy`
/// string in the syntax `reqwest` understands: IPs, CIDRs, exact domains and
/// suffix entries (leading `.`). Entries with wildcards elsewhere are dropped.
fn bypass_list<'a>(exceptions: impl Iterator<Item = &'a str>) -> String {
    let mut parts: Vec<String> = LOCAL_BYPASS.iter().map(|item| item.to_string()).collect();
    for raw in exceptions {
        if let Some(entry) = normalize_exception(raw.trim()) {
            if !parts.iter().any(|part| part.eq_ignore_ascii_case(&entry)) {
                parts.push(entry);
            }
        }
    }
    parts.join(",")
}

fn normalize_exception(entry: &str) -> Option<String> {
    if entry.is_empty() {
        return None;
    }
    if let Some(prefix) = entry.strip_suffix(".*") {
        let octets: Vec<&str> = prefix.split('.').collect();
        if octets.is_empty() || octets.len() > 4 {
            return None;
        }
        if !octets
            .iter()
            .all(|octet| !octet.is_empty() && octet.chars().all(|c| c.is_ascii_digit()))
        {
            return None;
        }
        let padded = format!("{}.0.0.0", prefix);
        let full: Vec<&str> = padded.split('.').collect();
        let ip = full[..4].join(".");
        let bits = octets.len() * 8;
        return Some(if bits == 32 { ip } else { format!("{ip}/{bits}") });
    }
    if let Some(rest) = entry.strip_prefix('*') {
        if rest.is_empty() {
            return None;
        }
        return Some(if rest.starts_with('.') {
            rest.to_string()
        } else {
            format!(".{rest}")
        });
    }
    if entry.contains('*') {
        return None;
    }
    Some(entry.to_string())
}

#[cfg(target_os = "macos")]
fn system_proxy() -> Option<SystemProxy> {
    use system_configuration::core_foundation::array::CFArray;
    use system_configuration::core_foundation::base::{TCFType, CFType};
    use system_configuration::core_foundation::dictionary::CFDictionary;
    use system_configuration::core_foundation::number::CFNumber;
    use system_configuration::core_foundation::string::{CFString, CFStringRef};
    use system_configuration::dynamic_store::SCDynamicStoreBuilder;
    use system_configuration::sys::schema_definitions::{
        kSCPropNetProxiesExceptionsList, kSCPropNetProxiesHTTPEnable, kSCPropNetProxiesHTTPPort,
        kSCPropNetProxiesHTTPProxy, kSCPropNetProxiesHTTPSEnable, kSCPropNetProxiesHTTPSPort,
        kSCPropNetProxiesHTTPSProxy,
    };

    let store = SCDynamicStoreBuilder::new("yame").build()?;
    let proxies: CFDictionary<CFString, CFType> = store.get_proxies()?;
    let read = |enable: CFStringRef, host: CFStringRef, port: CFStringRef| -> Option<String> {
        let enabled = proxies
            .find(enable)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i32())
            == Some(1);
        if !enabled {
            return None;
        }
        let host = proxies
            .find(host)
            .and_then(|value| value.downcast::<CFString>())?
            .to_string();
        let port = proxies
            .find(port)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i32());
        Some(match port {
            Some(port) => format!("http://{host}:{port}"),
            None => format!("http://{host}"),
        })
    };
    let http = read(
        unsafe { kSCPropNetProxiesHTTPEnable },
        unsafe { kSCPropNetProxiesHTTPProxy },
        unsafe { kSCPropNetProxiesHTTPPort },
    );
    let https = read(
        unsafe { kSCPropNetProxiesHTTPSEnable },
        unsafe { kSCPropNetProxiesHTTPSProxy },
        unsafe { kSCPropNetProxiesHTTPSPort },
    );
    if http.is_none() && https.is_none() {
        return None;
    }
    let exceptions: Vec<String> = proxies
        .find(unsafe { kSCPropNetProxiesExceptionsList })
        .and_then(|value| value.downcast::<CFArray>())
        .map(|array| {
            array
                .get_all_values()
                .into_iter()
                .filter_map(|raw| {
                    let value = unsafe { CFString::wrap_under_get_rule(raw as CFStringRef) };
                    Some(value.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    let bypass = bypass_list(exceptions.iter().map(String::as_str));
    Some(SystemProxy {
        http,
        https,
        bypass,
    })
}

#[cfg(not(target_os = "macos"))]
fn system_proxy() -> Option<SystemProxy> {
    None
}

#[cfg(test)]
mod tests {
    use super::{bypass_list, normalize_exception};

    #[test]
    fn wildcard_exceptions_become_the_nearest_supported_form() {
        assert_eq!(normalize_exception("*.local").as_deref(), Some(".local"));
        assert_eq!(normalize_exception("*zhihu.com").as_deref(), Some(".zhihu.com"));
        assert_eq!(
            normalize_exception("127.*").as_deref(),
            Some("127.0.0.0/8")
        );
        assert_eq!(
            normalize_exception("192.168.*").as_deref(),
            Some("192.168.0.0/16")
        );
        assert_eq!(
            normalize_exception("172.16.*").as_deref(),
            Some("172.16.0.0/16")
        );
        assert_eq!(normalize_exception("*").as_deref(), None);
        assert_eq!(normalize_exception("foo.*.bar").as_deref(), None);
    }

    #[test]
    fn bypass_keeps_local_defaults_and_drops_duplicates() {
        let list = bypass_list(["localhost", "example.com", "127.*", "*.corp"].into_iter());
        assert!(list.starts_with("localhost,127.0.0.1,::1,"));
        assert_eq!(list.matches("localhost").count(), 1);
        assert!(list.contains(",example.com,"));
        assert!(list.contains(",127.0.0.0/8,"));
        assert!(list.contains(",.corp"));
    }
}
