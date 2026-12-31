use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/* ------------------------------------------------------------------ */
/* config                                                              */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ThemeConfig {
    pub mode: String,
    pub accent: String,
    pub glass: u8,
    pub aurora: bool,
    pub motion: bool,
    pub background: String,
    pub background_image: Option<String>,
    pub background_scrim: u8,
    pub background_blur: u8,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            mode: "dark".into(),
            accent: "aurora".into(),
            glass: 72,
            aurora: true,
            motion: true,
            background: "ambient".into(),
            background_image: None,
            background_scrim: 35,
            background_blur: 0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct RequestDefaults {
    pub timeout_ms: u64,
    pub follow_redirects: bool,
    pub max_redirects: u32,
    pub verify_tls: bool,
}

impl Default for RequestDefaults {
    fn default() -> Self {
        Self {
            timeout_ms: 30_000,
            follow_redirects: true,
            max_redirects: 10,
            verify_tls: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateConfig {
    pub auto_download: bool,
    /// Version whose changelog was already shown; empty means never shown.
    /// Owned by the frontend so the changelog opens once per update, but it has
    /// to exist here or the bootstrap snapshot would drop it from config.yaml.
    pub last_seen_version: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct CookiesConfig {
    /// `keep` keeps session cookies across restarts; `clearOnQuit` drops them
    /// when the app starts.
    pub session_policy: String,
    pub limit_per_workspace: u32,
    pub max_header_bytes: u32,
}

impl Default for CookiesConfig {
    fn default() -> Self {
        Self {
            session_policy: "keep".into(),
            limit_per_workspace: 500,
            max_header_bytes: 8192,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryConfig {
    pub limit: u32,
}

impl Default for HistoryConfig {
    fn default() -> Self {
        Self { limit: 150 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentConfig {
    pub skills_dir: String,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            skills_dir: "~/.agents/skills".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TabState {
    pub open: Vec<String>,
    pub active: Option<String>,
    /// Tab currently shown as a preview; null once it is kept.
    pub preview: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct UiConfig {
    pub sidebar_width: u32,
    pub sidebar_collapsed: bool,
    pub split: f64,
    pub response_details_width: u32,
    pub tabs: HashMap<String, TabState>,
    pub tree_expanded: HashMap<String, Vec<String>>,
    pub last_folder_id: Option<String>,
    pub hidden_workspace_ids: Vec<String>,
    /// Folder ids whose request nodes are hidden from the tree, per workspace.
    pub hidden_case_folder_ids: HashMap<String, Vec<String>>,
    /// Request/flow ids pinned to the top of the tree, per workspace, in order.
    pub pinned_node_ids: HashMap<String, Vec<String>>,
    /// Whether the pinned block is folded.
    pub pinned_collapsed: bool,
    /// Active environment id per workspace; local to this machine, not synced with Git.
    pub active_environment_ids: HashMap<String, String>,
    /// Word-wrap toggle per code surface key; absent means the panel's default.
    pub editor_wrap: HashMap<String, bool>,
    /// Which form the app was last in: `debug` or `test`. Local, never synced.
    #[serde(default)]
    pub mode: Option<String>,
}

impl Default for UiConfig {
    fn default() -> Self {
        Self {
            sidebar_width: 286,
            sidebar_collapsed: false,
            split: 0.46,
            response_details_width: 360,
            tabs: HashMap::new(),
            tree_expanded: HashMap::new(),
            last_folder_id: None,
            hidden_workspace_ids: Vec::new(),
            hidden_case_folder_ids: HashMap::new(),
            pinned_node_ids: HashMap::new(),
            pinned_collapsed: false,
            active_environment_ids: HashMap::new(),
            editor_wrap: HashMap::new(),
            mode: None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub version: u32,
    pub active_workspace_id: Option<String>,
    #[serde(default = "default_language")]
    pub language: String,
    pub app_icon: String,
    pub theme: ThemeConfig,
    pub request: RequestDefaults,
    pub updates: UpdateConfig,
    pub history: HistoryConfig,
    pub agent: AgentConfig,
    pub ui: UiConfig,
    pub cookies: CookiesConfig,
}

fn default_language() -> String {
    "system".into()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            version: 1,
            active_workspace_id: None,
            language: default_language(),
            app_icon: "ivory".into(),
            theme: ThemeConfig::default(),
            request: RequestDefaults::default(),
            updates: UpdateConfig::default(),
            history: HistoryConfig::default(),
            agent: AgentConfig::default(),
            ui: UiConfig::default(),
            cookies: CookiesConfig::default(),
        }
    }
}

#[cfg(test)]
mod config_tests {
    use super::AppConfig;

    #[test]
    fn legacy_config_without_language_uses_system() {
        let config: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.language, "system");
    }

    #[test]
    fn language_preference_is_deserialized() {
        let config: AppConfig = serde_json::from_str(r#"{"language":"zh"}"#).unwrap();
        assert_eq!(config.language, "zh");
    }

    #[test]
    fn legacy_config_without_app_icon_uses_ivory() {
        let config: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.app_icon, "ivory");
    }

    #[test]
    fn app_icon_is_deserialized() {
        let config: AppConfig = serde_json::from_str(r#"{"appIcon":"celadon"}"#).unwrap();
        assert_eq!(config.app_icon, "celadon");
    }

    #[test]
    fn last_seen_version_survives_a_round_trip() {
        // Written unquoted by serde_yaml (`lastSeenVersion: 0.8.4`), so it must
        // read back as a string both from YAML and from the bootstrap snapshot.
        let yaml = "updates:\n  autoDownload: true\n  lastSeenVersion: 0.8.4\n";
        let config: AppConfig = serde_yaml::from_str(yaml).unwrap();
        assert!(config.updates.auto_download);
        assert_eq!(config.updates.last_seen_version, "0.8.4");
        let json = serde_json::to_value(&config).unwrap();
        let back: AppConfig = serde_json::from_value(json).unwrap();
        assert_eq!(back.updates.last_seen_version, "0.8.4");
    }

    #[test]
    fn legacy_config_without_seen_version_shows_changelog() {
        let config: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.updates.last_seen_version, "");
    }

    #[test]
    fn legacy_config_without_background_uses_ambient() {
        let config: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.theme.background, "ambient");
        assert_eq!(config.theme.background_image, None);
        assert_eq!(config.theme.background_scrim, 35);
        assert_eq!(config.theme.background_blur, 0);
    }
}

/* ------------------------------------------------------------------ */
/* workspace + tree                                                    */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMeta {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub created_at: String,
    pub active_environment_id: Option<String>,
    pub color: String,
    /// Custom rail mark, empty when the workspace falls back to the first
    /// grapheme of its name.
    #[serde(default)]
    pub mark: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct KeyValue {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    pub description: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FormField {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    #[serde(rename = "type")]
    pub field_type: String,
    pub file_path: Option<String>,
    pub file_name: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RequestBody {
    #[serde(rename = "type")]
    pub body_type: String,
    pub raw: String,
    pub form: Vec<FormField>,
    pub file_path: Option<String>,
    pub file_name: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct OAuth2Config {
    pub grant_type: String,
    pub token_url: String,
    pub authorization_url: String,
    pub client_id: String,
    pub client_secret: String,
    pub scope: String,
    pub redirect_uri: String,
    pub redirect_port: u16,
    pub client_auth: String,
    // Optional response field paths; empty means the standard top-level key.
    pub access_token_path: String,
    pub refresh_token_path: String,
    pub token_type_path: String,
    pub expires_in_path: String,
}

impl Default for OAuth2Config {
    fn default() -> Self {
        Self {
            grant_type: "authorization_code".into(),
            token_url: String::new(),
            authorization_url: String::new(),
            client_id: String::new(),
            client_secret: String::new(),
            scope: String::new(),
            redirect_uri: "http://127.0.0.1:53682/callback".into(),
            redirect_port: 53682,
            client_auth: "client_secret_post".into(),
            access_token_path: String::new(),
            refresh_token_path: String::new(),
            token_type_path: String::new(),
            expires_in_path: String::new(),
        }
    }
}

impl OAuth2Config {
    /// Fills legacy/partial YAML with the same defaults the TypeScript side uses.
    pub fn normalized(mut self) -> Self {
        self.grant_type = match self.grant_type.trim().to_ascii_lowercase().as_str() {
            "authorization_code" => "authorization_code",
            "client_credentials" => "client_credentials",
            "refresh_token" => "refresh_token",
            "password" => "password",
            _ => "authorization_code",
        }
        .into();
        self.client_auth = if self.client_auth.trim().eq_ignore_ascii_case("client_secret_basic") {
            "client_secret_basic".into()
        } else {
            "client_secret_post".into()
        };
        if self.redirect_port == 0 {
            self.redirect_port = 53682;
        }
        if self.redirect_uri.trim().is_empty() {
            self.redirect_uri = format!("http://127.0.0.1:{}/callback", self.redirect_port);
        }
        self.access_token_path = self.access_token_path.trim().to_string();
        self.refresh_token_path = self.refresh_token_path.trim().to_string();
        self.token_type_path = self.token_type_path.trim().to_string();
        self.expires_in_path = self.expires_in_path.trim().to_string();
        self
    }

    pub fn is_default(&self) -> bool {
        self == &Self::default()
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthConfig {
    #[serde(rename = "type")]
    pub auth_type: String,
    pub token: String,
    pub username: String,
    pub password: String,
    pub key: String,
    pub value: String,
    pub add_to: String,
    #[serde(default, skip_serializing_if = "OAuth2Config::is_default")]
    pub oauth2: OAuth2Config,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HookExtraction {
    pub json_path: String,
    /// When set, the extraction reads this response header (case-insensitive)
    /// instead of `json_path` on the JSON body.
    pub header: Option<String>,
    pub variable: String,
    pub secret: bool,
}

/// Upper bound for a `delay` hook, in milliseconds (10 minutes).
pub const HOOK_DELAY_MAX_MS: u64 = 600_000;

fn is_zero(value: &u64) -> bool {
    *value == 0
}

/// One row a `set` hook writes into the active environment.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HookVariable {
    pub key: String,
    pub value: String,
    pub secret: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Hook {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// `pre` runs before the request, `post` after the response.
    pub timing: String,
    /// `script`, `request` (run another request), `extract`, `oauth`, `delay` or `set`.
    #[serde(rename = "type")]
    pub hook_type: String,
    pub script: String,
    pub request_id: Option<String>,
    pub extractions: Vec<HookExtraction>,
    pub continue_on_error: bool,
    /// Used when `hook_type == "oauth"`.
    #[serde(default, skip_serializing_if = "OAuth2Config::is_default")]
    pub oauth2: OAuth2Config,
    /// Environment variable an `oauth` hook writes the access token to.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub variable: String,
    /// Milliseconds a `delay` hook waits (0–`HOOK_DELAY_MAX_MS`).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub delay_ms: u64,
    /// Rows a `set` hook writes into the active environment.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub variables: Vec<HookVariable>,
}

impl Default for Hook {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            enabled: true,
            timing: "pre".into(),
            hook_type: "script".into(),
            script: String::new(),
            request_id: None,
            extractions: Vec::new(),
            continue_on_error: false,
            oauth2: OAuth2Config::default(),
            variable: String::new(),
            delay_ms: 0,
            variables: Vec::new(),
        }
    }
}

/// A pure response predicate: it reads the response and the current variables
/// (for `expected` interpolation) and never triggers any action.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Assertion {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// Built-in value expression, e.g. `json("$.code")` or `length(text)`.
    pub expression: String,
    /// `exists`, `equals`, `contains`, `matches`, `gt`, ...
    pub operator: String,
    pub expected: String,
}

impl Default for Assertion {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            enabled: true,
            expression: String::new(),
            operator: "equals".into(),
            expected: String::new(),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AssertionRun {
    pub assertion_id: String,
    pub name: String,
    /// Full display form, e.g. `json("$.code") equals 0`.
    pub expression: String,
    /// `ok`, `failed` or `skipped`.
    pub status: String,
    pub actual: Option<String>,
    pub expected: Option<String>,
    pub message: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RequestNode {
    pub id: String,
    pub name: String,
    pub method: String,
    pub url: String,
    pub params: Vec<KeyValue>,
    pub headers: Vec<KeyValue>,
    pub body: RequestBody,
    pub auth: AuthConfig,
    pub docs: String,
    pub hooks: Vec<Hook>,
    pub assertions: Vec<Assertion>,
    pub disabled_global_hook_ids: Vec<String>,
    /// Request-level opt-out; absent in older files means enabled.
    #[serde(default = "default_true")]
    pub use_cookie_jar: bool,
    /// Overrides the global timeout; absent, null or 0 inherit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    pub order: i64,
    pub created_at: String,
    pub rel_path: String,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub id: String,
    pub name: String,
    /// Optional for every folder; files written before descriptions existed omit it.
    #[serde(default)]
    pub description: String,
    pub order: i64,
    pub rel_path: String,
    pub children: Vec<TreeNode>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FlowStep {
    pub request_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlowNode {
    pub id: String,
    pub name: String,
    pub steps: Vec<FlowStep>,
    pub order: i64,
    pub created_at: String,
    pub rel_path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct FlowPatch {
    pub name: Option<String>,
    pub steps: Option<Vec<FlowStep>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase")]
#[allow(clippy::large_enum_variant)]
pub enum TreeNode {
    Folder(FolderNode),
    Request(RequestNode),
    Flow(FlowNode),
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentVariable {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    pub secret: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub id: String,
    pub name: String,
    pub order: i64,
    pub variables: Vec<EnvironmentVariable>,
    pub rel_path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub at: String,
    pub method: String,
    pub url: String,
    pub status: Option<u16>,
    pub time_ms: Option<u64>,
    pub size: Option<u64>,
    pub request_id: Option<String>,
    pub request_name: Option<String>,
    pub error: Option<String>,
    /// `None`: recorded before environments were tracked. `Some(None)`: sent
    /// without an environment. `Some(Some(name))`: the environment used then.
    #[serde(
        default,
        deserialize_with = "deserialize_environment_name",
        skip_serializing_if = "Option::is_none"
    )]
    pub environment_name: Option<Option<String>>,
    /// Whether a response snapshot file exists for this entry.
    #[serde(default)]
    pub has_snapshot: bool,
}

pub(crate) fn deserialize_environment_name<'de, D>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceData {
    pub workspace: WorkspaceMeta,
    pub tree: Vec<TreeNode>,
    pub environments: Vec<Environment>,
    pub history: Vec<HistoryEntry>,
    /// Workspace-wide hooks that apply to every request.
    pub hooks: Vec<Hook>,
    pub data_dir: String,
}

/* ------------------------------------------------------------------ */
/* command inputs                                                      */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateNodeInput {
    pub workspace_id: String,
    pub parent_id: Option<String>,
    #[serde(rename = "type")]
    pub node_type: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct RequestPatch {
    pub name: Option<String>,
    pub method: Option<String>,
    pub url: Option<String>,
    pub params: Option<Vec<KeyValue>>,
    pub headers: Option<Vec<KeyValue>>,
    pub body: Option<RequestBody>,
    pub auth: Option<AuthConfig>,
    pub docs: Option<String>,
    pub hooks: Option<Vec<Hook>>,
    pub assertions: Option<Vec<Assertion>>,
    pub disabled_global_hook_ids: Option<Vec<String>>,
    pub use_cookie_jar: Option<bool>,
    /// Absent leaves it alone; null or 0 clears the override back to inherit.
    #[serde(default, deserialize_with = "deserialize_patch_timeout")]
    pub timeout_ms: Option<Option<u64>>,
}

fn deserialize_patch_timeout<'de, D>(deserializer: D) -> Result<Option<Option<u64>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<u64>::deserialize(deserializer).map(|value| Some(value.filter(|ms| *ms > 0)))
}

/// CLI-only incremental edit. Unlike [`RequestPatch`] it names only the lists
/// it touches and only the operations inside them, so a caller adding one
/// header does not have to round-trip a whole request file.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct RequestOps {
    pub params: Option<KeyValueOps>,
    pub headers: Option<KeyValueOps>,
    pub assertions: Option<AssertionOps>,
}

/// `remove` names keys; `append` adds entries at the end. Removing first means
/// a remove+append pair can replace a value in one call.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct KeyValueOps {
    pub append: Vec<KeyValue>,
    pub remove: Vec<String>,
}

/// Each entry replaces exactly one assertion; zero or several matches is a
/// match error, not a silent pick.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AssertionOps {
    pub replace: Vec<AssertionReplace>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AssertionReplace {
    #[serde(rename = "match")]
    pub matches: AssertionMatch,
    /// Partial: absent fields keep the assertion's current value.
    #[serde(rename = "with")]
    pub change: AssertionChange,
}

/// Every present field must equal the assertion's field; at least one is
/// required so an empty predicate cannot match by accident.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AssertionMatch {
    pub id: Option<String>,
    pub name: Option<String>,
    pub expression: Option<String>,
    pub operator: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AssertionChange {
    pub name: Option<String>,
    pub enabled: Option<bool>,
    pub expression: Option<String>,
    pub operator: Option<String>,
    pub expected: Option<String>,
}

#[cfg(test)]
mod patch_tests {
    use super::{RequestOps, RequestPatch};

    fn parse(json: &str) -> RequestPatch {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn absent_timeout_leaves_the_request_alone() {
        assert_eq!(parse(r#"{"url":"https://example.com"}"#).timeout_ms, None);
    }

    #[test]
    fn null_and_zero_timeout_clear_the_override() {
        assert_eq!(parse(r#"{"timeoutMs":null}"#).timeout_ms, Some(None));
        assert_eq!(parse(r#"{"timeoutMs":0}"#).timeout_ms, Some(None));
    }

    #[test]
    fn a_value_sets_the_override() {
        assert_eq!(parse(r#"{"timeoutMs":60000}"#).timeout_ms, Some(Some(60_000)));
    }

    #[test]
    fn ops_reject_unknown_fields_like_a_patch() {
        let error = serde_json::from_str::<RequestOps>(r#"{"header":{"append":[]}}"#).unwrap_err();
        assert!(error.to_string().contains("unknown field `header`"), "{error}");
    }

    #[test]
    fn ops_parse_the_match_and_with_keywords() {
        let ops: RequestOps = serde_json::from_str(
            r#"{"assertions":{"replace":[{"match":{"name":"ok"},"with":{"expected":"1"}}]}}"#,
        )
        .unwrap();
        let replace = &ops.assertions.unwrap().replace[0];
        assert_eq!(replace.matches.name.as_deref(), Some("ok"));
        assert_eq!(replace.change.expected.as_deref(), Some("1"));
        assert_eq!(replace.change.enabled, None);
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MoveNodeInput {
    pub workspace_id: String,
    pub node_id: String,
    pub parent_id: Option<String>,
    pub index: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInput {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub variables: Vec<EnvironmentVariable>,
    #[serde(default)]
    pub make_active: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveEnvironmentInput {
    pub workspace_id: String,
    pub env: EnvironmentInput,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    /// Detected source format: `apifox`, `postman`, `openapi` or `swagger`.
    pub format: String,
    pub project: String,
    /// Folders created below the imported root folder; the root is not counted.
    pub containers: usize,
    pub requests: usize,
    pub environments: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkspaceHooksInput {
    pub workspace_id: String,
    pub hooks: Vec<Hook>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct EnvironmentVariableUpdate {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    pub secret: bool,
    pub remove: bool,
}

impl Default for EnvironmentVariableUpdate {
    fn default() -> Self {
        Self {
            key: String::new(),
            value: String::new(),
            enabled: true,
            secret: false,
            remove: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SetEnvironmentVariablesInput {
    pub workspace_id: String,
    pub env_id: String,
    pub updates: Vec<EnvironmentVariableUpdate>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HistoryInput {
    pub method: String,
    pub url: String,
    pub status: Option<u16>,
    pub time_ms: Option<u64>,
    pub size: Option<u64>,
    pub request_id: Option<String>,
    pub request_name: Option<String>,
    pub error: Option<String>,
    #[serde(default, deserialize_with = "deserialize_environment_name")]
    pub environment_name: Option<Option<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub root: String,
    pub config: AppConfig,
    pub workspaces: Vec<WorkspaceMeta>,
    pub active_workspace: Option<WorkspaceData>,
    pub platform: String,
    pub git_available: bool,
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WireBody {
    pub kind: String,
    pub raw: Option<String>,
    pub form: Vec<FormField>,
    pub file_path: Option<String>,
    pub file_name: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SendRequestInput {
    pub request_id: String,
    pub method: String,
    pub url: String,
    pub headers: Vec<KeyValue>,
    pub body: WireBody,
    pub timeout_ms: u64,
    pub follow_redirects: bool,
    pub max_redirects: u32,
    pub verify_tls: bool,
    /// False skips both sending and capturing cookies for this request.
    #[serde(default = "default_true")]
    pub use_cookie_jar: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HttpError {
    pub kind: String,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub request_id: String,
    pub ok: bool,
    pub status: u16,
    pub status_text: String,
    pub http_version: String,
    pub headers: Vec<(String, String)>,
    pub body_text: Option<String>,
    pub body_base64: Option<String>,
    pub content_type: Option<String>,
    pub size: u64,
    pub time_ms: u64,
    pub header_time_ms: u64,
    pub final_url: String,
    pub truncated: bool,
    pub cookies: Vec<String>,
    #[serde(default)]
    pub cookie_jar: Option<CookieJarReport>,
    pub error: Option<HttpError>,
}

/* ------------------------------------------------------------------ */
/* cookie jar reports                                                  */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieJarReport {
    /// `ws_xxx`, `ephemeral` or `off`.
    pub scope: String,
    /// The Cookie header sent on the first hop, for display and cURL export.
    pub sent: Option<String>,
    /// Names of `sent` pairs whose values should be masked in the UI.
    pub secret_names: Vec<String>,
    pub hops: Vec<CookieHop>,
    pub writes: Vec<CookieWrite>,
    pub persisted: bool,
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieHop {
    pub url: String,
    pub status: u16,
    pub cookie_header: Option<String>,
    pub set_cookie_count: u32,
    pub redirected: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieWrite {
    pub name: String,
    pub domain: String,
    pub path: String,
    /// `stored` | `updated` | `removed` | `rejected`
    pub action: String,
    pub reason: Option<String>,
}

/* ------------------------------------------------------------------ */
/* Flow runs (CLI)                                                     */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlowVariableWrite {
    pub key: String,
    pub value: String,
    pub secret: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlowHookRun {
    pub hook_id: String,
    pub name: String,
    pub timing: String,
    #[serde(rename = "type")]
    pub hook_type: String,
    pub global: bool,
    /// `ok`, `warn`, `error` or `skipped`.
    pub status: String,
    pub message: Option<String>,
    pub error: Option<String>,
    pub writes: Vec<FlowVariableWrite>,
    /// Script `ym.console.*` lines, in order; empty for the other hook types.
    pub logs: Vec<String>,
    pub duration_ms: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlowStepRun {
    pub request_id: String,
    pub request_name: String,
    /// `ok`, `failed` or `skipped`.
    pub status: String,
    /// Why a `skipped` step did not run: `before-from`, `after-to` (the run was
    /// truncated by `--to`) or `aborted` (an earlier step stopped the run).
    pub skip_reason: Option<String>,
    /// The request as actually sent: variables resolved and pre-hooks applied.
    pub sent_request: Option<SendRequestInput>,
    pub response: Option<HttpResponse>,
    pub hooks: Vec<FlowHookRun>,
    pub assertions: Vec<AssertionRun>,
    pub error: Option<String>,
    pub duration_ms: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlowRunResult {
    pub flow_id: String,
    pub flow_name: String,
    /// `ok` or `failed`.
    pub status: String,
    /// `stop` or `continue`; the app's `FlowRunState.runMode`.
    pub mode: String,
    /// 1-based step the run started from; earlier steps are `skipped`.
    pub from_step: usize,
    /// 1-based last step the run was told to reach (`--to`); `None` runs to the
    /// end.
    pub to_step: Option<usize>,
    pub steps: Vec<FlowStepRun>,
    pub variables: BTreeMap<String, String>,
}

/* ------------------------------------------------------------------ */
/* Git                                                                 */
/* ------------------------------------------------------------------ */

/// One sent request plus the response it produced, persisted per history entry.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HistorySnapshot {
    pub request: SendRequestInput,
    pub response: HttpResponse,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub response: HttpResponse,
    /// The history entry written for this send; `None` when the request was
    /// cancelled or the snapshot could not be persisted.
    pub history: Option<HistoryEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub available: bool,
    pub initialized: bool,
    pub branch: Option<String>,
    pub changes: Vec<GitFileChange>,
    pub clean: bool,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit: Option<GitCommit>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub committed: bool,
    pub commit: Option<GitCommit>,
    pub message: String,
}

/* ------------------------------------------------------------------ */
/* version history                                                     */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChangeEntity {
    pub id: String,
    /// request | folder | project
    pub level: String,
    /// add | mod | del | ren
    pub kind: String,
    pub name: String,
    /// Display name of the parent folder; `None` for a root-level entity.
    pub container: Option<String>,
    pub method: Option<String>,
    pub detail: Option<String>,
    pub cascade: Vec<ChangeEntity>,
    /// Stable entity id from its YAML (`req_…`, `dir_…`, `env_…`).
    pub stable_id: Option<String>,
    /// Repo-relative path of the entity file on the new side.
    pub path: Option<String>,
    /// Previous repo-relative path when the entity was renamed or moved.
    pub old_path: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DiffRow {
    /// add | del | chg | ctx
    pub kind: String,
    pub key: Option<String>,
    pub old: Option<String>,
    pub new: Option<String>,
    pub text: Option<String>,
    pub sensitive: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DiffSection {
    pub title: String,
    pub rows: Vec<DiffRow>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct EntityDiff {
    pub summary: String,
    pub sections: Vec<DiffSection>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RestorePreview {
    pub snapshot: SnapshotInfo,
    /// Changes that restoring this snapshot will apply to the worktree.
    pub entities: Vec<ChangeEntity>,
    /// Sensitive values that the pre-restore auto-save would commit.
    pub findings: Vec<SensitiveFinding>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SensitiveFinding {
    pub id: String,
    pub level: String,
    pub name: String,
    pub container: Option<String>,
    pub request_id: Option<String>,
    pub field: String,
    /// auth-token | auth-password | auth-apikey | header-token | unmarked-secret
    pub code: String,
    /// Repo-relative path of the file that contains the value.
    pub path: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SnapshotInfo {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    /// Unix timestamp of the commit, used for local date grouping.
    pub timestamp: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CommitOutcome {
    pub committed: bool,
    pub commit: Option<GitCommit>,
    pub blocked: bool,
    pub findings: Vec<SensitiveFinding>,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RestoreOutcome {
    pub restored: bool,
    pub blocked: bool,
    pub findings: Vec<SensitiveFinding>,
    /// Commit created by the pre-restore auto-save, used for undo.
    pub backup_commit: Option<GitCommit>,
    pub commit: Option<GitCommit>,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteStatus {
    pub configured: bool,
    pub remote: Option<String>,
    pub remote_url: Option<String>,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub last_backup: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
    pub remote: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BranchSwitchOutcome {
    pub switched: bool,
    pub blocked: bool,
    pub findings: Vec<SensitiveFinding>,
    pub branch: Option<String>,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConflictEntity {
    pub id: String,
    pub workspace: Option<String>,
    pub level: String,
    pub name: String,
    pub container: Option<String>,
    pub method: Option<String>,
    pub local: String,
    pub remote: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdatePreview {
    pub available: u32,
    pub upstream: Option<String>,
    pub entities: Vec<ChangeEntity>,
    pub conflicts: Vec<ConflictEntity>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateResolution {
    pub id: String,
    /// mine | theirs | merge
    pub choice: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateOutcome {
    pub updated: bool,
    pub commit: Option<GitCommit>,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PushOutcome {
    pub pushed: bool,
    pub ahead: u32,
    pub behind: u32,
    pub message: String,
}
