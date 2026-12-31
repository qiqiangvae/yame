import { create } from 'zustand';
import { api } from './api';
import {
  allNodeIds,
  allRequestIds,
  collectRequestIds,
  findContainer,
  findFlow,
  findNode,
  findParentId,
  findRequest,
  firstRequest,
  isContainer,
  mergeTree,
  nodePathNames,
  rootFolders,
  sameJson,
  updateNodeInTree,
  walkFlows,
  walkRequests,
} from './lib/tree';
import { buildWireRequest } from './lib/wire';
import { rememberClosedTab, takeReopenableTab, type ClosedTab } from './lib/tabNav';
import { normalizeAuthConfig, normalizeWorkspaceAuth } from './lib/auth';
import {
  environmentForWire,
  environmentVariables,
  executeHook,
  orderedHooks,
  secretVariableKeys,
  type HookRuntime,
} from './lib/hooks';
import { runFlow as executeFlow, runRequestWithHooks } from './lib/flow';
import {
  isResponseStale,
  requestSignatureOf,
  signatureOfWireInput,
} from './lib/responseStaleness';
import { applyTheme, nextThemeMode } from './lib/theme';
import {
  modeFromConfig,
  newestRuns,
  toFlowRunRecord,
  toTestRunRecord,
  type AppMode,
} from './lib/testMode';
import type { HelpSectionId } from './lib/helpDocs';
import { isWriteConflict } from './lib/writeConflict';
import { applyLanguage, t } from './i18n';
import type {
  AppConfig,
  AssertionRun,
  BatchRunItem,
  BatchRunState,
  ChangeEntity,
  FlowNode,
  CommitOutcome,
  ChangelogState,
  ConfirmOptions,
  Environment,
  EnvironmentInput,
  EnvironmentVariableUpdate,
  FlowPatch,
  FlowRunMode,
  FlowRunState,
  HistoryEntry,
  Hook,
  HookRun,
  ImportSummary,
  HttpResponse,
  KnownIssue,
  RequestNode,
  RequestPatch,
  ResponseState,
  RemoteStatus,
  SendRequestInput,
  SensitiveFinding,
  SettingsSection,
  SidebarTab,
  SnapshotInfo,
  TabState,
  ThemeConfig,
  TempVariable,
  TestRunFailureKind,
  TestRunRecord,
  ToastItem,
  TreeNode,
  UpdateProgress,
  UpdateStatus,
  WorkspaceData,
  VersionFilter,
  VersionTab,
  WorkspaceMeta,
  WorkspaceSettingsSection,
} from './types';

export type DeepPartial<T> = T extends (infer U)[]
  ? U[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/**
 * Fresh installs follow the OS "reduce motion" preference. Once the user has
 * saved a config, their own `theme.motion` value is merged over this default
 * (see `boot`), so a manual choice is never overwritten.
 */
function defaultMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const defaultConfig: AppConfig = {
  version: 1,
  activeWorkspaceId: null,
  language: 'system',
  appIcon: 'ivory',
  theme: {
    mode: 'dark',
    accent: 'aurora',
    glass: 72,
    aurora: true,
    motion: defaultMotion(),
    background: 'ambient',
    backgroundImage: null,
    backgroundScrim: 35,
    backgroundBlur: 0,
  },
  request: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true },
  updates: { autoDownload: false, lastSeenVersion: '' },
  history: { limit: 150 },
  agent: { skillsDir: '~/.agents/skills' },
  ui: {
    mode: null,
    sidebarWidth: 260,
    sidebarCollapsed: false,
    split: 0.46,
    responseDetailsWidth: 360,
    tabs: {},
    treeExpanded: {},
    lastFolderId: null,
    hiddenWorkspaceIds: [],
    hiddenCaseFolderIds: {},
    pinnedNodeIds: {},
    pinnedCollapsed: false,
    activeEnvironmentIds: {},
    editorWrap: {},
  },
  cookies: { sessionPolicy: 'keep', limitPerWorkspace: 500, maxHeaderBytes: 8192 },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeDeep<T>(base: T, patch: DeepPartial<T> | undefined): T {
  if (patch === undefined || patch === null) return base;
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch as T;
  const output: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = output[key];
    output[key] = isPlainObject(value) && isPlainObject(current)
      ? mergeDeep(current, value as DeepPartial<typeof current>)
      : value;
  }
  return output as T;
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Requests the user cancelled while hooks or HTTP are still in flight. */
const cancelledSends = new Set<string>();
/** Flows the user stopped; checked between steps, hooks and transport calls. */
const cancelledFlows = new Set<string>();
/** Bumped whenever a folder batch run starts or is stopped; stale writes are dropped. */
let batchRunToken = 0;
let compareSequence = 0;
/** The flow a batch was awaiting when it was stopped, so its row can settle. */
let batchStoppedFlowId: string | null = null;
/**
 * How many finished runs stay in memory per workspace. Rust keeps the newest
 * 20 on disk; memory holds the newest few of those, which is enough to pick an
 * earlier baseline without carrying every record into every render.
 */
const TEST_RUN_HISTORY = 10;
const editVersions = new Map<string, number>();
const bodySizes = new Map<string, number>();
let configTimer: ReturnType<typeof setTimeout> | null = null;
let gitTimer: ReturnType<typeof setTimeout> | null = null;
let gitRefresh: Promise<void> | null = null;
let gitRefreshQueued = false;
let versionRefresh: Promise<void> | null = null;
let versionRefreshId: string | null = null;
let versionRefreshFilter: string | null = null;
let versionRefreshFull = false;
let versionDetailToken = 0;
let updateTimer: ReturnType<typeof setInterval> | null = null;
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/**
 * Fires when a download has gone quiet: no `yame://update-progress` event for
 * `UPDATE_STALL_MS`. Restarted by every event, so it only ever measures the
 * gap since the last byte.
 */
let updateStallTimer: ReturnType<typeof setTimeout> | null = null;
const UPDATE_STALL_MS = 10_000;
let updateProgressListening = false;
/** Timestamp of the last progress event, for the stall message. */
let lastProgressAt = 0;

function clearUpdateStallTimer() {
  if (updateStallTimer !== null) clearTimeout(updateStallTimer);
  updateStallTimer = null;
}

/** Arms the stall watchdog; `stalled` flips only while downloading. */
function armUpdateStallTimer() {
  clearUpdateStallTimer();
  lastProgressAt = Date.now();
  updateStallTimer = setTimeout(() => {
    updateStallTimer = null;
    const state = useApp.getState();
    if (state.update.phase !== 'downloading' || state.update.stalled) return;
    const silent = lastProgressAt ? Math.round((Date.now() - lastProgressAt) / 1000) : null;
    setUpdate({ ...state.update, stalled: true, stalledSeconds: silent });
  }, UPDATE_STALL_MS);
}

/** Percent downloaded, or null when the size is unknown. */
function updatePercentOf(status: UpdateStatus): number | null {
  const { progress } = status;
  if (!progress || !progress.total || progress.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((progress.downloaded / progress.total) * 100)));
}

/** Tauri with a real Rust backend; the `?mock` preview has neither. */
function inNativeTauri(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    !(window as { __YAME_BROWSER_MOCK__?: boolean }).__YAME_BROWSER_MOCK__
  );
}

/**
 * Mirrors the update phase into the app menu's "check for updates" item: its
 * label carries the progress or the version waiting for a restart, and it is
 * disabled while a check or download is running.
 */
function syncUpdateMenu(status: UpdateStatus) {
  if (!inNativeTauri()) return;
  api
    .updateMenuState(
      status.phase,
      status.info?.latestVersion ?? null,
      status.phase === 'downloading' ? updatePercentOf(status) : null,
    )
    .catch((error) => console.warn('[yame] update menu state failed', error));
}

/**
 * A cancelled download rejects like any other failure; the Rust side names it,
 * so this is the only place that decides "not an error, just stopped".
 */
function isUpdateCancelled(message: string): boolean {
  return /cancel/i.test(message);
}

/** Writes the updater slice and keeps the app menu in step with it. */
function setUpdate(next: UpdateStatus) {
  useApp.setState({ update: next });
  // The menu is a native affordance; syncing it must never block the state.
  try {
    syncUpdateMenu(next);
  } catch (error) {
    console.warn('[yame] update menu sync failed', error);
  }
}

export interface ConfirmState {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

interface Overlays {
  palette: boolean;
  settings: boolean;
  settingsSection: SettingsSection;
  workspaceSettings: boolean;
  workspaceSettingsSection: WorkspaceSettingsSection;
  newWorkspace: boolean;
  curlPaste: { open: boolean; parentId: string | null };
  /** Release notes overlay; null means closed. */
  changelog: ChangelogState | null;
  /** Built-in help sheet. */
  help: boolean;
  helpSection: HelpSectionId;
}

export interface SnapshotCompare {
  a: HistoryEntry;
  b: HistoryEntry;
  status: 'loading' | 'ready' | 'error';
  aResponse: HttpResponse | null;
  bResponse: HttpResponse | null;
  error: string | null;
}

export interface AppStoreState {
  ready: boolean;
  bootError: string | null;
  root: string;
  platform: string;
  gitAvailable: boolean;
  config: AppConfig;
  workspaces: WorkspaceMeta[];
  data: WorkspaceData | null;
  tabs: string[];
  activeTabId: string | null;
  /** Single-click preview tab; replaced in place by the next preview open. */
  previewTabId: string | null;
  /** History entries opened as read-only snapshot tabs, keyed by history id. */
  historyTabs: Record<string, HistoryEntry>;
  /** Closed request/flow tabs, newest last, for ⇧⌘T. Memory only. */
  recentlyClosed: ClosedTab[];
  /** Resolved request stored with each open snapshot tab. */
  snapshotRequests: Record<string, SendRequestInput>;
  /** The two snapshots in the side-by-side compare overlay. Memory only. */
  snapshotCompare: SnapshotCompare | null;
  dirty: Record<string, boolean>;
  saving: Record<string, boolean>;
  sending: Record<string, boolean>;
  responses: Record<string, ResponseState>;
  /**
   * Memory-only variables written by single-request hooks. Cleared when the
   * active environment changes, the workspace switches, or the app closes.
   */
  tempVariables: TempVariable[];
  /**
   * Per-tab response-panel fold intent: the tab was pressed back into the
   * 41px bar. The single source of truth for folding (see
   * `design/request-response-empty-state.md`) and deliberately *not* part of
   * `config`: it never touches `ui.split` and never reaches disk.
   */
  responseCollapsed: Record<string, boolean>;
  /**
   * Tabs that have received at least one response ("granted"). Before the
   * grant the panel is a bar by construction, so there is nothing to remember;
   * afterwards the tab keeps its own fold intent. Memory only, like
   * `responseCollapsed`, and read through the same state record so nothing can
   * read a stale copy.
   */
  responseGranted: Record<string, boolean>;
  hookRuns: Record<string, HookRun[]>;
  assertionRuns: Record<string, AssertionRun[]>;
  flowRuns: Record<string, FlowRunState>;
  /** The folder batch run shown in the dock, if any. */
  batchRun: BatchRunState | null;
  /**
   * The last few finished runs of the open workspace, newest first. Loaded from
   * `<data root>/test-runs/<workspaceId>/` at boot and on every workspace
   * switch, and refreshed after each save; the disk copy is the truth, this is
   * the slice the UI reads. Dropped (then reloaded) when the workspace changes.
   */
  testRuns: TestRunRecord[];
  /**
   * The failures this workspace already knows about, read from
   * `<data root>/test-runs/<workspaceId>/known.json`. Marking one is the user's
   * own verdict, so it outlives the run that raised it.
   */
  knownIssues: KnownIssue[];
  /**
   * Flows switched off in the case library. Memory only, like `mode`: a
   * disabled flow is skipped by the next run and nothing is written to the
   * workspace.
   */
  disabledFlowIds: string[];
    versionOpen: boolean;
  versionTab: VersionTab;
  versionFilter: VersionFilter | null;
  versionChanges: ChangeEntity[];
  versionFindings: SensitiveFinding[];
  versionSnapshots: SnapshotInfo[];
  versionRemote: RemoteStatus | null;
  versionLoading: boolean;
  versionDetail: { hash: string; entities: ChangeEntity[] } | null;
  sidebarMode: SidebarTab;
  /**
   * Which half of the app the window shows. Test mode is a view switch over
   * the same workspace, not a second mode of storage: memory only, never
   * written to `config`.
   */
  mode: AppMode;
  /** Folder whose flows the test run covers; `null` means "pick one". */
  testScopeId: string | null;
  /** Flow (case) opened from the run results, shown instead of the list. */
  testCaseId: string | null;
  /** Session-only: the history pane lists only the active request's entries. */
  historyOnlyCurrent: boolean;
  searchQuery: string;
  /** Incremented when the sidebar `+` asks the tree to create a root folder. */
  newFolderSignal: number;
  revealedSecrets: Record<string, boolean>;
  update: UpdateStatus;
  toasts: ToastItem[];
  confirmState: ConfirmState | null;
  overlays: Overlays;
  cursor: { line: number; column: number } | null;
  dragNodeId: string | null;
}

export interface SaveEnvironmentResult {
  environment: Environment | null;
  /** The user chose reload after another process changed the environment file. */
  reloaded?: boolean;
}

export interface AppStoreActions {
  boot: () => Promise<void>;
  patchConfig: (patch: DeepPartial<AppConfig>) => void;
  setTheme: (theme: Partial<ThemeConfig>) => void;
  toggleTheme: () => void;
  persistTabs: () => void;

  switchWorkspace: (id: string) => Promise<void>;
  createWorkspace: (name: string) => Promise<void>;
  renameWorkspace: (id: string, name: string) => Promise<void>;
  /** Rail mark (`''` clears) and identity hue; omitted keys stay untouched. */
  updateWorkspaceAppearance: (
    id: string,
    patch: { mark?: string; color?: string },
  ) => Promise<void>;
  deleteWorkspace: (id: string) => Promise<void>;
  moveWorkspace: (id: string, index: number) => Promise<void>;

  reloadWorkspace: (autoOpen?: boolean) => Promise<void>;
  applyExternalChange: () => Promise<void>;
  createNode: (
    parentId: string | null,
    type: 'folder' | 'request' | 'flow',
    name?: string,
  ) => Promise<TreeNode | null>;
  renameNode: (id: string, name: string) => Promise<void>;
  deleteNode: (id: string) => Promise<void>;
  moveNode: (nodeId: string, parentId: string | null, index?: number) => Promise<void>;
  duplicateNode: (id: string) => Promise<void>;
  /** Pin or unpin a request/flow in the current workspace's pinned block. */
  togglePinnedNode: (id: string) => void;
  setPinnedCollapsed: (collapsed: boolean) => void;

  updateRequest: (id: string, patch: RequestPatch) => void;
  saveRequestNow: (id: string) => Promise<void>;
  flushSaves: () => Promise<void>;

  openRequest: (id: string, pinned?: boolean) => void;
  promoteTab: (id: string) => void;
  closeTab: (id: string) => void;
  reopenClosedTab: () => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  setActiveTab: (id: string) => void;
  reorderTabs: (ids: string[]) => void;
  newRequest: (
    patch?: RequestPatch,
    parentId?: string | null,
  ) => Promise<TreeNode | null>;

  sendRequest: (id: string) => Promise<void>;
  cancelRequest: (id: string) => void;
  updateFlow: (id: string, patch: FlowPatch) => Promise<void>;
  runFlow: (id: string, mode?: FlowRunMode, fromIndex?: number, remember?: boolean) => Promise<void>;
  stopFlow: (id: string) => void;
  /**
   * Runs every enabled flow under a folder, one after another. `only` narrows
   * the batch to those flow ids (a retry of one root cause, or of the failed
   * flows); the batch itself is otherwise the same run.
   */
  runFolderFlows: (containerId: string, mode: FlowRunMode, only?: string[]) => Promise<void>;
  stopBatchRun: () => void;
  dismissBatchRun: () => void;
  /** Reads this workspace's saved runs into `testRuns`; a failure leaves them. */
  loadTestRuns: (workspaceId?: string) => Promise<void>;
  /** Deletes this workspace's saved runs, then clears `testRuns`. */
  clearTestRuns: () => Promise<void>;
  /** Reads this workspace's known issues; a failure leaves them. */
  loadKnownIssues: (workspaceId?: string) => Promise<void>;
  /** Marks one failure as known (or updates its note) and refreshes the list. */
  markKnownIssue: (issue: Omit<KnownIssue, 'createdAt'>) => Promise<void>;
  /** Un-marks one failure and refreshes the list. */
  unmarkKnownIssue: (
    issue: Pick<KnownIssue, 'scopeId' | 'flowId' | 'caseId' | 'signature'>,
  ) => Promise<void>;
  /** Switches one flow off (or back on) for the next run. Memory only. */
  setFlowEnabled: (flowId: string, enabled: boolean) => void;
  clearResponse: (id: string) => void;
  /** Folds or unfolds the response panel of one tab (memory only). */
  setResponseCollapsed: (id: string, collapsed: boolean) => void;

  saveEnvironment: (
    env: EnvironmentInput,
    force?: boolean,
  ) => Promise<SaveEnvironmentResult>;
  deleteEnvironment: (envId: string) => Promise<void>;
  setActiveEnvironment: (envId: string | null) => Promise<void>;
  /** Writes one temp variable into the active environment. */
  saveTempVariable: (key: string) => Promise<void>;
  removeTempVariable: (key: string) => void;
  clearTempVariables: () => void;
  toggleSecretVisibility: (envId: string, key: string) => void;
  saveWorkspaceHooks: (hooks: Hook[]) => Promise<boolean>;

  clearHistory: () => Promise<void>;
  openHistorySnapshot: (entry: HistoryEntry) => Promise<void>;
  loadHistorySnapshot: (id: string) => Promise<void>;
  resendHistory: (id: string) => Promise<void>;
  /** Reads both snapshots (serially) and opens the compare overlay. */
  compareSnapshots: (a: HistoryEntry, b: HistoryEntry) => Promise<void>;
  closeSnapshotCompare: () => void;

  importProject: (
    path: string,
  ) => Promise<{ summary: ImportSummary | null; error: string | null }>;

  refreshGit: () => Promise<void>;
    openVersionPanel: (tab?: VersionTab, filter?: VersionFilter | null) => void;
  closeVersionPanel: () => void;
  setVersionFilter: (filter: VersionFilter | null) => void;
  refreshVersion: (full?: boolean) => Promise<void>;
  openVersionSnapshot: (snapshot: SnapshotInfo) => Promise<boolean>;
  closeVersionSnapshot: () => void;

  checkUpdate: (manual?: boolean) => Promise<void>;
  downloadUpdate: () => Promise<void>;
  cancelUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  /** Reads the download stream into `update.progress` and clears `stalled`. */
  trackUpdateProgress: (progress: UpdateProgress) => void;
  openChangelog: (version?: string, firstRun?: boolean) => Promise<void>;
  closeChangelog: () => void;

  toast: (
    kind: ToastItem['kind'],
    message: string,
    action?: ToastItem['action'],
  ) => void;
  dismissToast: (id: string) => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (value: boolean) => void;

  setSidebarMode: (mode: SidebarTab) => void;
  setMode: (mode: AppMode) => void;
  setTestScope: (id: string | null) => void;
  openTestCase: (id: string) => void;
  closeTestCase: () => void;
  setHistoryOnlyCurrent: (value: boolean) => void;
  setSearchQuery: (query: string) => void;
  toggleSidebar: () => void;
  requestNewFolder: () => void;
  setCursor: (cursor: { line: number; column: number } | null) => void;
  setDragNode: (id: string | null) => void;

  openPalette: () => void;
  closePalette: () => void;
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  setSettingsSection: (section: SettingsSection) => void;
  openWorkspaceSettings: (section?: WorkspaceSettingsSection) => void;
  closeWorkspaceSettings: () => void;
  setWorkspaceSettingsSection: (section: WorkspaceSettingsSection) => void;
  setNewWorkspaceOpen: (open: boolean) => void;
  openHelp: (section?: HelpSectionId) => void;
  closeHelp: () => void;
  setHelpSection: (section: HelpSectionId) => void;
  openCurlPaste: (parentId?: string | null) => void;
  closeCurlPaste: () => void;
}

export type AppStore = AppStoreState & AppStoreActions;

/** Dismiss delay for a toast; ToastStack mirrors this for its progress bar. */
function toastLifetime(toast: Pick<ToastItem, 'kind' | 'action'>): number {
  if (toast.action) return 8000;
  return toast.kind === 'error' ? 5000 : 3200;
}

interface ToastTimer {
  handle: number | null;
  remaining: number;
  startedAt: number;
}

const toastTimers = new Map<string, ToastTimer>();
let toastsHeld = false;
let toastWatcherInstalled = false;

function runToastTimer(id: string) {
  const timer = toastTimers.get(id);
  if (!timer || timer.handle !== null) return;
  timer.startedAt = Date.now();
  timer.handle = window.setTimeout(() => {
    toastTimers.delete(id);
    useApp.getState().dismissToast(id);
  }, timer.remaining);
}

function startToastTimer(id: string, ms: number) {
  toastTimers.set(id, { handle: null, remaining: ms, startedAt: Date.now() });
  if (!toastsHeld) runToastTimer(id);
  installToastWatcher();
}

function stopToastTimer(id: string) {
  const timer = toastTimers.get(id);
  if (timer?.handle != null) window.clearTimeout(timer.handle);
  toastTimers.delete(id);
}

/**
 * Hovering (or keyboard-focusing) the toast stack freezes every dismiss timer
 * and releasing it resumes from the same remaining time.
 *
 * The listeners are delegated from `document` because ToastStack owns the
 * markup; a toast is a plain `.toast` element inside the always-present
 * `.toast-stack` portal, so the stack is the only stable handle.
 */
function installToastWatcher() {
  if (toastWatcherInstalled || typeof document === 'undefined') return;
  toastWatcherInstalled = true;
  const inStack = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('.toast-stack') !== null;
  const enter = (event: Event) => {
    if (inStack(event.target)) holdToasts(true);
  };
  const leave = (event: Event) => {
    const next = (event as MouseEvent).relatedTarget;
    if (inStack(event.target) && !inStack(next)) holdToasts(false);
  };
  document.addEventListener('pointerover', enter);
  document.addEventListener('pointerout', leave);
  document.addEventListener('focusin', enter);
  document.addEventListener('focusout', leave);
}

function holdToasts(held: boolean) {
  if (toastsHeld === held) return;
  toastsHeld = held;
  const now = Date.now();
  const remaining = new Map<string, number>();
  for (const [id, timer] of toastTimers) {
    if (held) {
      if (timer.handle !== null) {
        window.clearTimeout(timer.handle);
        timer.handle = null;
        timer.remaining = Math.max(0, timer.remaining - (now - timer.startedAt));
      }
    } else {
      runToastTimer(id);
    }
    remaining.set(id, timer.remaining);
  }
  useApp.setState((state) => ({
    toasts: state.toasts.map((toast) => ({
      ...toast,
      paused: held,
      remainingMs: remaining.get(toast.id) ?? toast.remainingMs,
    })),
  }));
}

function queueConfigPersist(get: () => AppStore) {
  if (configTimer) clearTimeout(configTimer);
  configTimer = setTimeout(() => {
    configTimer = null;
    api.patchConfig(get().config).catch((error) => {
      get().toast('error', t('toast.saveSettings', { error: String(error) }));
    });
  }, 220);
}

function queueGitRefresh(get: () => AppStore) {
  if (gitTimer) clearTimeout(gitTimer);
  gitTimer = setTimeout(() => {
    gitTimer = null;
    void get().refreshGit();
  }, 2600);
}

/**
 * Turns the just-finished batch into a run record, shows it at the front of
 * `testRuns` and writes it to this workspace's record directory. The record is
 * derived from the batch the dock already shows; the batch itself is untouched.
 *
 * Memory is updated first so the result list and the baseline picker are right
 * the moment the run ends, then the disk copy lands. A save that fails only
 * toasts: the run the user just watched is not invalidated by a file error.
 */
/**
 * Saves a finished single-flow run. Same store, same schema as the folder run;
 * `scopeKind: 'flow'` keeps the two histories apart, so a one-case run can
 * never be compared against a six-case suite.
 */
function rememberFlowRun(
  get: () => AppStore,
  flowId: string,
  startedAt: number,
  finishedAt: number,
) {
  const state = get();
  const data = state.data;
  const run = state.flowRuns[flowId];
  if (!data || !run) return;
  const flow = findFlow(data.tree, flowId);
  if (!flow || run.status === 'running') return;
  const envId = data.workspace.activeEnvironmentId;
  const env = (data.environments ?? []).find((entry) => entry.id === envId) ?? null;
  const record = toFlowRunRecord({
    flowId,
    flowRun: run,
    name: flow.name,
    path: [...nodePathNames(data.tree, flowId), flow.name].join(' / '),
    envId,
    envName: env?.name ?? null,
    startedAt,
    finishedAt,
  });
  const runs = [record, ...state.testRuns.filter((entry) => entry.id !== record.id)].slice(
    0,
    TEST_RUN_HISTORY,
  );
  setTestRuns(runs);
  const workspaceId = data.workspace.id;
  api
    .saveTestRun(workspaceId, record)
    .then((saved) => {
      if (get().data?.workspace.id !== workspaceId) return;
      setTestRuns(saved.slice(0, TEST_RUN_HISTORY));
    })
    .catch((error: unknown) => {
      get().toast('error', t('toast.saveTestRun', { error: String(error) }));
    });
}

function rememberRun(
  get: () => AppStore,
  runId: string,
  hint?: (item: BatchRunItem) => TestRunFailureKind | undefined,
) {
  const state = get();
  const run = state.batchRun;
  if (!run || run.id !== runId) return;
  const data = state.data;
  if (!data) return;
  const scope = data.tree ? findContainer(data.tree, run.containerId) : null;
  const envId = data.workspace.activeEnvironmentId;
  const env = (data.environments ?? []).find((entry) => entry.id === envId) ?? null;
  const record = toTestRunRecord(run, {
    scopeId: run.containerId,
    scopeKind: 'folder',
    scopeName: run.containerName,
    // The folder trail down to the suite, so a renamed or moved suite still
    // reads as what it was when the run happened.
    scopePath: scope
      ? [...nodePathNames(data.tree, scope.id), scope.name].join(' / ')
      : run.containerName,
    envId,
    envName: env?.name ?? null,
    flowRun: (flowId) => state.flowRuns[flowId],
    hint,
  });
  const runs = [record, ...state.testRuns.filter((entry) => entry.id !== record.id)].slice(
    0,
    TEST_RUN_HISTORY,
  );
  // A workspace switch replaces `testRuns`; never write the old one back.
  if (get().data !== data) return;
  setTestRuns(runs);

  const workspaceId = data.workspace.id;
  api
    .saveTestRun(workspaceId, record)
    // The command answers with the newest records on disk, so the list shown is
    // what this workspace actually remembers (and reflects the prune).
    .then((saved) => {
      if (get().data?.workspace.id !== workspaceId) return;
      setTestRuns(newestRuns(saved, TEST_RUN_HISTORY));
    })
    .catch((error) => {
      get().toast('error', t('toast.saveTestRun', { error: String(error) }));
    });
}

/** Writes the run list through the store's own setter. */
function setTestRuns(runs: TestRunRecord[]) {
  useApp.setState({ testRuns: runs });
}

function scheduleRequestSave(get: () => AppStore, id: string, delayMs = 600) {
  const existing = saveTimers.get(id);
  if (existing) clearTimeout(existing);
  saveTimers.set(
    id,
    setTimeout(() => {
      saveTimers.delete(id);
      void get().saveRequestNow(id);
    }, delayMs),
  );
}

function cancelRequestSave(id: string) {
  const timer = saveTimers.get(id);
  if (timer) clearTimeout(timer);
  saveTimers.delete(id);
}

/** Requests the user is deciding about, and those they answered "keep mine" on. */
const conflictedRequests = new Set<string>();

interface SaveResult {
  /** The CLI wrote the file after this app last read it. */
  conflict: boolean;
}

/**
 * Saves in flight, one chain per request. A save asked for while another is
 * still writing waits its turn instead of being dropped, so `flushSaves`
 * really covers every edit typed before it was called.
 */
const savingTasks = new Map<string, Promise<SaveResult | null>>();

function saveRequest(id: string, force: boolean): Promise<SaveResult | null> {
  const previous = savingTasks.get(id) ?? Promise.resolve(null);
  const task = previous.then(() => writeRequest(id, force));
  savingTasks.set(id, task);
  void task.then(() => {
    if (savingTasks.get(id) === task) savingTasks.delete(id);
  });
  return task;
}

/**
 * Writes one request with what the store holds right now. Returns `conflict`
 * instead of raising when the CLI got to the file first; the caller decides.
 */
async function writeRequest(
  id: string,
  force: boolean,
): Promise<SaveResult | null> {
  const get = () => useApp.getState();
  const state = get();
  const workspaceId = state.data?.workspace.id;
  if (!workspaceId) return null;
  const request = state.data ? findRequest(state.data.tree, id) : null;
  if (!request) return null;
  const version = editVersions.get(id) ?? 0;
  useApp.setState((current) => ({ saving: { ...current.saving, [id]: true } }));
  try {
    const saved = await api.updateRequest(
      workspaceId,
      id,
      {
        name: request.name,
        method: request.method,
        url: request.url,
        params: request.params,
        headers: request.headers,
        body: request.body,
        auth: request.auth,
        docs: request.docs,
        hooks: request.hooks ?? [],
        assertions: request.assertions ?? [],
        disabledGlobalHookIds: request.disabledGlobalHookIds ?? [],
        useCookieJar: request.useCookieJar !== false,
        timeoutMs: request.timeoutMs ?? null,
      },
      request.relPath,
      force,
    );
    const latestVersion = editVersions.get(id) ?? 0;
    // The forced save is the user's decision; whatever they typed while the
    // dialog was open is still a later edit. Loading the same node that is
    // already open is a no-op, so the node has to be replaced either way.
    const unchanged = latestVersion === version;
    const savedNode =
      saved.type === 'request'
        ? { ...saved, auth: normalizeAuthConfig(saved.auth) }
        : saved;
    conflictedRequests.delete(id);
    useApp.setState((current) => ({
      saving: { ...current.saving, [id]: false },
      dirty: { ...current.dirty, [id]: !unchanged },
      // The returned copy was written before anything typed during the flight,
      // so it only replaces the node when the store still holds what was sent.
      data:
        unchanged && current.data
          ? { ...current.data, tree: updateNodeInTree(current.data.tree, id, () => savedNode) }
          : current.data,
    }));
    if (!unchanged) scheduleRequestSave(get, id);
    queueGitRefresh(get);
    return { conflict: false };
  } catch (error) {
    useApp.setState((current) => ({
      saving: { ...current.saving, [id]: false },
      dirty: { ...current.dirty, [id]: true },
    }));
    if (isWriteConflict(error)) return { conflict: true };
    get().toast('error', t('toast.saveRequest', { name: request.name, error: String(error) }));
    return null;
  }
}

/**
 * The CLI wrote `id` after this app last read it. Stop the autosave loop and
 * ask: reload (drop the local edit) or force (overwrite the file). Both
 * answers clear the conflict, so the prompt appears once, not every 600ms.
 */
async function resolveRequestConflict(get: () => AppStore, id: string): Promise<void> {
  cancelRequestSave(id);
  const request = get().data ? findRequest(get().data!.tree, id) : null;
  if (!request) return;
  conflictedRequests.add(id);
  try {
    const keep = await get().askConfirm({
      title: t('conflict.request.title', { name: request.name }),
      message: t('conflict.request.message'),
      confirmLabel: t('conflict.keep'),
      cancelLabel: t('conflict.reload'),
    });
    if (!get().data) return;
    if (!keep) {
      // Dropped the local edit; the disk copy is what the user keeps.
      await get().reloadWorkspace();
      return;
    }
    // A forced write cannot conflict; a real failure was already toasted by the
    // save path, and the request stays dirty so the next edit retries it.
    await saveRequest(id, true);
  } finally {
    conflictedRequests.delete(id);
  }
  // Anything typed while the dialog was open has no timer left behind it.
  if (get().dirty[id]) scheduleRequestSave(get, id);
}

function indexBodySizes(tree: TreeNode[]) {
  for (const node of tree) {
    if (node.type === 'request') {
      bodySizes.set(node.id, node.body.raw?.length ?? 0);
    } else if (node.type !== 'flow') {
      indexBodySizes(node.children);
    }
  }
}

function activeEnvironmentOf(state: Pick<AppStoreState, 'data'>): Environment | null {
  const data = state.data;
  if (!data) return null;
  const id = data.workspace.activeEnvironmentId;
  return data.environments.find((env) => env.id === id) ?? null;
}

/** Copy-on-write helper for the per-tab fold map; never mutates the input. */
function collapseMap(
  current: Record<string, boolean>,
  id: string,
  collapsed = true,
): Record<string, boolean> {
  if (Boolean(current[id]) === collapsed) return current;
  return { ...current, [id]: collapsed };
}

/** Copy-on-write delete for a per-tab map, returning the input when absent. */
function withoutKey<T>(current: Record<string, T>, id: string): Record<string, T> {
  if (!(id in current)) return current;
  const next = { ...current };
  delete next[id];
  return next;
}

/**
 * True when the request was edited after the response in this tab arrived, so
 * the visible body no longer describes what the editor would send (F6).
 *
 * Reads the request from the tree rather than taking it as an argument, so the
 * response head, the folded bar and the idle panel all agree on one answer.
 * History tabs have no editable request and never go stale.
 */
export function isResponseStaleIn(state: AppStoreState, tabId: string | null): boolean {
  if (!tabId || state.historyTabs[tabId]) return false;
  const response = state.responses[tabId];
  if (!response?.sentSignature) return false;
  const request = state.data ? findRequest(state.data.tree, tabId) : null;
  if (!request) return false;
  return isResponseStale(response.sentSignature, requestSignatureOf(request));
}

function resolveWorkspaceTabs(data: WorkspaceData, saved: TabState | undefined) {
  const requestIds = allRequestIds(data.tree);
  const nodeIds = allNodeIds(data.tree);
  const snapshotIds = new Set(
    data.history.filter((entry) => entry.hasSnapshot).map((entry) => entry.id),
  );
  const valid = (id: string) => requestIds.has(id) || nodeIds.has(id) || snapshotIds.has(id);
  let tabs = (saved?.open ?? []).filter(valid);
  let active = saved?.active && tabs.includes(saved.active) ? saved.active : (tabs[0] ?? null);
  let preview =
    saved?.preview && tabs.includes(saved.preview) && requestIds.has(saved.preview)
      ? saved.preview
      : null;
  if (!saved && !tabs.length) {
    const first = firstRequest(data.tree);
    if (first) {
      tabs = [first.id];
      active = first.id;
    }
  }
  const historyTabs: Record<string, HistoryEntry> = {};
  for (const entry of data.history) {
    if (tabs.includes(entry.id)) historyTabs[entry.id] = entry;
  }
  const trimmed = Boolean(
    saved &&
      (saved.open.length !== tabs.length ||
        saved.active !== active ||
        saved.preview !== preview),
  );
  return { tabs, active, preview, historyTabs, trimmed };
}

function makeFailureResponse(
  requestId: string,
  finalUrl: string,
  message: string,
): HttpResponse {
  return {
    requestId,
    ok: false,
    status: 0,
    statusText: '',
    httpVersion: '',
    headers: [],
    bodyText: null,
    bodyBase64: null,
    contentType: null,
    size: 0,
    timeMs: 0,
    headerTimeMs: 0,
    finalUrl,
    truncated: false,
    cookies: [],
    error: { kind: 'invalid', message },
  };
}

export { defaultConfig, activeEnvironmentOf };

export const useApp = create<AppStore>((set, get) => ({
  ready: false,
  bootError: null,
  root: '',
  platform: '',
  gitAvailable: true,
  config: defaultConfig,
  workspaces: [],
  data: null,
  tabs: [],
  activeTabId: null,
  previewTabId: null,
  historyTabs: {},
  recentlyClosed: [],
  snapshotRequests: {},
  snapshotCompare: null,
  dirty: {},
  saving: {},
  sending: {},
  responses: {},
  tempVariables: [],
  responseCollapsed: {},
  responseGranted: {},
  hookRuns: {},
  assertionRuns: {},
  flowRuns: {},
  batchRun: null,
  testRuns: [],
  knownIssues: [],
  disabledFlowIds: [],
    versionOpen: false,
  versionTab: 'changes',
  versionFilter: null,
  versionChanges: [],
  versionFindings: [],
  versionSnapshots: [],
  versionRemote: null,
  versionLoading: false,
  versionDetail: null,
  sidebarMode: 'requests',
  mode: 'debug',
  testScopeId: null,
  testCaseId: null,
  historyOnlyCurrent: false,
  searchQuery: '',
  newFolderSignal: 0,
  revealedSecrets: {},
  update: {
    phase: 'idle',
    info: null,
    error: null,
    progress: null,
    stalled: false,
    stalledSeconds: null,
  },
  toasts: [],
  confirmState: null,
  overlays: {
    palette: false,
    settings: false,
    settingsSection: 'general',
    workspaceSettings: false,
    workspaceSettingsSection: 'general',
    newWorkspace: false,
    curlPaste: { open: false, parentId: null },
    changelog: null,
    help: false,
    helpSection: 'quickstart',
  },
  cursor: null,
  dragNodeId: null,

  async boot() {
    try {
      const boot = await api.bootstrap();
      const config: AppConfig = mergeDeep(defaultConfig, {
        ...boot.config,
        language: boot.config.language ?? 'system',
        appIcon: boot.config.appIcon ?? 'ivory',
        updates: boot.config.updates ?? { autoDownload: false, lastSeenVersion: '' },
        agent: boot.config.agent ?? { skillsDir: '~/.agents/skills' },
      });
      applyLanguage(config.language);
      applyTheme(config.theme);
      const ws = boot.activeWorkspace ? normalizeWorkspaceAuth(boot.activeWorkspace) : null;
      const saved = ws ? config.ui.tabs[ws.workspace.id] : undefined;
      const resolved = ws
        ? resolveWorkspaceTabs(ws, saved)
        : { tabs: [], active: null, preview: null, historyTabs: {}, trimmed: false };
      set({
        ready: true,
        bootError: null,
        root: boot.root,
        platform: boot.platform,
        gitAvailable: boot.gitAvailable,
        config,
        workspaces: boot.workspaces,
        data: ws,
        tabs: resolved.tabs,
        activeTabId: resolved.active,
        previewTabId: resolved.preview,
        historyTabs: resolved.historyTabs,
        recentlyClosed: [],
        snapshotRequests: {},
        snapshotCompare: null,
        responses: {},
        tempVariables: [],
        responseCollapsed: {},
        responseGranted: {},
        hookRuns: {},
        assertionRuns: {},
        flowRuns: {},
        sending: {},
        dirty: {},
        saving: {},
        mode: modeFromConfig(config.ui.mode),
      });
      if (ws) indexBodySizes(ws.tree);
      // Saved runs outlive the session: load them so the first suite opened has
      // its previous run as a baseline.
      if (ws) void get().loadTestRuns(ws.workspace.id);
      if (ws) void get().loadKnownIssues(ws.workspace.id);
      if (ws && resolved.active && resolved.historyTabs[resolved.active]) {
        void get().loadHistorySnapshot(resolved.active);
      }
      if (ws && (!saved || resolved.trimmed) && resolved.tabs.length) {
        get().persistTabs();
      }
      void get().refreshGit();
      if (inNativeTauri() && !updateTimer) {
        updateTimer = setInterval(
          () => void get().checkUpdate(false),
          UPDATE_INTERVAL_MS,
        );
        void get().checkUpdate(false);
      }
      // First launch after an update: show what changed. A release the user has
      // already seen never opens itself again.
      if (__APP_VERSION__ !== config.updates.lastSeenVersion) {
        void get().openChangelog(__APP_VERSION__, true);
        try {
          await api.patchConfig({ updates: { lastSeenVersion: __APP_VERSION__ } });
          set((state) => ({
            config: {
              ...state.config,
              updates: { ...state.config.updates, lastSeenVersion: __APP_VERSION__ },
            },
          }));
        } catch (error) {
          // Losing the marker only means the panel shows once more next time.
          console.warn('[yame] could not record the seen version', error);
        }
      }
    } catch (error) {
      set({ ready: true, bootError: String(error) });
    }
    // Installed once per process: the download stream reports here regardless
    // of which view started the download.
    if (inNativeTauri() && !updateProgressListening) {
      updateProgressListening = true;
      void (async () => {
        try {
          const { listen } = await import('@tauri-apps/api/event');
          await listen<UpdateProgress>('yame://update-progress', (event) => {
            useApp.getState().trackUpdateProgress(event.payload);
          });
        } catch (error) {
          console.warn('[yame] update progress listener unavailable', error);
        }
      })();
    }
  },

  patchConfig(patch) {
    const previous = get().config;
    const next = mergeDeep(previous, patch);
    set({ config: next });
    if (JSON.stringify(previous.theme) !== JSON.stringify(next.theme)) {
      applyTheme(next.theme);
    }
    if (previous.language !== next.language) {
      applyLanguage(next.language);
    }
    if (previous.appIcon !== next.appIcon) {
      void api.setAppIcon(next.appIcon).catch((error) => {
        get().toast('error', t('toast.saveSettings', { error: String(error) }));
      });
    }
    queueConfigPersist(get);
  },

  setTheme(theme) {
    get().patchConfig({ theme });
  },

  toggleTheme() {
    get().setTheme({ mode: nextThemeMode(get().config.theme.mode) });
  },

  persistTabs() {
    const { data, tabs, activeTabId, previewTabId } = get();
    if (!data) return;
    get().patchConfig({
      ui: {
        tabs: {
          [data.workspace.id]: { open: tabs, active: activeTabId, preview: previewTabId },
        },
      },
    });
  },

  async switchWorkspace(id) {
    if (get().data?.workspace.id === id) return;
    // Any compare read still in flight belongs to the workspace being left.
    compareSequence += 1;
    // Abandon a live batch so its loop stops writing into the new workspace.
    if (get().batchRun?.status === 'running') get().stopBatchRun();
    await get().flushSaves();
    try {
      await api.setActiveWorkspace(id);
      const data = normalizeWorkspaceAuth(await api.loadWorkspace(id));
      const saved = get().config.ui.tabs[id];
      const resolved = resolveWorkspaceTabs(data, saved);
      set((state) => ({
        data,
        tabs: resolved.tabs,
        activeTabId: resolved.active,
        previewTabId: resolved.preview,
        historyTabs: resolved.historyTabs,
        recentlyClosed: [],
        snapshotRequests: {},
        snapshotCompare: null,
        responses: {},
        tempVariables: [],
        responseCollapsed: {},
        responseGranted: {},
        hookRuns: {},
        assertionRuns: {},
        flowRuns: {},
        // The batch belongs to the workspace that started it.
        batchRun: null,
        testRuns: [],
        knownIssues: [],
        disabledFlowIds: [],
        sending: {},
        dirty: {},
        saving: {},
        workspaces: state.workspaces.map((w) => (w.id === data.workspace.id ? data.workspace : w)),
        config: { ...state.config, activeWorkspaceId: id },
        searchQuery: '',
        versionOpen: false,
        versionFilter: null,
        versionChanges: [],
        versionFindings: [],
        versionSnapshots: [],
        versionRemote: null,
        versionDetail: null,
        // Scope ids and case ids belong to the workspace being left.
        testScopeId: null,
        testCaseId: null,
      }));
      indexBodySizes(data.tree);
      // Runs are per workspace, so the list above was cleared: read the new one.
      void get().loadTestRuns(data.workspace.id);
      void get().loadKnownIssues(data.workspace.id);
      if (resolved.active && resolved.historyTabs[resolved.active]) {
        void get().loadHistorySnapshot(resolved.active);
      }
      if ((!saved || resolved.trimmed) && resolved.tabs.length) get().persistTabs();
      void get().refreshGit();
    } catch (error) {
      get().toast('error', t('toast.switchWorkspace', { error: String(error) }));
    }
  },

  async moveWorkspace(id, index) {
    try {
      await api.moveWorkspace(id, index);
      set((state) => {
        const from = state.workspaces.findIndex((workspace) => workspace.id === id);
        if (from < 0) return state;
        const workspaces = [...state.workspaces];
        const [moved] = workspaces.splice(from, 1);
        workspaces.splice(Math.max(0, Math.min(index, workspaces.length)), 0, moved);
        return { workspaces };
      });
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.move', { error: String(error) }));
    }
  },

  async createWorkspace(name) {
    try {
      const meta = await api.createWorkspace(name);
      set((state) => ({ workspaces: [...state.workspaces, meta] }));
      await get().switchWorkspace(meta.id);
      get().toast('success', t('toast.workspaceCreated', { name: meta.name }));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.createWorkspace', { error: String(error) }));
    }
  },

  async renameWorkspace(id, name) {
    try {
      const meta = await api.renameWorkspace(id, name);
      set((state) => ({
        workspaces: state.workspaces.map((w) => (w.id === id ? meta : w)),
        data: state.data && state.data.workspace.id === id
          ? {
              ...state.data,
              workspace: { ...state.data.workspace, name: meta.name, slug: meta.slug },
              dataDir: state.root ? `${state.root}/workspaces/${meta.slug}` : state.data.dataDir,
            }
          : state.data,
      }));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.renameWorkspace', { error: String(error) }));
    }
  },

  // Appearance never moves the directory, so `slug` and `dataDir` stay as they
  // are; only the two fields the rail and header draw change.
  async updateWorkspaceAppearance(id, patch) {
    try {
      const meta = await api.updateWorkspaceStyle(id, patch.mark, patch.color);
      set((state) => ({
        workspaces: state.workspaces.map((w) => (w.id === id ? meta : w)),
        data: state.data && state.data.workspace.id === id
          ? { ...state.data, workspace: { ...state.data.workspace, ...meta } }
          : state.data,
      }));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.workspaceAppearance', { error: String(error) }));
    }
  },

  async deleteWorkspace(id) {
    try {
      await api.deleteWorkspace(id);
      const activeId = get().data?.workspace.id;
      const remaining = get().workspaces.filter((w) => w.id !== id);
      set({ workspaces: remaining });
      if (activeId === id) {
        if (remaining[0]) await get().switchWorkspace(remaining[0].id);
        else
          set({
            data: null,
            tabs: [],
            activeTabId: null,
            previewTabId: null,
            historyTabs: {},
            recentlyClosed: [],
            snapshotRequests: {},
            responses: {},
            tempVariables: [],
            responseCollapsed: {},
            responseGranted: {},
            hookRuns: {},
            assertionRuns: {},
            flowRuns: {},
            sending: {},
          });
      }
      get().toast('success', t('toast.workspaceDeleted'));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.deleteWorkspace', { error: String(error) }));
    }
  },

  async reloadWorkspace(autoOpen = false) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return;
    try {
      const data = normalizeWorkspaceAuth(await api.loadWorkspace(workspaceId));
      const ids = allRequestIds(data.tree);
      const historyTabs = { ...get().historyTabs };
      for (const entry of data.history) {
        if (historyTabs[entry.id]) historyTabs[entry.id] = entry;
      }
      let tabs = get().tabs.filter((id) => ids.has(id) || Boolean(historyTabs[id]));
      let active = get().activeTabId;
      const previewTabId = get().previewTabId;
      const preview =
        previewTabId && tabs.includes(previewTabId) && ids.has(previewTabId)
          ? previewTabId
          : null;
      if (active && !tabs.includes(active)) active = tabs[0] ?? null;
      if (autoOpen && !tabs.length) {
        const first = firstRequest(data.tree);
        if (first) {
          tabs = [first.id];
          active = first.id;
        }
      }
      // The tree just became the disk copy, so every pending edit is gone.
      // Leaving `dirty` set would make flushSaves write those stale edits back
      // over what was just loaded — and the baseline is fresh, so nothing stops it.
      for (const id of Object.keys(get().dirty)) cancelRequestSave(id);
      // A concurrently active environment switch means temp variables belong
      // to the environment this workspace just left.
      const envChanged =
        get().data?.workspace.activeEnvironmentId !== data.workspace.activeEnvironmentId;
      set((state) => ({
        data,
        tabs,
        activeTabId: active,
        previewTabId: preview,
        historyTabs,
        dirty: {},
        saving: {},
        tempVariables: envChanged ? [] : state.tempVariables,
        workspaces: state.workspaces.map((w) =>
          w.id === data.workspace.id ? data.workspace : w,
        ),
      }));
      indexBodySizes(data.tree);
      get().persistTabs();
      void get().refreshGit();
    } catch (error) {
      get().toast('error', t('toast.loadWorkspace', { error: String(error) }));
    }
  },

  async applyExternalChange() {
    try {
      const boot = await api.bootstrap();
      if (!sameJson(boot.workspaces, get().workspaces)) {
        set({ workspaces: boot.workspaces });
      }
      const state = get();
      const activeId =
        boot.activeWorkspace?.workspace.id ?? boot.config.activeWorkspaceId;
      if (activeId && activeId !== state.data?.workspace.id) {
        // switchWorkspace flushes local request edits before loading.
        await get().switchWorkspace(activeId);
        return;
      }
      // The environment panel keeps its own draft: merging the disk copy in
      // here would replace that draft and the baselines behind it, so an
      // external edit must reach its save prompt instead.
      const editingEnvironment =
        state.overlays.workspaceSettings &&
        state.overlays.workspaceSettingsSection === 'environments';
      if (editingEnvironment) return;
      const data = state.data;
      if (!data || !boot.activeWorkspace) return;
      const next = normalizeWorkspaceAuth(boot.activeWorkspace);
      // A request the user is still typing in (or saving) keeps the local copy;
      // everything else follows the disk. The merge keeps unchanged nodes as
      // they are, so nothing the user is looking at is replaced.
      const keep = new Set(
        [...Object.keys(state.dirty), ...Object.keys(state.saving)].filter(
          (id) => state.dirty[id] || state.saving[id],
        ),
      );
      const tree = mergeTree(data.tree, next.tree, keep);
      const nodeIds = allNodeIds(next.tree);
      const requestIds = allRequestIds(next.tree);
      const historyTabs = { ...state.historyTabs };
      for (const entry of next.history) {
        if (historyTabs[entry.id]) historyTabs[entry.id] = entry;
      }
      const tabs = state.tabs.filter((id) => nodeIds.has(id) || Boolean(historyTabs[id]));
      let active = state.activeTabId;
      if (active && !tabs.includes(active)) active = tabs[0] ?? null;
      const preview =
        state.previewTabId &&
        tabs.includes(state.previewTabId) &&
        requestIds.has(state.previewTabId)
          ? state.previewTabId
          : null;
      const unchanged =
        tree === data.tree &&
        sameJson(next.workspace, data.workspace) &&
        sameJson(next.environments, data.environments) &&
        sameJson(next.history, data.history) &&
        sameJson(next.hooks, data.hooks) &&
        next.dataDir === data.dataDir &&
        sameJson(tabs, state.tabs) &&
        active === state.activeTabId &&
        preview === state.previewTabId &&
        sameJson(historyTabs, state.historyTabs);
      if (unchanged) return;
      set({
        data: { ...next, tree },
        tabs,
        activeTabId: active,
        previewTabId: preview,
        historyTabs,
      });
      indexBodySizes(tree);
      if (
        !sameJson(tabs, state.tabs) ||
        active !== state.activeTabId ||
        preview !== state.previewTabId
      ) {
        get().persistTabs();
      }
      void get().refreshGit();
    } catch (error) {
      get().toast('error', t('toast.loadWorkspace', { error: String(error) }));
    }
  },

  async createNode(parentId, type, name) {
    const data = get().data;
    if (!data) return null;
    const fallback =
      type === 'folder'
        ? t('new.folder')
        : type === 'flow'
          ? t('new.flow')
          : t('new.request');
    try {
      const node = await api.createNode({
        workspaceId: data.workspace.id,
        parentId,
        type,
        name: name?.trim() || fallback,
      });
      await get().reloadWorkspace();
      if (parentId) get().patchConfig({ ui: { lastFolderId: parentId } });
      if (node.type === 'request' || node.type === 'flow') get().openRequest(node.id, true);
      queueGitRefresh(get);
      return node;
    } catch (error) {
      get().toast(
        'error',
        t('toast.createNode', {
          type:
            type === 'folder'
              ? t('common.folder')
              : type === 'flow'
                ? t('common.flow')
                : t('common.request'),
          error: String(error),
        }),
      );
      return null;
    }
  },

  async renameNode(id, name) {
    const data = get().data;
    if (!data || !name.trim()) return;
    try {
      await api.renameNode(data.workspace.id, id, name.trim());
      await get().reloadWorkspace();
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.rename', { error: String(error) }));
    }
  },

  async deleteNode(id) {
    const data = get().data;
    if (!data) return;
    const node = findNode(data.tree, id);
    if (!node) return;
    const affected = collectRequestIds(node).filter((requestId) =>
      get().tabs.includes(requestId),
    );
    try {
      await api.deleteNode(data.workspace.id, id);
      for (const requestId of affected) get().closeTab(requestId);
      await get().reloadWorkspace();
      const lastFolder = get().config.ui.lastFolderId;
      if (lastFolder && !findNode(get().data?.tree ?? [], lastFolder)) {
        get().patchConfig({ ui: { lastFolderId: null } });
      }
      get().toast('success', t('toast.deleteNode', { name: node.name }));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.delete', { error: String(error) }));
    }
  },

  async moveNode(nodeId, parentId, index) {
    const data = get().data;
    if (!data) return;
    try {
      await api.moveNode({
        workspaceId: data.workspace.id,
        nodeId,
        parentId,
        index,
      });
      await get().reloadWorkspace();
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.move', { error: String(error) }));
    }
  },

  async duplicateNode(id) {
    const data = get().data;
    if (!data) return;
    const source = findNode(data.tree, id);
    if (!source || source.type === 'folder') return;
    const parent = findNode(data.tree, findParentId(data.tree, id));
    const siblings = parent && isContainer(parent) ? parent.children : [];
    const taken = new Set(siblings.map((node) => node.name));
    let name = t('tree.copyName', { name: source.name });
    for (let n = 2; taken.has(name); n += 1) {
      name = t('tree.copyNameNumbered', { name: source.name, n });
    }
    const isFlow = source.type === 'flow';
    try {
      await get().flushSaves();
      const copy = isFlow
        ? await api.duplicateFlow(data.workspace.id, id, name)
        : await api.duplicateRequest(data.workspace.id, id, name);
      await get().reloadWorkspace();
      if (copy.type !== 'folder') get().openRequest(copy.id, true);
      queueGitRefresh(get);
      get().toast(
        'success',
        t(isFlow ? 'toast.flowDuplicated' : 'toast.requestDuplicated', {
          source: source.name,
          name: copy.name,
        }),
      );
    } catch (error) {
      get().toast(
        'error',
        t(isFlow ? 'toast.duplicateFlow' : 'toast.duplicateRequest', {
          error: String(error),
        }),
      );
    }
  },

  togglePinnedNode(id) {
    const data = get().data;
    if (!data) return;
    const wsId = data.workspace.id;
    const current = get().config.ui.pinnedNodeIds?.[wsId] ?? [];
    const next = current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id];
    get().patchConfig({ ui: { pinnedNodeIds: { [wsId]: next } } });
  },

  setPinnedCollapsed(collapsed) {
    get().patchConfig({ ui: { pinnedCollapsed: collapsed } });
  },

  updateRequest(id, patch) {
    if (!get().data) return;
    set((state) => {
      if (!state.data) return state;
      return {
        data: {
          ...state.data,
          tree: updateNodeInTree(state.data.tree, id, (node) =>
            node.type === 'request'
              ? ({ ...node, ...patch } as RequestNode)
              : node,
          ),
        },
        dirty: { ...state.dirty, [id]: true },
      };
    });
    // Editing a preview means the user wants to keep it; don't let the next
    // single click replace the tab and lose sight of their edits.
    if (get().previewTabId === id) get().promoteTab(id);
      editVersions.set(id, (editVersions.get(id) ?? 0) + 1);
    if (patch.body) bodySizes.set(id, patch.body.raw?.length ?? 0);
    // Very large bodies are expensive to serialise and write; save them less
    // aggressively while the user keeps typing.
    scheduleRequestSave(get, id, (bodySizes.get(id) ?? 0) > 500_000 ? 2_000 : 600);
  },

  async saveRequestNow(id) {
    // The user is already looking at the conflict dialog; a second autosave
    // would stack another one on top of it.
    if (conflictedRequests.has(id)) return;
    const saved = await saveRequest(id, false);
    if (saved?.conflict) await resolveRequestConflict(get, id);
  },

  async flushSaves() {
    for (const [id, timer] of saveTimers) {
      clearTimeout(timer);
      saveTimers.delete(id);
    }
    const tree = get().data?.tree ?? [];
    const ids = Object.keys(get().dirty).filter(
      (id) => get().dirty[id] && findRequest(tree, id),
    );
    // Requests the user is already deciding about would queue a second prompt
    // for the same answer; the decision itself retries or drops them.
    await Promise.all(
      ids
        .filter((id) => !conflictedRequests.has(id))
        .map((id) => get().saveRequestNow(id)),
    );
  },

  openRequest(id, pinned = false) {
    const state = get();
    if (!state.data) return;
    const node = findNode(state.data.tree, id);
    if (!node || node.type === 'folder') return;
    const isOpen = state.tabs.includes(id);
    // Opening the current preview a second time keeps it for good.
    if (isOpen && state.previewTabId === id) {
      get().promoteTab(id);
      return;
    }
    if (isOpen || pinned || node.type === 'flow') {
      set((current) => ({
        tabs: current.tabs.includes(id) ? current.tabs : [...current.tabs, id],
        activeTabId: id,
      }));
    } else if (state.previewTabId && state.tabs.includes(state.previewTabId)) {
      // Reuse the preview slot so browsing never grows the tab row.
      set((current) => ({
        tabs: current.tabs.map((tabId) => (tabId === current.previewTabId ? id : tabId)),
        previewTabId: id,
        activeTabId: id,
      }));
    } else {
      set((current) => ({
        tabs: [...current.tabs, id],
        previewTabId: id,
        activeTabId: id,
      }));
    }
    get().persistTabs();
  },

  promoteTab(id) {
    const state = get();
    if (!state.tabs.includes(id)) return;
    set({
      activeTabId: id,
      previewTabId: state.previewTabId === id ? null : state.previewTabId,
    });
    if (state.historyTabs[id]) void get().loadHistorySnapshot(id);
    get().persistTabs();
  },

  closeTab(id) {
    const { tabs, activeTabId, previewTabId, historyTabs, data } = get();
    const index = tabs.indexOf(id);
    if (index < 0) return;
    const node = data ? findNode(data.tree, id) : null;
    // History snapshots are read-only copies, not tabs worth reopening.
    const remember = Boolean(node && node.type !== 'folder' && !historyTabs[id]);
    const next = tabs.filter((tabId) => tabId !== id);
    let active = activeTabId;
    if (active === id) active = next[Math.min(index, next.length - 1)] ?? null;
    set((current) => {
      const responses = { ...current.responses };
      const hookRuns = { ...current.hookRuns };
      const assertionRuns = { ...current.assertionRuns };
      const sending = { ...current.sending };
      const historyTabs = { ...current.historyTabs };
      const snapshotRequests = { ...current.snapshotRequests };
      const flowRuns = { ...current.flowRuns };
      delete responses[id];
      delete hookRuns[id];
      delete assertionRuns[id];
      delete sending[id];
      delete historyTabs[id];
      delete snapshotRequests[id];
      delete flowRuns[id];
      return {
        tabs: next,
        activeTabId: active,
        previewTabId: previewTabId === id ? null : previewTabId,
        responses,
        hookRuns,
        assertionRuns,
        sending,
        historyTabs,
        snapshotRequests,
        flowRuns,
        recentlyClosed: remember
          ? rememberClosedTab(current.recentlyClosed, { id, index })
          : current.recentlyClosed,
        responseCollapsed: withoutKey(current.responseCollapsed, id),
        responseGranted: withoutKey(current.responseGranted, id),
      };
    });
    get().persistTabs();
  },

  reopenClosedTab() {
    const data = get().data;
    if (!data) return;
    const { stack, entry } = takeReopenableTab(
      get().recentlyClosed,
      (id) => {
        const node = findNode(data.tree, id);
        return Boolean(node && node.type !== 'folder');
      },
    );
    set({ recentlyClosed: stack });
    if (!entry) return;
    const tabs = get().tabs;
    if (tabs.includes(entry.id)) {
      get().setActiveTab(entry.id);
      return;
    }
    const next = [...tabs];
    next.splice(Math.min(entry.index, next.length), 0, entry.id);
    set({ tabs: next, activeTabId: entry.id });
    get().persistTabs();
  },

  closeOtherTabs(id) {
    const { tabs, activeTabId, previewTabId } = get();
    if (!tabs.includes(id)) return;
    if (tabs.length === 1 && activeTabId === id) return;
    set((current) => {
      const keep = new Set([id]);
      const drop = <T,>(record: Record<string, T>) =>
        Object.fromEntries(Object.entries(record).filter(([key]) => keep.has(key)));
      return {
        tabs: [id],
        activeTabId: id,
        previewTabId: previewTabId === id ? previewTabId : null,
        responses: drop(current.responses),
        hookRuns: drop(current.hookRuns),
        assertionRuns: drop(current.assertionRuns),
        sending: drop(current.sending),
        historyTabs: drop(current.historyTabs),
        snapshotRequests: drop(current.snapshotRequests),
        flowRuns: drop(current.flowRuns),
        responseCollapsed: drop(current.responseCollapsed),
        responseGranted: drop(current.responseGranted),
      };
    });
    get().persistTabs();
  },

  closeAllTabs() {
    if (!get().tabs.length) return;
    set({
      tabs: [],
      activeTabId: null,
      previewTabId: null,
      responses: {},
      responseCollapsed: {},
      responseGranted: {},
      hookRuns: {},
      assertionRuns: {},
      sending: {},
      historyTabs: {},
      snapshotRequests: {},
      flowRuns: {},
    });
    get().persistTabs();
  },

  setActiveTab(id) {
    if (!get().tabs.includes(id)) return;
    set({ activeTabId: id });
    if (get().historyTabs[id]) void get().loadHistorySnapshot(id);
    get().persistTabs();
  },

  reorderTabs(ids) {
    const known = new Set(get().tabs);
    if (ids.length !== get().tabs.length || !ids.every((id) => known.has(id))) return;
    set({ tabs: ids });
    get().persistTabs();
  },

  async newRequest(patch, parentIdArg) {
    const data = get().data;
    if (!data) return null;
    let parentId = parentIdArg ?? get().config.ui.lastFolderId;
    const parent = parentId ? findNode(data.tree, parentId) : null;
    if (!parent || !isContainer(parent)) {
      parentId = rootFolders(data.tree)[0]?.id ?? null;
    }
    if (!parentId) {
      const folder = await get().createNode(null, 'folder', t('new.myFolder'));
      parentId = folder?.id ?? null;
    }
    if (!parentId) return null;
    // A request created into an explicitly chosen folder must not stay hidden
    // behind that folder's "hide cases" view.
    if (typeof parentIdArg === 'string' && parentId === parentIdArg) {
      const flagged = get().config.ui.hiddenCaseFolderIds?.[data.workspace.id] ?? [];
      if (flagged.length > 0) {
        const path = new Set<string>();
        for (let id: string | null = parentId; id; id = findParentId(data.tree, id)) path.add(id);
        const next = flagged.filter((id) => !path.has(id));
        if (next.length !== flagged.length) {
          get().patchConfig({ ui: { hiddenCaseFolderIds: { [data.workspace.id]: next } } });
        }
      }
    }
    const node = await get().createNode(parentId, 'request', t('new.request'));
    if (node && patch) get().updateRequest(node.id, patch);
    return node;
  },

  async sendRequest(id) {
    const state = get();
    const data = state.data;
    if (!data) return;
    const request = findRequest(data.tree, id);
    if (!request || state.sending[id]) return;
    if (state.previewTabId === id) get().promoteTab(id);
    // Sending commits to the request on screen: write it now instead of
    // waiting for the autosave timer.
    if (state.dirty[id]) void get().saveRequestNow(id);
    const environment = activeEnvironmentOf(state);
    const workspaceId = data.workspace.id;
    const lifecycleStart = performance.now();
    cancelledSends.delete(id);

    // Captured before the hooks run: this is the request exactly as the user
    // left it, which is what the staleness marker measures against (F6).
    const sentSignature = requestSignatureOf(request);

    set((current) => ({
      sending: { ...current.sending, [id]: true },
      responses: {
        ...current.responses,
        [id]: { status: 'loading', startedAt: Date.now(), sentSignature },
      },
      // Sending unfolds: the skeleton is the thing the user is waiting for.
      // This is the single height change of the whole send → response cycle,
      // and it lands on the same frame the loading state appears.
      responseCollapsed: collapseMap(current.responseCollapsed, id, false),
      hookRuns: { ...current.hookRuns, [id]: [] },
      assertionRuns: { ...current.assertionRuns, [id]: [] },
    }));

    let sentInput: SendRequestInput | undefined;
    let runs: HookRun[] = [];
    let assertionRuns: AssertionRun[] = [];

    const failureResponse = (message: string, finalUrl: string): HttpResponse =>
      makeFailureResponse(id, finalUrl, message);
    const cancelResponse = (finalUrl: string): HttpResponse => ({
      ...failureResponse('', finalUrl),
      error: { kind: 'cancelled', message: t('response.cancelledBody') },
    });

    const finishWith = (
      status: ResponseState['status'],
      response?: HttpResponse,
    ) => {
      // The grant: a tab that has answered once keeps a full panel until the
      // user folds it. Folding is never automatic, so reading a body is safe.
      const granted = status === 'success' || status === 'error' || status === 'cancelled';
      set((current) => ({
        sending: { ...current.sending, [id]: false },
        responses: {
          ...current.responses,
          [id]: { status, response, sentRequest: sentInput, sentSignature },
        },
        // Written in the same commit as the response, so the panel leaves the
        // bar on the very frame the body lands.
        responseGranted: granted ? { ...current.responseGranted, [id]: true } : current.responseGranted,
        hookRuns: { ...current.hookRuns, [id]: [...runs] },
        assertionRuns: { ...current.assertionRuns, [id]: [...assertionRuns] },
      }));
    };

    // Single-request hook writes land in the memory-only temp variable layer;
    // the environment files only change when the user saves a row to the env.
    const persistWrites = async (updates: EnvironmentVariableUpdate[]) => {
      if (!updates.length) return;
      set((current) => {
        let next = [...current.tempVariables];
        for (const update of updates) {
          if (update.remove) {
            next = next.filter((item) => item.key !== update.key);
            continue;
          }
          const row: TempVariable = {
            key: update.key,
            value: update.value,
            secret: update.secret,
            saved: false,
          };
          const index = next.findIndex((item) => item.key === update.key);
          if (index >= 0) next[index] = row;
          else next.push(row);
        }
        return { tempVariables: next };
      });
    };

    const runtime: HookRuntime = {
      workspaceId,
      environment,
      defaults: state.config.request,
      allRequests: walkRequests(data.tree).map((item) => item.request),
      variables: environmentVariables(environment),
      secretKeys: secretVariableKeys(environment),
      persist: persistWrites,
    };
    for (const item of state.tempVariables) {
      runtime.variables.set(item.key, item.value);
      if (item.secret) runtime.secretKeys.add(item.key);
      else runtime.secretKeys.delete(item.key);
    }

    const outcome = await runRequestWithHooks({
      request,
      runtime,
      globalHooks: data.hooks ?? [],
      defaults: state.config.request,
      workspaceId,
      requestName: request.name,
      transportId: id,
      lifecycleStart,
      isCancelled: () => cancelledSends.has(id),
      onRuns: (next) => {
        runs = next;
        set((current) => ({
          hookRuns: { ...current.hookRuns, [id]: next },
        }));
      },
    });
    runs = outcome.runs;
    sentInput = outcome.sentInput;
    assertionRuns = outcome.assertions;

    if (outcome.cancelled && !outcome.response) {
      cancelledSends.delete(id);
      finishWith('cancelled', cancelResponse(outcome.draft.url));
      return;
    }
    if (outcome.aborted) {
      cancelledSends.delete(id);
      if (outcome.aborted.hook) {
        get().toast(
          'error',
          t('hooks.aborted', {
            name: outcome.aborted.hook.name,
            error: outcome.aborted.message,
          }),
        );
      } else {
        get().toast('error', outcome.aborted.message);
      }
      const failure = failureResponse(outcome.aborted.message, outcome.draft.url);
      if (outcome.aborted.oauth) failure.oauthAction = 'get-token';
      finishWith('error', failure);
      return;
    }
    if (outcome.missing.length) {
      get().toast(
        'info',
        t('toast.unresolvedVariables', {
          count: outcome.missing.length,
          names: outcome.missing.join(', '),
        }),
      );
    }
    if (outcome.postError) {
      get().toast(
        'error',
        t('hooks.postFailed', {
          name: outcome.postError.hook.name,
          error: outcome.postError.message,
        }),
      );
    }

    const response = outcome.response ?? failureResponse('', outcome.draft.url);
    const interrupted = outcome.cancelled || response.error?.kind === 'cancelled';
    const userCancelled = cancelledSends.delete(id);
    const status = interrupted || userCancelled
      ? 'cancelled'
      : response.error
        ? 'error'
        : 'success';
    finishWith(status, response);

    if (!interrupted && !userCancelled) {
      let entry: HistoryEntry | null = outcome.history ?? null;
      if (!entry && sentInput) {
        const input = sentInput;
        try {
          entry = await api.addHistory(workspaceId, {
            method: input.method,
            url: outcome.finalUrl,
            status: response.status || null,
            timeMs: response.timeMs || null,
            size: response.size || null,
            requestId: id,
            requestName: request.name,
            error: response.error?.message ?? null,
            environmentName: environment?.name ?? null,
          });
        } catch (error) {
          get().toast('error', t('toast.historySave', { error: String(error) }));
        }
      }
      if (entry && get().data?.workspace.id === workspaceId) {
        const saved = entry;
        set((current) =>
          current.data
            ? {
                data: {
                  ...current.data,
                  history: [saved, ...current.data.history].slice(
                    0,
                    Math.max(1, Math.min(1000, current.config.history.limit)),
                  ),
                },
              }
            : current,
        );
        queueGitRefresh(get);
      }
    }
  },

  async updateFlow(id, patch) {
    const data = get().data;
    if (!data) return;
    const current = findFlow(data.tree, id);
    if (!current) return;
    set((state) =>
      state.data
        ? {
            data: {
              ...state.data,
              tree: updateNodeInTree(state.data.tree, id, (node) =>
                node.type === 'flow' ? ({ ...node, ...patch } as FlowNode) : node,
              ),
            },
          }
        : state,
    );
    try {
      const saved = await api.updateFlow(data.workspace.id, id, patch);
      set((state) =>
        state.data
          ? {
              data: {
                ...state.data,
                tree: updateNodeInTree(state.data.tree, id, () => saved),
              },
            }
          : state,
      );
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.saveFlow', { error: String(error) }));
      await get().reloadWorkspace();
    }
  },

  async runFlow(id, mode = 'stop', fromIndex = 0, remember = true) {
    const state = get();
    const data = state.data;
    if (!data) return;
    const flow = findFlow(data.tree, id);
    if (!flow || state.flowRuns[id]?.status === 'running') return;
    // Running a flow sends its requests: save pending edits now.
    void get().flushSaves();
    cancelledFlows.delete(id);
    const environment = activeEnvironmentOf(state);
    const startedAt = Date.now();
    set((current) => ({
      flowRuns: {
        ...current.flowRuns,
        [id]: {
          status: 'running',
          runMode: mode,
          steps: flow.steps.map((step, index) => ({
            requestId: step.requestId,
            requestName: findRequest(data.tree, step.requestId)?.name ?? step.requestId,
            status: index < fromIndex ? 'skipped' : 'idle',
            sentRequest: null,
            response: null,
            hooks: [],
            assertions: [],
            durationMs: 0,
            error:
              index < fromIndex
                ? t('flow.skippedBeforeStart', { index: fromIndex + 1 })
                : undefined,
          })),
          variables: {},
          secretKeys: [],
          secretValues: [],
          startedAt,
        },
      },
    }));
    try {
      const result = await executeFlow({
        flow,
        data,
        environment,
        defaults: state.config.request,
        workspaceId: data.workspace.id,
        runMode: mode,
        fromIndex,
        onUpdate: (run) =>
          set((current) => ({
            flowRuns: { ...current.flowRuns, [id]: { ...run, startedAt } },
          })),
        isCancelled: () => cancelledFlows.has(id),
      });
      cancelledFlows.delete(id);
      const finishedAt = Date.now();
      set((current) => ({
        flowRuns: {
          ...current.flowRuns,
          [id]: { ...result, startedAt, finishedAt },
        },
      }));
      if (remember) rememberFlowRun(get, id, startedAt, finishedAt);
    } catch (error) {
      cancelledFlows.delete(id);
      const message = error instanceof Error ? error.message : String(error);
      get().toast('error', t('toast.runFlow', { error: message }));
      set((current) => ({
        flowRuns: {
          ...current.flowRuns,
          [id]: { ...current.flowRuns[id], status: 'failed' },
        },
      }));
    }
  },

  stopFlow(id) {
    if (get().flowRuns[id]?.status !== 'running') return;
    cancelledFlows.add(id);
  },

  async runFolderFlows(containerId, mode, only) {
    const state = get();
    const container = state.data ? findContainer(state.data.tree, containerId) : null;
    // One batch at a time: a second request never replaces a live run.
    if (!container || state.batchRun?.status === 'running') return;
    const disabled = new Set(state.disabledFlowIds);
    // A flow switched off in the case library sits this run out; `only` narrows
    // the batch further (a retry of one root cause, or of the failed flows).
    const flows = walkFlows(container.children).filter(
      ({ flow }) => !disabled.has(flow.id) && (!only || only.includes(flow.id)),
    );
    if (!flows.length) return;
    const containerName = container.name;
    const runId = crypto.randomUUID();
    const token = ++batchRunToken;
    batchStoppedFlowId = null;
    const fresh = () => token === batchRunToken;

    const items: BatchRunItem[] = flows.map(({ flow, path }) => ({
      flowId: flow.id,
      name: flow.name,
      path: [containerName, ...path].join(' / '),
      status: 'pending',
    }));
    set({
      batchRun: {
        id: runId,
        containerId,
        containerName,
        mode,
        status: 'running',
        items,
        startedAt: Date.now(),
      },
    });

    const patchItem = (index: number, patch: Partial<BatchRunItem>) => {
      if (!fresh()) return;
      set((current) =>
        current.batchRun?.id === runId
          ? {
              batchRun: {
                ...current.batchRun,
                items: current.batchRun.items.map((item, itemIndex) =>
                  itemIndex === index ? { ...item, ...patch } : item,
                ),
              },
            }
          : current,
      );
    };

    const skipRest = (from: number) => {
      if (!fresh()) return;
      set((current) =>
        current.batchRun?.id === runId
          ? {
              batchRun: {
                ...current.batchRun,
                items: current.batchRun.items.map((item, itemIndex) =>
                  itemIndex >= from && item.status === 'pending'
                    ? { ...item, status: 'skipped' }
                    : item,
                ),
              },
            }
          : current,
      );
    };

    for (let index = 0; index < items.length; index += 1) {
      if (!fresh()) return;
      const item = items[index];
      const startedAt = Date.now();
      patchItem(index, { status: 'running' });
      // runFlow reports its own failure through a toast; a rejected promise
      // must not abandon the rest of the batch.
      try {
        await get().runFlow(item.flowId, mode, 0, false);
      } catch {
        // Handled below through the flow run state.
      }
      if (!fresh()) {
        // Stopped while this flow was in flight: settle its row so the dock
        // never shows a run that is no longer happening.
        if (batchStoppedFlowId === item.flowId) {
          batchStoppedFlowId = null;
          set((current) =>
            current.batchRun?.id === runId
              ? {
                  batchRun: {
                    ...current.batchRun,
                    items: current.batchRun.items.map((entry) =>
                      entry.flowId === item.flowId && entry.status === 'running'
                        ? {
                            ...entry,
                            status: 'failed',
                            error: t('batch.cancelled'),
                            durationMs: Date.now() - startedAt,
                          }
                        : entry,
                    ),
                  },
                }
              : current,
          );
        }
        return;
      }
      if (!findFlow(get().data?.tree ?? [], item.flowId)) {
        patchItem(index, {
          status: 'failed',
          error: t('batch.flowMissing'),
          durationMs: Date.now() - startedAt,
        });
        if (mode === 'stop') {
          skipRest(index + 1);
          break;
        }
        continue;
      }
      const flowRun = get().flowRuns[item.flowId];
      if (cancelledFlows.has(item.flowId)) {
        // The flow itself was stopped before this batch got to read it.
        patchItem(index, {
          status: 'failed',
          error: t('batch.cancelled'),
          durationMs: Date.now() - startedAt,
        });
        if (mode === 'stop') {
          skipRest(index + 1);
          break;
        }
        continue;
      }
      if (flowRun?.status === 'running') {
        // runFlow no-ops when a flow is already running elsewhere; skip it
        // instead of stalling the whole batch on that row.
        patchItem(index, {
          status: 'failed',
          error: t('batch.alreadyRunning'),
          durationMs: Date.now() - startedAt,
        });
        if (mode === 'stop') {
          skipRest(index + 1);
          break;
        }
        continue;
      }
      if (flowRun?.status === 'failed') {
        const failedSteps = (flowRun.steps ?? []).filter(
          (step) => step.status === 'failed' || step.status === 'skipped',
        );
        patchItem(index, {
          status: 'failed',
          error: failedSteps.find((step) => step.error)?.error ?? t('batch.failedStep'),
          durationMs: Date.now() - startedAt,
        });
        if (mode === 'stop') {
          skipRest(index + 1);
          break;
        }
        continue;
      }
      patchItem(index, { status: 'ok', durationMs: Date.now() - startedAt });
    }

    if (!fresh()) return;
    const finishedAt = Date.now();
    set((current) =>
      current.batchRun?.id === runId
        ? { batchRun: { ...current.batchRun, status: 'done', finishedAt } }
        : current,
    );
    rememberRun(get, runId);
  },

  stopBatchRun() {
    const run = get().batchRun;
    if (!run || run.status !== 'running') return;
    batchRunToken += 1;
    const active = run.items.find((item) => item.status === 'running');
    batchStoppedFlowId = active?.flowId ?? null;
    if (active) get().stopFlow(active.flowId);
    // A stop names the row it interrupted, so that row is a cancellation even
    // though the flow itself reports it as a plain failure.
    const cancelledFlowId = active?.flowId ?? null;
    const finishedAt = Date.now();
    set({
      batchRun: {
        ...run,
        status: 'stopped',
        finishedAt,
        items: run.items.map((item) =>
          item.status === 'pending' ? { ...item, status: 'skipped' } : item,
        ),
      },
    });
    rememberRun(get, run.id, (item) =>
      item.flowId === cancelledFlowId ? 'cancelled' : undefined,
    );
  },

  dismissBatchRun() {
    if (get().batchRun?.status === 'running') return;
    set({ batchRun: null });
  },

  async loadTestRuns(workspaceId) {
    const id = workspaceId ?? get().data?.workspace.id;
    if (!id) {
      set({ testRuns: [] });
      return;
    }
    try {
      const runs = await api.listTestRuns(id);
      // A switch during the read makes this answer belong to the workspace we
      // already left; drop it instead of showing the wrong suite's history.
      if (get().data?.workspace.id !== id) return;
      setTestRuns(newestRuns(runs, TEST_RUN_HISTORY));
    } catch {
      // History is a convenience: a workspace whose records cannot be read
      // still opens, it just has no baseline to compare against.
      if (get().data?.workspace.id === id) setTestRuns([]);
    }
  },

  async clearTestRuns() {
    const workspaceId = get().data?.workspace.id;
    setTestRuns([]);
    if (!workspaceId) return;
    try {
      await api.clearTestRuns(workspaceId);
      get().toast('success', t('testMode.runsCleared'));
    } catch (error) {
      get().toast('error', t('toast.clearTestRuns', { error: String(error) }));
      // The files are still there, so show what the workspace remembers.
      void get().loadTestRuns(workspaceId);
    }
  },

  async loadKnownIssues(workspaceId) {
    const id = workspaceId ?? get().data?.workspace.id;
    if (!id) {
      set({ knownIssues: [] });
      return;
    }
    try {
      const issues = await api.listKnownIssues(id);
      if (get().data?.workspace.id !== id) return;
      set({ knownIssues: issues });
    } catch {
      // Same rule as the runs: a workspace whose known list cannot be read
      // still opens, it just shows every failure as new.
      if (get().data?.workspace.id === id) set({ knownIssues: [] });
    }
  },

  async markKnownIssue(issue) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return;
    const entry: KnownIssue = { ...issue, createdAt: Date.now() };
    try {
      const issues = await api.saveKnownIssue(workspaceId, entry);
      if (get().data?.workspace.id !== workspaceId) return;
      // No toast: marking a whole root cause marks every case in it, and the
      // card moving to the known section is the feedback.
      set({ knownIssues: issues });
    } catch (error) {
      get().toast('error', t('toast.saveKnownIssue', { error: String(error) }));
    }
  },

  async unmarkKnownIssue(issue) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return;
    try {
      const issues = await api.removeKnownIssue(workspaceId, issue);
      if (get().data?.workspace.id !== workspaceId) return;
      set({ knownIssues: issues });
    } catch (error) {
      get().toast('error', t('toast.removeKnownIssue', { error: String(error) }));
    }
  },

  setFlowEnabled(flowId, enabled) {
    set((current) => ({
      disabledFlowIds: enabled
        ? current.disabledFlowIds.filter((id) => id !== flowId)
        : [...new Set([...current.disabledFlowIds, flowId])],
    }));
  },

  cancelRequest(id) {
    if (!get().sending[id]) return;
    cancelledSends.add(id);
    api.cancelRequest(id).catch((error) => {
      get().toast('error', t('toast.cancelRequest', { error: String(error) }));
    });
  },

  clearResponse(id) {
    set((current) => {
      const responses = { ...current.responses };
      delete responses[id];
      const hookRuns = { ...current.hookRuns };
      delete hookRuns[id];
      const assertionRuns = { ...current.assertionRuns };
      delete assertionRuns[id];
      // Clearing is the user asking for their request space back, so the tab
      // folds down to the bar and stays granted: unfolding it later shows the
      // granted empty state, not a first-run panel.
      return {
        responses,
        hookRuns,
        assertionRuns,
        responseCollapsed: collapseMap(current.responseCollapsed, id),
      };
    });
  },

  setResponseCollapsed(id, collapsed) {
    set((current) => ({
      responseCollapsed: collapseMap(current.responseCollapsed, id, collapsed),
    }));
  },

  async saveEnvironment(env, force = false) {
    const data = get().data;
    if (!data) return { environment: null };
    const workspaceId = data.workspace.id;
    try {
      const saved = await api.saveEnvironment({ workspaceId, env }, force);
      const previous =
        get().data?.environments.find((item) => item.id === saved.id) ?? null;
      const before = secretVariableKeys(previous);
      const after = secretVariableKeys(saved);
      const secretsChanged =
        !previous ||
        before.size !== after.size ||
        [...after].some((key) => !before.has(key));
      // Update the one environment locally instead of rescanning the whole
      // workspace; autosave runs while the user edits variable values.
      set((state) => {
        if (!state.data || state.data.workspace.id !== workspaceId) return state;
        const exists = state.data.environments.some((item) => item.id === saved.id);
        const environments = exists
          ? state.data.environments.map((item) => (item.id === saved.id ? saved : item))
          : [...state.data.environments, saved];
        const activeEnvironmentId = env.makeActive
          ? saved.id
          : state.data.workspace.activeEnvironmentId;
        return {
          data: {
            ...state.data,
            environments,
            workspace: { ...state.data.workspace, activeEnvironmentId },
          },
          workspaces: state.workspaces.map((workspace) =>
            workspace.id === workspaceId
              ? { ...workspace, activeEnvironmentId }
              : workspace,
          ),
        };
      });
      // Secret flags propagate to other environments on save, so the local
      // update above is not enough when a flag changed.
      if (secretsChanged) await get().reloadWorkspace();
      queueGitRefresh(get);
      return { environment: saved };
    } catch (error) {
      // Another process rewrote the environment after this app read it. Ask
      // once, like requests do: reload the disk copy or force this whole draft
      // over it. While the prompt is open the caller's save promise stays
      // in flight, so the 600ms autosave cannot queue a second prompt.
      if (isWriteConflict(error)) {
        const keep = await get().askConfirm({
          title: t('conflict.environment.title', { name: env.name }),
          message: t('conflict.environment.message'),
          confirmLabel: t('conflict.keep'),
          cancelLabel: t('conflict.reload'),
        });
        if (!get().data) return { environment: null };
        if (keep) return get().saveEnvironment(env, true);
        await get().reloadWorkspace();
        const environment = env.id
          ? get().data?.environments.find((item) => item.id === env.id) ?? null
          : null;
        return { environment, reloaded: true };
      }
      get().toast('error', t('toast.saveEnvironment', { error: String(error) }));
      return { environment: null };
    }
  },

  async deleteEnvironment(envId) {
    const data = get().data;
    if (!data) return;
    const workspaceId = data.workspace.id;
    try {
      const activeEnvironmentId = await api.deleteEnvironment(workspaceId, envId);
      set((state) =>
        state.data && state.data.workspace.id === workspaceId
          ? {
              data: {
                ...state.data,
                environments: state.data.environments.filter((item) => item.id !== envId),
                workspace: { ...state.data.workspace, activeEnvironmentId },
              },
              tempVariables:
                activeEnvironmentId !== data.workspace.activeEnvironmentId
                  ? []
                  : state.tempVariables,
              workspaces: state.workspaces.map((workspace) =>
                workspace.id === workspaceId
                  ? { ...workspace, activeEnvironmentId }
                  : workspace,
              ),
            }
          : state,
      );
      get().toast('success', t('toast.environmentDeleted'));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.deleteEnvironment', { error: String(error) }));
    }
  },

  async setActiveEnvironment(envId) {
    const data = get().data;
    if (!data) return;
    try {
      await api.setActiveEnvironment(data.workspace.id, envId);
      const changed = data.workspace.activeEnvironmentId !== envId;
      set((state) => ({
        data: state.data
          ? {
              ...state.data,
              workspace: { ...state.data.workspace, activeEnvironmentId: envId },
            }
          : state.data,
        // Temp variables belong to the environment they were written against.
        tempVariables: changed ? [] : state.tempVariables,
        workspaces: state.workspaces.map((w) =>
          w.id === data.workspace.id ? { ...w, activeEnvironmentId: envId } : w,
        ),
      }));
    } catch (error) {
      get().toast('error', t('toast.activateEnvironment', { error: String(error) }));
    }
  },

  async saveTempVariable(key) {
    const state = get();
    const data = state.data;
    if (!data) return;
    const row = state.tempVariables.find((item) => item.key === key);
    if (!row) return;
    const environment = activeEnvironmentOf(state);
    const envId = environment?.id ?? data.workspace.activeEnvironmentId;
    if (!envId) {
      get().toast('error', t('hooks.noActiveEnvironment'));
      return;
    }
    try {
      await api.setEnvironmentVariables({
        workspaceId: data.workspace.id,
        envId,
        updates: [{ key: row.key, value: row.value, enabled: true, secret: row.secret }],
      });
      // Secret flags propagate to other environments, so reload them all.
      await get().reloadWorkspace();
      set((current) => ({
        tempVariables: current.tempVariables.map((item) =>
          item.key === key ? { ...item, saved: true } : item,
        ),
      }));
      get().toast('success', t('tempVars.savedToEnvironment', { name: key }));
    } catch (error) {
      get().toast('error', t('tempVars.saveFailed', { error: String(error) }));
    }
  },

  removeTempVariable(key) {
    set((state) => ({
      tempVariables: state.tempVariables.filter((item) => item.key !== key),
    }));
  },

  clearTempVariables() {
    set({ tempVariables: [] });
  },

  async saveWorkspaceHooks(hooks) {
    const data = get().data;
    if (!data) return false;
    try {
      const saved = await api.saveWorkspaceHooks(data.workspace.id, hooks);
      set((state) =>
        state.data
          ? { data: { ...state.data, hooks: saved } }
          : state,
      );
      queueGitRefresh(get);
      return true;
    } catch (error) {
      get().toast('error', t('toast.saveHooks', { error: String(error) }));
      return false;
    }
  },

  toggleSecretVisibility(envId, key) {
    const id = `${envId}:${key}`;
    set((state) => {
      const revealedSecrets = { ...state.revealedSecrets };
      if (revealedSecrets[id]) delete revealedSecrets[id];
      else revealedSecrets[id] = true;
      return { revealedSecrets };
    });
  },

  async clearHistory() {
    const data = get().data;
    if (!data) return;
    try {
      await api.clearHistory(data.workspace.id);
      compareSequence += 1;
      for (const id of Object.keys(get().historyTabs)) get().closeTab(id);
      set((state) =>
        state.data
          ? { data: { ...state.data, history: [] }, snapshotCompare: null }
          : state,
      );
      get().toast('success', t('toast.historyCleared'));
      queueGitRefresh(get);
    } catch (error) {
      get().toast('error', t('toast.clearHistory', { error: String(error) }));
    }
  },

  async importProject(path) {
    const data = get().data;
    if (!data) return { summary: null, error: 'No workspace is open' };
    try {
      const summary = await api.importProject(data.workspace.id, path);
      await get().reloadWorkspace();
      queueGitRefresh(get);
      return { summary, error: null };
    } catch (error) {
      return { summary: null, error: String(error) };
    }
  },

  async openHistorySnapshot(entry) {
    const state = get();
    if (!state.data) return;
    if (!entry.hasSnapshot) {
      get().toast('error', t('history.snapshotUnavailable'));
      return;
    }
    if (state.tabs.includes(entry.id)) {
      get().setActiveTab(entry.id);
      return;
    }
    set((current) => ({
      tabs: [...current.tabs, entry.id],
      activeTabId: entry.id,
      historyTabs: { ...current.historyTabs, [entry.id]: entry },
      hookRuns: { ...current.hookRuns, [entry.id]: [] },
      assertionRuns: { ...current.assertionRuns, [entry.id]: [] },
    }));
    get().persistTabs();
    await get().loadHistorySnapshot(entry.id);
  },

  async loadHistorySnapshot(id) {
    const state = get();
    const data = state.data;
    if (!data || !state.historyTabs[id]) return;
    if (state.snapshotRequests[id] || state.responses[id]?.status === 'loading') return;
    set((current) => ({
      responses: {
        ...current.responses,
        [id]: { status: 'loading', startedAt: Date.now() },
      },
    }));
    try {
      const snapshot = await api.readHistorySnapshot(data.workspace.id, id);
      if (get().data?.workspace.id !== data.workspace.id || !get().tabs.includes(id)) return;
      if (!snapshot) {
        set((current) => ({
          responses: {
            ...current.responses,
            [id]: {
              status: 'error',
              response: makeFailureResponse(
                id,
                current.historyTabs[id]?.url ?? '',
                t('history.snapshotMissing'),
              ),
            },
          },
        }));
        return;
      }
      set((current) => ({
        snapshotRequests: { ...current.snapshotRequests, [id]: snapshot.request },
        responses: {
          ...current.responses,
          [id]: {
            status: snapshot.response.error ? 'error' : 'success',
            response: snapshot.response,
            sentRequest: snapshot.request,
            sentSignature: signatureOfWireInput(snapshot.request),
          },
        },
      }));
    } catch (error) {
      if (get().data?.workspace.id !== data.workspace.id || !get().tabs.includes(id)) return;
      set((current) => ({
        responses: {
          ...current.responses,
          [id]: {
            status: 'error',
            response: makeFailureResponse(
              id,
              current.historyTabs[id]?.url ?? '',
              String(error),
            ),
          },
        },
      }));
    }
  },

  async resendHistory(id) {
    const state = get();
    const data = state.data;
    const input = state.snapshotRequests[id];
    const entry = state.historyTabs[id];
    if (!data || !input || state.sending[id]) return;
    const workspaceId = data.workspace.id;
    const previous = state.responses[id];
    // A snapshot replay never edits the request, so the signature is the one
    // its resolved wire input describes. History tabs have no editor, but the
    // marker must stay truthful if one ever reappears.
    const sentSignature = signatureOfWireInput(input);
    set((current) => ({
      sending: { ...current.sending, [id]: true },
      responses: {
        ...current.responses,
        [id]: { status: 'loading', startedAt: Date.now(), sentSignature },
      },
      hookRuns: { ...current.hookRuns, [id]: [] },
      assertionRuns: { ...current.assertionRuns, [id]: [] },
    }));
    try {
      const result = await api.sendRequest(
        workspaceId,
        entry?.requestName ?? null,
        entry?.environmentName ?? null,
        { ...input, requestId: id },
      );
      if (get().data?.workspace.id !== workspaceId || !get().tabs.includes(id)) return;
      const response = result.response;
      let created = result.history;
      if (!created) {
        try {
          created = await api.addHistory(workspaceId, {
            method: input.method,
            url: response.finalUrl || input.url,
            status: response.status || null,
            timeMs: response.timeMs || null,
            size: response.size || null,
            requestId: entry?.requestId ?? null,
            requestName: entry?.requestName ?? null,
            error: response.error?.message ?? null,
            environmentName: entry?.environmentName ?? null,
          });
        } catch (error) {
          get().toast('error', t('toast.historySave', { error: String(error) }));
        }
      }
      const status: ResponseState['status'] =
        response.error?.kind === 'cancelled'
          ? 'cancelled'
          : response.error
            ? 'error'
            : 'success';
      if (!created) {
        set((current) => ({
          sending: { ...current.sending, [id]: false },
          responses: {
            ...current.responses,
            [id]:
              status === 'cancelled' && previous
                ? previous
                : { status, response, sentRequest: input, sentSignature },
          },
        }));
        return;
      }
      const createdEntry = created;
      const newId = createdEntry.id;
      set((current) => {
        const responses = { ...current.responses };
        const hookRuns = { ...current.hookRuns };
        const assertionRuns = { ...current.assertionRuns };
        const sending = { ...current.sending };
        const historyTabs = { ...current.historyTabs };
        const snapshotRequests = { ...current.snapshotRequests };
        delete responses[id];
        delete hookRuns[id];
        delete assertionRuns[id];
        delete sending[id];
        delete historyTabs[id];
        delete snapshotRequests[id];
        snapshotRequests[newId] = input;
        historyTabs[newId] = createdEntry;
        return {
          tabs: current.tabs.map((tabId) => (tabId === id ? newId : tabId)),
          activeTabId: current.activeTabId === id ? newId : current.activeTabId,
          previewTabId: current.previewTabId === id ? newId : current.previewTabId,
          responses: {
            ...responses,
            [newId]: { status, response, sentRequest: input, sentSignature },
          },
          hookRuns: { ...hookRuns, [newId]: [] },
          assertionRuns: { ...assertionRuns, [newId]: [] },
          sending,
          historyTabs,
          snapshotRequests,
          data: current.data
            ? {
                ...current.data,
                history: [
                  createdEntry,
                  ...current.data.history.filter((item) => item.id !== newId),
                ].slice(0, Math.max(1, Math.min(1000, current.config.history.limit))),
              }
            : current.data,
        };
      });
      get().persistTabs();
      queueGitRefresh(get);
    } catch (error) {
      if (get().data?.workspace.id !== workspaceId) return;
      set((current) => ({
        sending: { ...current.sending, [id]: false },
        responses: {
          ...current.responses,
          [id]:
            previous ??
            {
              status: 'error',
              response: makeFailureResponse(id, input.url, String(error)),
              sentRequest: input,
              sentSignature,
            },
        },
      }));
      get().toast('error', t('history.resendFailed', { error: String(error) }));
    }
  },

  async compareSnapshots(a, b) {
    const data = get().data;
    if (!data) return;
    const workspaceId = data.workspace.id;
    const seq = ++compareSequence;
    set({
      snapshotCompare: {
        a,
        b,
        status: 'loading',
        aResponse: null,
        bResponse: null,
        error: null,
      },
    });
    try {
      // Snapshots are files: read them one at a time, not in parallel.
      const first = await api.readHistorySnapshot(workspaceId, a.id);
      if (seq !== compareSequence) return;
      if (!first) throw new Error(t('compare.snapshotMissing', { side: 'A' }));
      const second = await api.readHistorySnapshot(workspaceId, b.id);
      if (seq !== compareSequence) return;
      if (!second) throw new Error(t('compare.snapshotMissing', { side: 'B' }));
      set({
        snapshotCompare: {
          a,
          b,
          status: 'ready',
          aResponse: first.response,
          bResponse: second.response,
          error: null,
        },
      });
    } catch (error) {
      if (seq !== compareSequence) return;
      set({
        snapshotCompare: {
          a,
          b,
          status: 'error',
          aResponse: null,
          bResponse: null,
          error: String(error),
        },
      });
    }
  },

  closeSnapshotCompare() {
    compareSequence += 1;
    set({ snapshotCompare: null });
  },

  async refreshGit() {
    if (gitRefresh) {
      // Refresh again after the current run so a mutation that landed while
      // it was in flight is not lost.
      gitRefreshQueued = true;
      return gitRefresh;
    }
    do {
      gitRefreshQueued = false;
      const run = (async () => {
        try {
          const workspaceId = get().data?.workspace.id;
          if (workspaceId) {
            const changes = await api.versionChanges(workspaceId);
            set({ versionChanges: changes });
          }
        } catch (error) {
          console.warn('[yame] git status unavailable', error);
        }
      })();
      gitRefresh = run;
      try {
        await run;
      } finally {
        if (gitRefresh === run) gitRefresh = null;
      }
    } while (gitRefreshQueued);
  },

  openVersionPanel(tab = 'changes', filter = null) {
    set({ versionOpen: true, versionTab: tab, versionFilter: filter, versionDetail: null });
  },

  closeVersionPanel() {
    set({ versionOpen: false, versionFilter: null, versionDetail: null });
  },

  setVersionFilter(filter) {
    set({ versionFilter: filter, versionDetail: null });
    void get().refreshVersion(true);
  },

  async refreshVersion(full = false) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return;
    const filterPath = get().versionFilter?.path ?? null;
    versionRefreshFull = versionRefreshFull || full;
    if (versionRefresh) {
      if (versionRefreshId === workspaceId && versionRefreshFilter === filterPath) {
        return versionRefresh;
      }
      await versionRefresh;
      // The awaited run cleared the shared flag; keep this request's intent.
      versionRefreshFull = versionRefreshFull || full;
    }
    set({ versionLoading: true });
    const run = (async () => {
      try {
        const [changes, remote] = await Promise.all([
          api.versionChanges(workspaceId),
          api.versionRemoteStatus(workspaceId),
        ]);
        set({ versionChanges: changes, versionRemote: remote });
        if (versionRefreshFull) {
          const [findings, snapshots] = await Promise.all([
            api.versionSensitive(workspaceId),
            api.versionSnapshots(workspaceId, 50, filterPath),
          ]);
          set({ versionFindings: findings, versionSnapshots: snapshots });
        }
      } catch (error) {
        console.warn('[yame] version refresh failed', error);
      } finally {
        set({ versionLoading: false });
      }
    })();
    versionRefresh = run;
    versionRefreshId = workspaceId;
    versionRefreshFilter = filterPath;
    try {
      await run;
    } finally {
      if (versionRefresh === run) {
        versionRefresh = null;
        versionRefreshId = null;
        versionRefreshFilter = null;
        versionRefreshFull = false;
      }
    }
  },

  async openVersionSnapshot(snapshot) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return false;
    const token = ++versionDetailToken;
    try {
      const entities = await api.versionSnapshotDetail(workspaceId, snapshot.hash);
      if (token !== versionDetailToken) return true;
      set({ versionDetail: { hash: snapshot.hash, entities } });
      return true;
    } catch (error) {
      if (token !== versionDetailToken) return true;
      get().toast('error', t('version.detailFailed', { error: String(error) }));
      return false;
    }
  },

  closeVersionSnapshot() {
    set({ versionDetail: null });
  },

  async checkUpdate(manual = false) {
    const phase = get().update.phase;
    if (phase === 'checking' || phase === 'downloading' || phase === 'installing') return;
    setUpdate({ ...get().update, phase: 'checking', error: null });
    try {
      const info = await api.updateCheck();
      const downloaded = info.downloadedPath !== null;
      setUpdate({
        phase: downloaded ? 'downloaded' : info.available ? 'available' : 'idle',
        info,
        error: null,
        progress: null,
        stalled: false,
        stalledSeconds: null,
      });
      if (manual && !info.available) get().toast('info', t('update.latest'));
      if (info.available && !downloaded && get().config.updates.autoDownload) {
        await get().downloadUpdate();
      }
    } catch (error) {
      const previous = get().update;
      setUpdate({
        ...previous,
        phase: previous.info?.downloadedPath
          ? 'downloaded'
          : previous.info?.available
            ? 'available'
            : 'error',
        error: String(error),
      });
      if (manual) {
        get().toast('error', t('update.checkFailed', { error: String(error) }));
      }
    }
  },

  async downloadUpdate() {
    const { info, phase } = get().update;
    if (phase === 'downloading' || !info?.available || info.downloadedPath) return;
    const { latestVersion, assetName, assetUrl } = info;
    if (!latestVersion || !assetName || !assetUrl) return;
    setUpdate({
      ...get().update,
      phase: 'downloading',
      progress: null,
      stalled: false,
      stalledSeconds: null,
      error: null,
    });
    armUpdateStallTimer();
    try {
      const path = await api.updateDownload(latestVersion, assetName, assetUrl, info.notes);
      clearUpdateStallTimer();
      const finished = get().update;
      setUpdate({
        phase: 'downloaded',
        info: finished.info ? { ...finished.info, downloadedPath: path } : null,
        error: null,
        progress: finished.progress,
        stalled: false,
        stalledSeconds: null,
      });
      get().toast('success', t('update.downloaded', { version: latestVersion }));
    } catch (error) {
      clearUpdateStallTimer();
      const message = String(error);
      // A cancelled download is not a failure: the partial file is kept and
      // the next attempt resumes from it.
      if (isUpdateCancelled(message)) {
        setUpdate({
          ...get().update,
          phase: 'available',
          progress: null,
          stalled: false,
          stalledSeconds: null,
          error: null,
        });
        return;
      }
      setUpdate({
        ...get().update,
        phase: 'error',
        progress: null,
        stalled: false,
        stalledSeconds: null,
        error: message,
      });
      get().toast('error', t('update.downloadFailed', { error: message }));
    }
  },

  async cancelUpdate() {
    if (get().update.phase !== 'downloading') return;
    clearUpdateStallTimer();
    try {
      await api.updateCancel();
    } catch (error) {
      console.warn('[yame] update cancel failed', error);
    }
    // The in-flight download rejects on its own; settling here makes the UI
    // react immediately instead of waiting for that rejection.
    setUpdate({
      ...get().update,
      phase: 'available',
      progress: null,
      stalled: false,
      stalledSeconds: null,
      error: null,
    });
    get().toast('info', t('update.cancelled'));
  },

  trackUpdateProgress(progress) {
    if (get().update.phase !== 'downloading') return;
    armUpdateStallTimer();
    setUpdate({ ...get().update, progress, stalled: false, stalledSeconds: null });
  },

  async installUpdate() {
    const { info, phase, progress } = get().update;
    if (phase !== 'downloaded' || !info?.downloadedPath) return;
    // Mounting the DMG and copying the bundle take a few seconds; show that
    // something is happening and keep a second click from starting it again.
    setUpdate({ ...get().update, phase: 'installing', error: null });
    // One click replaces the app and restarts it, so nothing may be left
    // unsaved: flush every pending request edit before the process goes away.
    try {
      await get().flushSaves();
      await api.patchConfig(get().config);
    } catch (error) {
      console.warn('[yame] install flush failed', error);
    }
    try {
      const result = await api.updateInstall(info.downloadedPath);
      if (result.installed) {
        get().toast('success', t('update.installing'));
        setTimeout(() => void api.updateRestart(), 800);
      } else {
        setUpdate({ ...get().update, phase: 'downloaded', error: null });
        get().toast('info', t('update.fallback'));
      }
    } catch (error) {
      setUpdate({ ...get().update, phase: 'downloaded', progress, error: String(error) });
      get().toast('error', t('update.installFailed', { error: String(error) }));
    }
  },

  async openChangelog(version, firstRun = false) {
    const state = get();
    const target =
      version ??
      state.update.info?.latestVersion ??
      __APP_VERSION__;
    // The check result already carries the release body; no request needed.
    const cached =
      state.update.info?.latestVersion === target ? state.update.info?.notes : null;
    if (cached !== null && cached !== undefined) {
      set({
        overlays: {
          ...get().overlays,
          changelog: { version: target, notes: cached, loading: false, error: null, firstRun },
        },
      });
      return;
    }
    set({
      overlays: {
        ...get().overlays,
        changelog: { version: target, notes: '', loading: true, error: null, firstRun },
      },
    });
    try {
      const notes = await api.updateNotes(target);
      const current = get().overlays.changelog;
      // The user may have closed or switched the panel while this was in flight.
      if (!current || current.version !== target) return;
      set({ overlays: { ...get().overlays, changelog: { ...current, notes, loading: false } } });
    } catch (error) {
      const current = get().overlays.changelog;
      if (!current || current.version !== target) return;
      set({
        overlays: {
          ...get().overlays,
          changelog: { ...current, loading: false, error: String(error) },
        },
      });
    }
  },

  closeChangelog() {
    set({ overlays: { ...get().overlays, changelog: null } });
  },

  toast(kind, message, action) {
    const id = crypto.randomUUID();
    const lifetime = toastLifetime({ kind, action });
    set((state) => ({
      toasts: [
        ...state.toasts,
        { id, kind, message, action, remainingMs: lifetime, paused: toastsHeld },
      ].slice(-3),
    }));
    startToastTimer(id, lifetime);
  },

  dismissToast(id) {
    stopToastTimer(id);
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },

  askConfirm(options) {
    return new Promise<boolean>((resolve) => {
      const previous = get().confirmState;
      if (previous) {
        previous.resolve(false);
      }
      set({ confirmState: { options, resolve } });
    });
  },

  resolveConfirm(value) {
    const current = get().confirmState;
    if (!current) return;
    set({ confirmState: null });
    current.resolve(value);
  },

  setSidebarMode(mode) {
    set({ sidebarMode: mode, searchQuery: '' });
  },

  setMode(mode) {
    // Each mode keeps its own selection; leaving test mode just hides the
    // drilled-in case so coming back lands on the run list.
    set({ mode, testCaseId: null });
    get().patchConfig({ ui: { mode } });
  },

  setTestScope(id) {
    set({ testScopeId: id, testCaseId: null });
  },

  openTestCase(id) {
    set({ testCaseId: id });
  },

  closeTestCase() {
    set({ testCaseId: null });
  },

  setHistoryOnlyCurrent(value) {
    set({ historyOnlyCurrent: value });
  },

  toggleSidebar() {
    get().patchConfig({
      ui: { sidebarCollapsed: !get().config.ui.sidebarCollapsed },
    });
  },

  requestNewFolder() {
    set((state) => ({ newFolderSignal: state.newFolderSignal + 1 }));
  },

  setSearchQuery(query) {
    set({ searchQuery: query });
  },

  setCursor(cursor) {
    set({ cursor });
  },

  setDragNode(id) {
    set({ dragNodeId: id });
  },

  openPalette() {
    set((state) => ({
      overlays: {
        ...state.overlays,
        palette: true,
        settings: false,
        workspaceSettings: false,
        help: false,
      },
    }));
  },

  closePalette() {
    set((state) => ({ overlays: { ...state.overlays, palette: false } }));
  },

  openSettings(section = 'general') {
    set((state) => ({
      overlays: {
        ...state.overlays,
        palette: false,
        workspaceSettings: false,
        help: false,
        settings: true,
        settingsSection: section,
      },
    }));
    void get().refreshGit();
  },

  closeSettings() {
    set((state) => ({ overlays: { ...state.overlays, settings: false } }));
  },

  setSettingsSection(section) {
    set((state) => ({ overlays: { ...state.overlays, settingsSection: section } }));
  },

  openWorkspaceSettings(section = 'general') {
    set((state) => ({
      overlays: {
        ...state.overlays,
        palette: false,
        settings: false,
        help: false,
        workspaceSettings: true,
        workspaceSettingsSection: section,
      },
    }));
    void get().refreshGit();
  },

  closeWorkspaceSettings() {
    set((state) => ({ overlays: { ...state.overlays, workspaceSettings: false } }));
  },

  setWorkspaceSettingsSection(section) {
    set((state) => ({
      overlays: { ...state.overlays, workspaceSettingsSection: section },
    }));
  },

  setNewWorkspaceOpen(open) {
    set((state) => ({ overlays: { ...state.overlays, newWorkspace: open } }));
  },
  openHelp(section = 'quickstart') {
    set((state) => ({
      overlays: {
        ...state.overlays,
        palette: false,
        help: true,
        helpSection: section,
      },
    }));
  },
  closeHelp() {
    set((state) => ({ overlays: { ...state.overlays, help: false } }));
  },
  setHelpSection(section) {
    set((state) => ({ overlays: { ...state.overlays, helpSection: section } }));
  },
  openCurlPaste(parentId = null) {
    set((state) => ({
      overlays: { ...state.overlays, curlPaste: { open: true, parentId } },
    }));
  },
  closeCurlPaste() {
    set((state) => ({ overlays: { ...state.overlays, curlPaste: { open: false, parentId: null } } }));
  },
}));