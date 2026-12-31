export type ThemeMode = 'system' | 'light' | 'dark';
export type Accent = 'aurora' | 'mint' | 'sunset' | 'rose' | 'ocean';
/**
 * `ambient` paints the aurora backdrop, `transparent` shows the desktop and
 * `image` paints a user-chosen picture behind the workspace.
 */
export type BackgroundMode = 'ambient' | 'transparent' | 'image';
/** `system` follows the OS language; the rest force a specific catalog. */
export type LanguagePreference = 'system' | 'en' | 'zh';
/** App icon glaze baked into the bundle. */
export type AppIcon = 'ivory' | 'celadon';

export interface ThemeConfig {
  mode: ThemeMode;
  accent: Accent;
  glass: number;
  aurora: boolean;
  motion: boolean;
  background: BackgroundMode;
  /** Path relative to `~/.yame`, e.g. `backgrounds/bg_ab12.png`. */
  backgroundImage: string | null;
  /** 0–100 dimming scrim over the image, for text contrast. */
  backgroundScrim: number;
  /** 0–24 px blur applied to the image. */
  backgroundBlur: number;
}

export interface RequestDefaults {
  timeoutMs: number;
  followRedirects: boolean;
  maxRedirects: number;
  verifyTls: boolean;
}

export interface CookiesConfig {
  sessionPolicy: 'keep' | 'clearOnQuit';
  limitPerWorkspace: number;
  maxHeaderBytes: number;
}

export interface TabState {
  open: string[];
  active: string | null;
  /** The tab that is only previewed and will be replaced by the next single click. */
  preview: string | null;
}

export interface UiConfig {
  /** `debug` or `test`; absent or unknown falls back to `debug`. */
  mode?: 'debug' | 'test' | null;
  sidebarWidth: number;
  /** When true the request sidebar collapses to the workspace rail. */
  sidebarCollapsed: boolean;
  split: number;
  /** Width of the response details sidebar in pixels. */
  responseDetailsWidth: number;
  tabs: Record<string, TabState>;
  /** Expanded folder ids per workspace; nodes absent here start collapsed. */
  treeExpanded: Record<string, string[]>;
  /** Folder that new requests land in. */
  lastFolderId: string | null;
  /** Workspace ids hidden from the rail; the active workspace always shows. */
  hiddenWorkspaceIds: string[];
  /** Folder ids whose request nodes are hidden in the tree, per workspace. Local view state only. */
  hiddenCaseFolderIds: Record<string, string[]>;
  /**
   * Requests and flows pinned to the top of the tree, per workspace, in the
   * order they were pinned. A shortcut list, not a second container: nothing
   * is moved, and the node keeps its place in the folder tree.
   */
  pinnedNodeIds: Record<string, string[]>;
  /** Whether the pinned block at the top of the tree is folded. */
  pinnedCollapsed: boolean;
  /** Active environment id per workspace; local to this machine, not synced with Git. */
  activeEnvironmentIds: Record<string, string>;
  /** Word-wrap toggle per code surface key; absent means the panel's default. */
  editorWrap: Record<string, boolean>;
}

export interface AppConfig {
  version: number;
  activeWorkspaceId: string | null;
  language: LanguagePreference;
  appIcon: AppIcon;
  theme: ThemeConfig;
  request: RequestDefaults;
  updates: {
    autoDownload: boolean;
    /** Version whose changelog was already shown; `''` means never shown. */
    lastSeenVersion: string;
  };
  history: { limit: number };
  agent: { skillsDir: string };
  ui: UiConfig;
  cookies: CookiesConfig;
}

export interface AgentCliStatus {
  installed: boolean;
  path: string;
  target: string | null;
  version: string;
}

export interface AgentSkillStatus {
  installed: boolean;
  upToDate: boolean;
  path: string;
}

export interface AgentStatus {
  cli: AgentCliStatus;
  skill: AgentSkillStatus;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  available: boolean;
  assetName: string | null;
  assetUrl: string | null;
  downloadedPath: string | null;
  /** Markdown body of the release, as published on GitHub. */
  notes: string | null;
}

/** One `yame://update-progress` payload; `total` is null when the size is unknown. */
export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface UpdateStatus {
  phase: UpdatePhase;
  info: UpdateInfo | null;
  error: string | null;
  /** Bytes reported by the download stream; null before the first event. */
  progress: UpdateProgress | null;
  /** No progress event for longer than the stall window while downloading. */
  stalled: boolean;
  /** Seconds of silence that triggered `stalled`; null while it is false. */
  stalledSeconds: number | null;
}

/** The changelog overlay: one release's notes, rendered from markdown. */
export interface ChangelogState {
  version: string;
  notes: string;
  loading: boolean;
  error: string | null;
  /** True only for the panel that opens by itself right after an update. */
  firstRun: boolean;
}

export interface WorkspaceMeta {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  activeEnvironmentId: string | null;
  /** Identity hue, defaulting to a hue picked by position at creation. */
  color: string;
  /** Custom rail mark, 0–2 grapheme clusters; empty falls back to the name. */
  mark?: string | null;
}

export interface KeyValue {
  key: string;
  value: string;
  enabled: boolean;
  description?: string;
}

export type BodyType =
  | 'none'
  | 'json'
  | 'text'
  | 'xml'
  | 'x-www-form-urlencoded'
  | 'form-data'
  | 'binary';

export interface FormField extends KeyValue {
  type: 'text' | 'file';
  filePath?: string;
  fileName?: string;
}

export interface RequestBody {
  type: BodyType;
  raw: string;
  form: FormField[];
  filePath?: string;
  fileName?: string;
}

export type AuthType = 'none' | 'bearer' | 'basic' | 'apiKey' | 'oauth2';

export type OAuthGrantType =
  | 'authorization_code'
  | 'client_credentials'
  | 'refresh_token'
  | 'password';

export type OAuthClientAuth = 'client_secret_post' | 'client_secret_basic';

export interface OAuth2Config {
  grantType: OAuthGrantType;
  tokenUrl: string;
  authorizationUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  redirectUri: string;
  redirectPort: number;
  clientAuth: OAuthClientAuth;
  /** Empty means the standard top-level response key. */
  accessTokenPath: string;
  refreshTokenPath: string;
  tokenTypePath: string;
  expiresInPath: string;
}

export interface AuthConfig {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  key: string;
  value: string;
  addTo: 'header' | 'query';
  oauth2: OAuth2Config;
}

export interface OAuthRequestInput {
  workspaceId: string;
  config: OAuth2Config;
  username: string;
  password: string;
  flowId?: string;
  refreshToken?: string;
}

export interface OAuthToken {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresAt: number | null;
  scope: string | null;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export type HookTiming = 'pre' | 'post';
export type HookType = 'script' | 'request' | 'extract' | 'oauth' | 'delay' | 'set';

export interface HookExtraction {
  jsonPath: string;
  /** When set, read this response header (case-insensitive) instead of the JSON body. */
  header?: string | null;
  variable: string;
  secret: boolean;
}

export interface HookVariable {
  key: string;
  value: string;
  secret: boolean;
}

export interface Hook {
  id: string;
  name: string;
  enabled: boolean;
  timing: HookTiming;
  type: HookType;
  script: string;
  requestId: string | null;
  extractions: HookExtraction[];
  continueOnError: boolean;
  /** Present for `oauth` hooks; omitted from YAML when default. */
  oauth2?: OAuth2Config;
  /** Variable an `oauth` hook writes the access token to. */
  variable?: string;
  /** Milliseconds a `delay` hook waits (0–600000). */
  delayMs?: number;
  /** Rows a `set` hook writes into the active environment. */
  variables?: HookVariable[];
}

export type AssertionOperator =
  | 'exists'
  | 'notExists'
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'matches'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

/** A pure response predicate. It never writes variables or triggers actions. */
export interface Assertion {
  id: string;
  name: string;
  enabled: boolean;
  /** Built-in value expression, e.g. `json("$.code")` or `length(text)`. */
  expression: string;
  operator: AssertionOperator;
  expected: string;
}

export type AssertionStatus = 'ok' | 'failed' | 'skipped';

export interface AssertionRun {
  assertionId: string;
  name: string;
  /** Full display form, e.g. `json("$.code") equals 0`. */
  expression: string;
  status: AssertionStatus;
  actual?: string | null;
  expected?: string | null;
  message?: string | null;
}

export type HookRunStatus = 'ok' | 'error' | 'warn' | 'skipped';

export interface HookRun {
  /** Stable per execution. */
  key: string;
  hookId: string;
  name: string;
  timing: HookTiming;
  type: HookType;
  global: boolean;
  status: HookRunStatus;
  /** Milliseconds from the start of the send lifecycle. */
  offsetMs: number;
  durationMs: number;
  message?: string;
  error?: string;
  logs?: string[];
  writes?: { key: string; value: string; secret: boolean }[];
  mutated?: boolean;
}

export interface RequestNode {
  type: 'request';
  id: string;
  name: string;
  method: string;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: RequestBody;
  auth: AuthConfig;
  docs: string;
  hooks: Hook[];
  assertions: Assertion[];
  disabledGlobalHookIds: string[];
  useCookieJar?: boolean;
  /** Milliseconds; absent, null or 0 inherit the global timeout. */
  timeoutMs?: number | null;
  order: number;
  createdAt: string;
  relPath: string;
}

export type RequestPatch = Partial<
  Pick<
    RequestNode,
    | 'name'
    | 'method'
    | 'url'
    | 'params'
    | 'headers'
    | 'body'
    | 'auth'
    | 'docs'
    | 'hooks'
    | 'assertions'
    | 'disabledGlobalHookIds'
    | 'useCookieJar'
    | 'timeoutMs'
  >
>;

export interface FolderNode {
  type: 'folder';
  id: string;
  name: string;
  /** Optional for every folder; older `folder.yaml` files omit it. */
  description: string;
  order: number;
  relPath: string;
  children: TreeNode[];
}

export interface FlowStep {
  requestId: string;
}

export interface FlowNode {
  type: 'flow';
  id: string;
  name: string;
  steps: FlowStep[];
  order: number;
  createdAt: string;
  relPath: string;
}

export type FlowPatch = Partial<Pick<FlowNode, 'name' | 'steps'>>;

export type TreeNode = FolderNode | RequestNode | FlowNode;

export type FlowStepStatus = 'idle' | 'running' | 'ok' | 'failed' | 'skipped';

/** `stop` halts on the first failed step; `continue` keeps going after assertion failures. */
export type FlowRunMode = 'stop' | 'continue';

export interface FlowStepRun {
  requestId: string;
  requestName: string;
  status: FlowStepStatus;
  /** The request as actually sent: variables resolved and pre-hooks applied. */
  sentRequest?: SendRequestInput | null;
  response: HttpResponse | null;
  hooks: HookRun[];
  assertions: AssertionRun[];
  error?: string;
  durationMs: number;
}

export interface FlowRunState {
  status: 'idle' | 'running' | 'ok' | 'failed';
  runMode?: FlowRunMode;
  steps: FlowStepRun[];
  /** Variables as they stood at the end of the run; never persisted. */
  variables: Record<string, string>;
  /** Variable keys marked secret by the environment or by hooks during the run. */
  secretKeys: string[];
  /** Secret values used at any point during the run, including ones that were
   *  later overwritten; display code masks these in resolved text. */
  secretValues: string[];
  startedAt?: number;
  finishedAt?: number;
}

/** One flow inside a folder batch run. */
export type BatchRunStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped';

export interface BatchRunItem {
  flowId: string;
  name: string;
  /** Container names above the flow, joined with `/`. */
  path: string;
  status: BatchRunStatus;
  /** First failure reported by the flow run, when `status` is `failed`. */
  error?: string;
  durationMs?: number;
}

/**
 * Why one case failed, in the classes the run can already tell apart. The
 * message is the run's own summary, never a body, header or variable value.
 */
export type TestRunFailureKind =
  | 'transport'
  | 'assertion'
  | 'hook'
  | 'missing'
  | 'cancelled';

export interface TestRunFailure {
  kind: TestRunFailureKind;
  /** Failure summary, truncated to {@link TEST_RUN_MESSAGE_LIMIT} characters. */
  message: string;
}

/** Verdict of one assertion inside a persisted case. */
export interface TestRunAssertion {
  name: string;
  /** Full display form, e.g. `status equals 200`. */
  expression: string;
  status: AssertionStatus;
  /** Truncated to {@link TEST_RUN_VALUE_LIMIT} characters. */
  expected?: string;
  /** Truncated to {@link TEST_RUN_VALUE_LIMIT} characters. */
  actual?: string;
  /** Truncated to {@link TEST_RUN_MESSAGE_LIMIT} characters. */
  message?: string;
}

/**
 * Why one case (a request inside a flow) did not pass: its own assertions
 * failed, the request itself failed, or it never ran.
 */
export type TestRunCaseFailureKind = 'assertion' | 'request' | 'notRun';

export type TestRunCaseStatus = 'ok' | 'failed' | 'notRun';

/**
 * One case of a run: a request plus the verdicts of its own assertions.
 * Identity is `caseId` (the request id), so a rename keeps it.
 */
export interface TestRunCase {
  caseId: string;
  name: string;
  status: TestRunCaseStatus;
  durationMs: number;
  failureKind?: TestRunCaseFailureKind;
  /** The request's own error, truncated to {@link TEST_RUN_MESSAGE_LIMIT}. */
  error?: string;
  assertions: TestRunAssertion[];
}

/** One case inside a persisted run. Identity is `flowId`: a rename keeps it. */
export interface TestRunItem {
  flowId: string;
  name: string;
  path: string;
  status: 'ok' | 'failed' | 'skipped';
  durationMs?: number;
  failure?: TestRunFailure;
  /** Case-level results; empty on a record written before they existed. */
  cases: TestRunCase[];
}

/**
 * A failure the user already knows about, kept next to the run records in
 * `<data root>/test-runs/<workspaceId>/known.json`. Identity is the four
 * fields together: scope, flow, case and the root-cause signature.
 */
export interface KnownIssue {
  scopeId: string;
  flowId: string;
  caseId: string;
  /** Root-cause signature, see `caseSignature` in `lib/testMode`. */
  signature: string;
  note?: string;
  /** Milliseconds since the Unix epoch. */
  createdAt: number;
}

export type TestRunScopeKind = 'folder' | 'flow';

export interface TestRunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

/**
 * One run as stored in `<workspace>/runs/<id>.json`. Workspace-private and
 * deliberately narrow: no headers, bodies, variables, cookies or URLs.
 */
export interface TestRunRecord {
  /** Schema version, currently 1. */
  version: number;
  id: string;
  /** A folder run is a suite; a flow run is one case. Compared only within a kind. */
  scopeKind: TestRunScopeKind;
  scopeId: string;
  scopeName: string;
  scopePath: string;
  envId: string | null;
  envName: string | null;
  /** The batch's run mode, `stop` or `continue`. */
  mode: FlowRunMode;
  /** Milliseconds since the Unix epoch. */
  startedAt: number;
  finishedAt: number;
  items: TestRunItem[];
  summary: TestRunSummary;
}

/** A sequential run of every flow under one tree container. */
export interface BatchRunState {
  id: string;
  containerId: string;
  containerName: string;
  mode: FlowRunMode;
  status: 'running' | 'done' | 'stopped';
  items: BatchRunItem[];
  startedAt: number;
  finishedAt?: number;
}

export interface EnvironmentVariable {
  key: string;
  value: string;
  enabled: boolean;
  secret: boolean;
}

/**
 * Memory-only variable written by single-request hooks. It lives until the
 * active environment changes or the app closes, and is only persisted when
 * the user saves that row to the environment.
 */
export interface TempVariable {
  key: string;
  value: string;
  secret: boolean;
  saved: boolean;
}

export interface Environment {
  id: string;
  name: string;
  order: number;
  variables: EnvironmentVariable[];
  relPath: string;
}

export interface HistoryEntry {
  id: string;
  at: string;
  method: string;
  url: string;
  status: number | null;
  timeMs: number | null;
  size: number | null;
  requestId: string | null;
  requestName: string | null;
  error: string | null;
  /**
   * The environment used to build the wire request: a name, `null` when sent
   * without one, or absent on entries recorded before this was tracked.
   */
  environmentName?: string | null;
  /** Whether the response snapshot file is still on disk. */
  hasSnapshot: boolean;
}

export interface WorkspaceData {
  workspace: WorkspaceMeta;
  tree: TreeNode[];
  environments: Environment[];
  history: HistoryEntry[];
  hooks: Hook[];
  dataDir: string;
}

export interface Bootstrap {
  root: string;
  config: AppConfig;
  workspaces: WorkspaceMeta[];
  activeWorkspace: WorkspaceData | null;
  platform: string;
  gitAvailable: boolean;
}

export interface CreateNodeInput {
  workspaceId: string;
  parentId: string | null;
  type: 'folder' | 'request' | 'flow';
  name: string;
}

export interface MoveNodeInput {
  workspaceId: string;
  nodeId: string;
  parentId: string | null;
  index?: number;
}

export interface EnvironmentInput {
  id?: string;
  name: string;
  variables: EnvironmentVariable[];
  makeActive?: boolean;
}

export interface SaveEnvironmentInput {
  workspaceId: string;
  env: EnvironmentInput;
}

export interface EnvironmentVariableUpdate {
  key: string;
  value: string;
  enabled: boolean;
  secret: boolean;
  remove?: boolean;
}

export interface SetEnvironmentVariablesInput {
  workspaceId: string;
  envId: string;
  updates: EnvironmentVariableUpdate[];
}

export interface HistoryInput {
  method: string;
  url: string;
  status?: number | null;
  timeMs?: number | null;
  size?: number | null;
  requestId?: string | null;
  requestName?: string | null;
  error?: string | null;
  environmentName?: string | null;
}

export interface WireBodyInput {
  kind: BodyType;
  raw?: string;
  form: FormField[];
  filePath?: string;
  fileName?: string;
}

export interface SendRequestInput {
  requestId: string;
  method: string;
  url: string;
  headers: KeyValue[];
  body: WireBodyInput;
  timeoutMs: number;
  followRedirects: boolean;
  maxRedirects: number;
  verifyTls: boolean;
  useCookieJar?: boolean;
}

export interface HttpError {
  kind: 'network' | 'timeout' | 'cancelled' | 'invalid';
  message: string;
}

export interface HttpResponse {
  requestId: string;
  ok: boolean;
  status: number;
  statusText: string;
  httpVersion: string;
  headers: [string, string][];
  bodyText: string | null;
  bodyBase64: string | null;
  contentType: string | null;
  size: number;
  timeMs: number;
  headerTimeMs: number;
  finalUrl: string;
  truncated: boolean;
  cookies: string[];
  cookieJar?: CookieJarReport | null;
  /** Set when the send stopped before transport because OAuth2 had no token. */
  oauthAction?: 'get-token';
  error: HttpError | null;
}

export interface CookieJarReport {
  scope: string;
  sent: string | null;
  secretNames?: string[];
  hops: CookieHop[];
  writes: CookieWrite[];
  persisted: boolean;
  truncated: boolean;
  error: string | null;
}

export interface CookieHop {
  url: string;
  status: number;
  cookieHeader: string | null;
  setCookieCount: number;
  redirected: boolean;
}

export interface CookieWrite {
  name: string;
  domain: string;
  path: string;
  action: 'stored' | 'updated' | 'removed' | 'rejected';
  reason: string | null;
}

export interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  expiresAt: string | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'strict' | 'lax' | 'none' | null;
  secret: boolean;
  source: 'response' | 'manual' | 'import';
  createdAt: string;
  lastUsedAt: string;
  origin: { requestId: string | null; requestName: string | null } | null;
}

export interface CookieKey {
  name: string;
  domain: string;
  path: string;
}

export interface CookiePreviewItem {
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresAt: string | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string | null;
  secret: boolean;
}

export interface CookiePreviewExcluded {
  name: string;
  domain: string;
  path: string;
  reason: 'domain' | 'path' | 'secure' | 'expired' | 'invalid-char';
}

export interface CookiePreview {
  header: string | null;
  items: CookiePreviewItem[];
  excluded: CookiePreviewExcluded[];
  truncated: boolean;
}

export interface CookieInput {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  expiresAt: string | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string | null;
  secret: boolean;
  source: string;
  createdAt?: string | null;
  origin?: CookieRecord['origin'];
  oldKey?: CookieKey | null;
}

export interface HistorySnapshot {
  request: SendRequestInput;
  response: HttpResponse;
}

export interface SendResult {
  response: HttpResponse;
  history: HistoryEntry | null;
}

export interface GitCommit {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

export type ResponseStatus = 'idle' | 'loading' | 'success' | 'error' | 'cancelled';

export interface ResponseState {
  status: ResponseStatus;
  response?: HttpResponse;
  startedAt?: number;
  /** The wire input that produced this response, for copying it as cURL. */
  sentRequest?: SendRequestInput;
  /**
   * The request as it stood when this send was armed (see
   * `lib/responseStaleness`). Memory only — the staleness marker compares the
   * live request against it, and nothing about it is worth persisting.
   */
  sentSignature?: string;
}

export interface ToastItem {
  id: string;
  kind: 'success' | 'error' | 'info';
  message: string;
  action?: { label: string; onClick: () => void };
  /** True while the pointer or focus holds the toast open; its timer is frozen. */
  paused?: boolean;
  /** Milliseconds left on the dismiss timer. */
  remainingMs?: number;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  requireText?: string;
}

export type SidebarTab = 'requests' | 'history';
export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'requests'
  | 'agent'
  | 'shortcuts'
  | 'about';
export type WorkspaceSettingsSection =
  | 'general'
  | 'environments'
  | 'cookies'
  | 'import'
  | 'hooks'
  | 'git'
  | 'danger';

export interface ImportSummary {
  /** Detected source: Apifox, Postman, OpenAPI or Swagger. */
  format: string;
  project: string;
  /** Folders created below the imported root folder; the root is not counted. */
  containers: number;
  requests: number;
  environments: number;
}

/* ------------------------------------------------------------------ */
/* version history                                                     */
/* ------------------------------------------------------------------ */

export type ChangeLevel = 'request' | 'flow' | 'folder' | 'project';
export type ChangeKind = 'add' | 'mod' | 'del' | 'ren';

export interface ChangeEntity {
  id: string;
  level: ChangeLevel;
  kind: ChangeKind;
  name: string;
  /** Display name of the parent folder; null for a root-level entity. */
  container: string | null;
  method: string | null;
  detail: string | null;
  cascade: ChangeEntity[];
  stableId: string | null;
  path: string | null;
  oldPath: string | null;
}

export interface SensitiveFinding {
  id: string;
  level: ChangeLevel;
  name: string;
  container: string | null;
  requestId: string | null;
  field: string;
  code:
    | 'auth-token'
    | 'auth-password'
    | 'auth-apikey'
    | 'header-token'
    | 'unmarked-secret';
  path: string | null;
}

export interface SnapshotInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  timestamp: number;
}

export interface CommitOutcome {
  committed: boolean;
  commit: GitCommit | null;
  blocked: boolean;
  findings: SensitiveFinding[];
  message: string;
}

export interface RestoreOutcome {
  restored: boolean;
  blocked: boolean;
  findings: SensitiveFinding[];
  backupCommit: GitCommit | null;
  commit: GitCommit | null;
  message: string;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  remote: boolean;
}

export interface BranchSwitchOutcome {
  switched: boolean;
  blocked: boolean;
  findings: SensitiveFinding[];
  branch: string | null;
  message: string;
}

export interface RemoteStatus {
  configured: boolean;
  remote: string | null;
  remoteUrl: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  lastBackup: string | null;
  error: string | null;
}

export interface ConflictEntity {
  id: string;
  workspace: string | null;
  level: ChangeLevel;
  name: string;
  container: string | null;
  method: string | null;
  local: string;
  remote: string;
}

export interface UpdatePreview {
  available: number;
  upstream: string | null;
  entities: ChangeEntity[];
  conflicts: ConflictEntity[];
  error: string | null;
}

export interface UpdateResolution {
  id: string;
  choice: 'mine' | 'theirs' | 'merge';
}

export interface UpdateOutcome {
  updated: boolean;
  commit: GitCommit | null;
  message: string;
}

export interface PushOutcome {
  pushed: boolean;
  ahead: number;
  behind: number;
  message: string;
}

export interface DiffRow {
  kind: 'add' | 'del' | 'chg' | 'ctx';
  key: string | null;
  old: string | null;
  new: string | null;
  text: string | null;
  sensitive: boolean;
}

export interface DiffSection {
  title: string;
  rows: DiffRow[];
}

export interface EntityDiff {
  summary: string;
  sections: DiffSection[];
}

export interface RestorePreview {
  snapshot: SnapshotInfo;
  entities: ChangeEntity[];
  findings: SensitiveFinding[];
}

export interface VersionFilter {
  path: string;
  name: string;
}

export type VersionTab = 'changes' | 'history';
