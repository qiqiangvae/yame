import { create } from 'zustand';
import { api } from './api';
import {
  allRequestIds,
  collectCollections,
  collectRequestIds,
  findNode,
  findRequest,
  firstRequest,
  updateNodeInTree,
  walkRequests,
} from './lib/tree';
import { buildWireRequest } from './lib/wire';
import {
  environmentForWire,
  environmentVariables,
  executeHook,
  orderedHooks,
  secretVariableKeys,
  type HookRuntime,
} from './lib/hooks';
import { applyTheme, nextThemeMode } from './lib/theme';
import { applyLanguage, t } from './i18n';
import type {
  AppConfig,
  ChangeEntity,
  CommitOutcome,
  ConfirmOptions,
  Environment,
  EnvironmentInput,
  EnvironmentVariableUpdate,
  GitCommit,
  GitStatus,
  HistoryEntry,
  Hook,
  HookRun,
  ImportSummary,
  HttpResponse,
  RequestNode,
  RequestPatch,
  ResponseState,
  RemoteStatus,
  SensitiveFinding,
  SettingsSection,
  SidebarTab,
  SnapshotInfo,
  ThemeConfig,
  ToastItem,
  TreeNode,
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
    motion: true,
    background: 'ambient',
    backgroundImage: null,
    backgroundScrim: 35,
    backgroundBlur: 0,
  },
  request: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true },
  git: { autoCommit: true },
  updates: { autoDownload: false },
  agent: { skillsDir: '~/agents/skills' },
  ui: {
    sidebarWidth: 286,
    sidebarCollapsed: false,
    split: 0.46,
    tabs: {},
    treeExpanded: {},
    lastCollectionId: null,
    hiddenWorkspaceIds: [],
  },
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
  dirty: Record<string, boolean>;
  saving: Record<string, boolean>;
  sending: Record<string, boolean>;
  responses: Record<string, ResponseState>;
  hookRuns: Record<string, HookRun[]>;
  gitStatus: GitStatus | null;
  gitLog: GitCommit[];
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
  searchQuery: string;
  /** Incremented when the sidebar `+` asks the tree to start a new collection. */
  newCollectionSignal: number;
  revealedSecrets: Record<string, boolean>;
  update: UpdateStatus;
  toasts: ToastItem[];
  confirmState: ConfirmState | null;
  overlays: Overlays;
  cursor: { line: number; column: number } | null;
  dragNodeId: string | null;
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
  deleteWorkspace: (id: string) => Promise<void>;
  moveWorkspace: (id: string, index: number) => Promise<void>;

  reloadWorkspace: (autoOpen?: boolean) => Promise<void>;
  applyExternalChange: () => Promise<void>;
  createNode: (
    parentId: string | null,
    type: 'collection' | 'folder' | 'request',
    name?: string,
  ) => Promise<TreeNode | null>;
  renameNode: (id: string, name: string) => Promise<void>;
  deleteNode: (id: string) => Promise<void>;
  moveNode: (nodeId: string, parentId: string | null, index?: number) => Promise<void>;

  updateRequest: (id: string, patch: RequestPatch) => void;
  saveRequestNow: (id: string) => Promise<void>;
  flushSaves: () => Promise<void>;

  openRequest: (id: string, pinned?: boolean) => void;
  promoteTab: (id: string) => void;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  setActiveTab: (id: string) => void;
  reorderTabs: (ids: string[]) => void;
  newRequest: () => Promise<void>;

  sendRequest: (id: string) => Promise<void>;
  cancelRequest: (id: string) => void;
  clearResponse: (id: string) => void;

  saveEnvironment: (env: EnvironmentInput) => Promise<Environment | null>;
  deleteEnvironment: (envId: string) => Promise<void>;
  setActiveEnvironment: (envId: string | null) => Promise<void>;
  toggleSecretVisibility: (envId: string, key: string) => void;
  saveWorkspaceHooks: (hooks: Hook[]) => Promise<boolean>;

  clearHistory: () => Promise<void>;
  replayHistory: (entry: HistoryEntry) => Promise<void>;

  importProject: (
    path: string,
  ) => Promise<{ summary: ImportSummary | null; error: string | null }>;

  refreshGit: () => Promise<void>;
  commitGit: (message: string) => Promise<void>;
  openVersionPanel: (tab?: VersionTab, filter?: VersionFilter | null) => void;
  closeVersionPanel: () => void;
  setVersionFilter: (filter: VersionFilter | null) => void;
  refreshVersion: (full?: boolean) => Promise<void>;
  openVersionSnapshot: (snapshot: SnapshotInfo) => Promise<boolean>;
  closeVersionSnapshot: () => void;

  checkUpdate: (manual?: boolean) => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;

  toast: (
    kind: ToastItem['kind'],
    message: string,
    action?: ToastItem['action'],
  ) => void;
  dismissToast: (id: string) => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (value: boolean) => void;

  setSidebarMode: (mode: SidebarTab) => void;
  setSearchQuery: (query: string) => void;
  toggleSidebar: () => void;
  requestNewCollection: () => void;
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
}

export type AppStore = AppStoreState & AppStoreActions;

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

function indexBodySizes(tree: TreeNode[]) {
  for (const node of tree) {
    if (node.type === 'request') {
      bodySizes.set(node.id, node.body.raw?.length ?? 0);
    } else {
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
  dirty: {},
  saving: {},
  sending: {},
  responses: {},
  hookRuns: {},
  gitStatus: null,
  gitLog: [],
  versionOpen: false,
  versionTab: 'changes',
  versionFilter: null,
  versionChanges: [],
  versionFindings: [],
  versionSnapshots: [],
  versionRemote: null,
  versionLoading: false,
  versionDetail: null,
  sidebarMode: 'collections',
  searchQuery: '',
  newCollectionSignal: 0,
  revealedSecrets: {},
  update: { phase: 'idle', info: null, error: null },
  toasts: [],
  confirmState: null,
  overlays: {
    palette: false,
    settings: false,
    settingsSection: 'appearance',
    workspaceSettings: false,
    workspaceSettingsSection: 'environments',
    newWorkspace: false,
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
        updates: boot.config.updates ?? { autoDownload: false },
        agent: boot.config.agent ?? { skillsDir: '~/agents/skills' },
      });
      applyLanguage(config.language);
      applyTheme(config.theme);
      const ws = boot.activeWorkspace;
      let tabs: string[] = [];
      let active: string | null = null;
      let preview: string | null = null;
      if (ws) {
        const saved = config.ui.tabs[ws.workspace.id];
        const ids = allRequestIds(ws.tree);
        tabs = (saved?.open ?? []).filter((id) => ids.has(id));
        active = saved?.active && tabs.includes(saved.active) ? saved.active : (tabs[0] ?? null);
        preview = saved?.preview && tabs.includes(saved.preview) ? saved.preview : null;
        if (!saved && !tabs.length) {
          const first = firstRequest(ws.tree);
          if (first) {
            tabs = [first.id];
            active = first.id;
          }
        }
      }
      set({
        ready: true,
        bootError: null,
        root: boot.root,
        platform: boot.platform,
        gitAvailable: boot.gitAvailable,
        config,
        workspaces: boot.workspaces,
        data: ws,
        tabs,
        activeTabId: active,
        previewTabId: preview,
      });
      if (ws) indexBodySizes(ws.tree);
      if (ws && !config.ui.tabs[ws.workspace.id] && tabs.length) get().persistTabs();
      void get().refreshGit();
      const native =
        typeof window !== 'undefined' &&
        '__TAURI_INTERNALS__' in window &&
        !(window as { __YAME_BROWSER_MOCK__?: boolean }).__YAME_BROWSER_MOCK__;
      if (native && !updateTimer) {
        updateTimer = setInterval(
          () => void get().checkUpdate(false),
          UPDATE_INTERVAL_MS,
        );
        void get().checkUpdate(false);
      }
    } catch (error) {
      set({ ready: true, bootError: String(error) });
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
    await get().flushSaves();
    try {
      await api.setActiveWorkspace(id);
      const data = await api.loadWorkspace(id);
      const saved = get().config.ui.tabs[id];
      const ids = allRequestIds(data.tree);
      const tabs = (saved?.open ?? []).filter((rid) => ids.has(rid));
      let active =
        saved?.active && tabs.includes(saved.active) ? saved.active : (tabs[0] ?? null);
      const preview = saved?.preview && tabs.includes(saved.preview) ? saved.preview : null;
      if (!saved && !tabs.length) {
        const first = firstRequest(data.tree);
        if (first) {
          tabs.push(first.id);
          active = first.id;
        }
      }
      set((state) => ({
        data,
        tabs,
        activeTabId: active,
        previewTabId: preview,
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
      }));
      indexBodySizes(data.tree);
      if (!saved && tabs.length) get().persistTabs();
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

  async deleteWorkspace(id) {
    try {
      await api.deleteWorkspace(id);
      const activeId = get().data?.workspace.id;
      const remaining = get().workspaces.filter((w) => w.id !== id);
      set({ workspaces: remaining });
      if (activeId === id) {
        if (remaining[0]) await get().switchWorkspace(remaining[0].id);
        else set({ data: null, tabs: [], activeTabId: null, previewTabId: null });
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
      const data = await api.loadWorkspace(workspaceId);
      const ids = allRequestIds(data.tree);
      let tabs = get().tabs.filter((id) => ids.has(id));
      let active = get().activeTabId;
      const previewTabId = get().previewTabId;
      const preview = previewTabId && tabs.includes(previewTabId) ? previewTabId : null;
      if (active && !tabs.includes(active)) active = tabs[0] ?? null;
      if (autoOpen && !tabs.length) {
        const first = firstRequest(data.tree);
        if (first) {
          tabs = [first.id];
          active = first.id;
        }
      }
      set((state) => ({
        data,
        tabs,
        activeTabId: active,
        previewTabId: preview,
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
      set({ workspaces: boot.workspaces });
      const activeId =
        boot.activeWorkspace?.workspace.id ?? boot.config.activeWorkspaceId;
      if (activeId && activeId !== get().data?.workspace.id) {
        // switchWorkspace flushes local request edits before loading.
        await get().switchWorkspace(activeId);
        return;
      }
      const pending =
        Object.values(get().dirty).some(Boolean) ||
        Object.values(get().saving).some(Boolean);
      if (!pending) await get().reloadWorkspace();
    } catch (error) {
      get().toast('error', t('toast.loadWorkspace', { error: String(error) }));
    }
  },

  async createNode(parentId, type, name) {
    const data = get().data;
    if (!data) return null;
    const fallback =
      type === 'collection'
        ? t('new.collection')
        : type === 'folder'
          ? t('new.folder')
          : t('new.request');
    try {
      const node = await api.createNode({
        workspaceId: data.workspace.id,
        parentId,
        type,
        name: name?.trim() || fallback,
      });
      await get().reloadWorkspace();
      if (parentId) get().patchConfig({ ui: { lastCollectionId: parentId } });
      if (node.type === 'request') get().openRequest(node.id, true);
      queueGitRefresh(get);
      return node;
    } catch (error) {
      get().toast(
        'error',
        t('toast.createNode', {
          type:
            type === 'collection'
              ? t('common.collection')
              : type === 'folder'
                ? t('common.folder')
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
      const lastCollection = get().config.ui.lastCollectionId;
      if (lastCollection && !findNode(get().data?.tree ?? [], lastCollection)) {
        get().patchConfig({ ui: { lastCollectionId: null } });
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

  updateRequest(id, patch) {
    if (!get().data) return;
    set((state) => {
      if (!state.data) return state;
      return {
        data: {
          ...state.data,
          tree: updateNodeInTree(state.data.tree, id, (node) =>
            node.type === 'request'
              ? ({ ...node, ...patch, updatedAt: new Date().toISOString() } as RequestNode)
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
    const state = get();
    const workspaceId = state.data?.workspace.id;
    if (!workspaceId) return;
    const request = state.data ? findRequest(state.data.tree, id) : null;
    if (!request || state.saving[id]) return;
    const version = editVersions.get(id) ?? 0;
    set((current) => ({ saving: { ...current.saving, [id]: true } }));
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
          disabledGlobalHookIds: request.disabledGlobalHookIds ?? [],
        },
        request.relPath,
      );
      const latestVersion = editVersions.get(id) ?? 0;
      const unchanged = latestVersion === version;
      set((current) => ({
        saving: { ...current.saving, [id]: false },
        dirty: { ...current.dirty, [id]: !unchanged },
        data:
          current.data && unchanged
            ? { ...current.data, tree: updateNodeInTree(current.data.tree, id, () => saved) }
            : current.data,
      }));
      if (!unchanged) scheduleRequestSave(get, id);
      queueGitRefresh(get);
    } catch (error) {
      set((current) => ({
        saving: { ...current.saving, [id]: false },
        dirty: { ...current.dirty, [id]: true },
      }));
      get().toast('error', t('toast.saveRequest', { name: request.name, error: String(error) }));
    }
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
    await Promise.all(ids.map((id) => get().saveRequestNow(id)));
  },

  openRequest(id, pinned = false) {
    const state = get();
    if (!state.data || !findRequest(state.data.tree, id)) return;
    const isOpen = state.tabs.includes(id);
    // Opening the current preview a second time keeps it for good.
    if (isOpen && state.previewTabId === id) {
      get().promoteTab(id);
      return;
    }
    if (isOpen || pinned) {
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
    get().persistTabs();
  },

  closeTab(id) {
    const { tabs, activeTabId, previewTabId } = get();
    const index = tabs.indexOf(id);
    if (index < 0) return;
    const next = tabs.filter((tabId) => tabId !== id);
    let active = activeTabId;
    if (active === id) active = next[Math.min(index, next.length - 1)] ?? null;
    set({
      tabs: next,
      activeTabId: active,
      previewTabId: previewTabId === id ? null : previewTabId,
    });
    get().persistTabs();
  },

  closeOtherTabs(id) {
    const { tabs, activeTabId, previewTabId } = get();
    if (!tabs.includes(id)) return;
    if (tabs.length === 1 && activeTabId === id) return;
    set({
      tabs: [id],
      activeTabId: id,
      previewTabId: previewTabId === id ? previewTabId : null,
    });
    get().persistTabs();
  },

  closeAllTabs() {
    if (!get().tabs.length) return;
    set({ tabs: [], activeTabId: null, previewTabId: null });
    get().persistTabs();
  },

  setActiveTab(id) {
    if (!get().tabs.includes(id)) return;
    set({ activeTabId: id });
    get().persistTabs();
  },

  reorderTabs(ids) {
    const known = new Set(get().tabs);
    if (ids.length !== get().tabs.length || !ids.every((id) => known.has(id))) return;
    set({ tabs: ids });
    get().persistTabs();
  },

  async newRequest() {
    const data = get().data;
    if (!data) return;
    let parentId = get().config.ui.lastCollectionId;
    const parent = parentId ? findNode(data.tree, parentId) : null;
    if (!parent || parent.type === 'request') {
      parentId = collectCollections(data.tree)[0]?.id ?? null;
    }
    if (!parentId) {
      const collection = await get().createNode(null, 'collection', t('new.myCollection'));
      parentId = collection?.id ?? null;
    }
    if (!parentId) return;
    await get().createNode(parentId, 'request', t('new.request'));
  },

  async sendRequest(id) {
    const state = get();
    const data = state.data;
    if (!data) return;
    const request = findRequest(data.tree, id);
    if (!request || state.sending[id]) return;
    if (state.previewTabId === id) get().promoteTab(id);
    const environment = activeEnvironmentOf(state);
    const workspaceId = data.workspace.id;
    const lifecycleStart = performance.now();
    cancelledSends.delete(id);

    // Pre-request scripts and request hooks work on a draft; the stored
    // request stays untouched until the user edits it explicitly.
    const draft: RequestNode = {
      ...request,
      params: request.params.map((item) => ({ ...item })),
      headers: request.headers.map((item) => ({ ...item })),
      body: {
        ...request.body,
        form: (request.body.form ?? []).map((item) => ({ ...item })),
      },
      auth: { ...request.auth },
      hooks: (request.hooks ?? []).map((hook) => ({
        ...hook,
        extractions: (hook.extractions ?? []).map((item) => ({ ...item })),
      })),
      disabledGlobalHookIds: [...(request.disabledGlobalHookIds ?? [])],
    };

    const runs: HookRun[] = [];
    const flushRuns = () =>
      set((current) => ({
        hookRuns: { ...current.hookRuns, [id]: [...runs] },
      }));

    set((current) => ({
      sending: { ...current.sending, [id]: true },
      responses: {
        ...current.responses,
        [id]: { status: 'loading', startedAt: Date.now() },
      },
      hookRuns: { ...current.hookRuns, [id]: [] },
    }));

    const failureResponse = (message: string, finalUrl: string): HttpResponse => ({
      requestId: id,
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
    });

    const cancelResponse = (): HttpResponse => ({
      ...failureResponse('', draft.url),
      error: { kind: 'cancelled', message: t('response.cancelledBody') },
    });

    const finishWith = (
      status: ResponseState['status'],
      response?: HttpResponse,
    ) => {
      set((current) => ({
        sending: { ...current.sending, [id]: false },
        responses: { ...current.responses, [id]: { status, response } },
        hookRuns: { ...current.hookRuns, [id]: [...runs] },
      }));
    };

    const persistWrites = async (updates: EnvironmentVariableUpdate[]) => {
      if (!updates.length) return;
      const envId = environment?.id ?? data.workspace.activeEnvironmentId;
      if (!envId) throw new Error(t('hooks.noActiveEnvironment'));
      await api.setEnvironmentVariables({
        workspaceId,
        envId,
        updates,
      });
      // Secret flags propagate to other environments, so reload them all.
      await get().reloadWorkspace();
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

    const preHooks = orderedHooks(
      data.hooks ?? [],
      request.hooks ?? [],
      'pre',
      request.disabledGlobalHookIds ?? [],
    );
    for (const { hook, global } of preHooks) {
      const run = await executeHook({
        hook,
        global,
        timing: 'pre',
        runtime,
        draft,
        lifecycleStart,
      });
      runs.push(run);
      flushRuns();
      if (cancelledSends.has(id)) {
        cancelledSends.delete(id);
        finishWith('cancelled', cancelResponse());
        return;
      }
      if (run.status === 'error' && !hook.continueOnError) {
        const message = run.error ?? t('hooks.abortedShort', { name: hook.name });
        get().toast('error', t('hooks.aborted', { name: hook.name, error: message }));
        finishWith('error', failureResponse(message, draft.url));
        return;
      }
    }

    if (cancelledSends.has(id)) {
      cancelledSends.delete(id);
      finishWith('cancelled', cancelResponse());
      return;
    }

    let built;
    try {
      built = buildWireRequest(draft, environmentForWire(runtime), state.config.request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().toast('error', message);
      finishWith('error', failureResponse(message, draft.url));
      return;
    }

    const input = { ...built.input, requestId: id };
    if (built.missing.length) {
      get().toast(
        'info',
        t('toast.unresolvedVariables', {
          count: built.missing.length,
          names: built.missing.join(', '),
        }),
      );
    }

    let response: HttpResponse;
    try {
      response = await api.sendRequest(input);
    } catch (error) {
      response = {
        requestId: id,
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
        finalUrl: input.url,
        truncated: false,
        cookies: [],
        error: { kind: 'network', message: String(error) },
      };
    }

    const cancelled = response.error?.kind === 'cancelled';

    if (!cancelled) {
      const postHooks = orderedHooks(
        data.hooks ?? [],
        request.hooks ?? [],
        'post',
        request.disabledGlobalHookIds ?? [],
      );
      for (const { hook, global } of postHooks) {
        if (cancelledSends.has(id)) break;
        const run = await executeHook({
          hook,
          global,
          timing: 'post',
          runtime,
          draft,
          mainResponse: response,
          lifecycleStart,
        });
        runs.push(run);
        flushRuns();
        if (run.status === 'error' && !hook.continueOnError) {
          get().toast(
            'error',
            t('hooks.postFailed', { name: hook.name, error: run.error ?? '' }),
          );
          break;
        }
      }
    }

    const userCancelled = cancelledSends.has(id);
    cancelledSends.delete(id);
    const status = cancelled || userCancelled
      ? 'cancelled'
      : response.error
        ? 'error'
        : 'success';
    finishWith(status, response);

    if (!cancelled && !userCancelled) {
      try {
        const entry = await api.addHistory(workspaceId, {
          method: input.method,
          url: built.finalUrl,
          status: response.status || null,
          timeMs: response.timeMs || null,
          size: response.size || null,
          requestId: id,
          requestName: request.name,
          error: response.error?.message ?? null,
        });
        if (get().data?.workspace.id === workspaceId) {
          set((current) =>
            current.data
              ? {
                  data: {
                    ...current.data,
                    history: [entry, ...current.data.history].slice(0, 150),
                  },
                }
              : current,
          );
        }
        queueGitRefresh(get);
      } catch (error) {
        get().toast('error', t('toast.historySave', { error: String(error) }));
      }
    }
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
      return { responses, hookRuns };
    });
  },

  async saveEnvironment(env) {
    const data = get().data;
    if (!data) return null;
    const workspaceId = data.workspace.id;
    try {
      const saved = await api.saveEnvironment({ workspaceId, env });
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
      return saved;
    } catch (error) {
      get().toast('error', t('toast.saveEnvironment', { error: String(error) }));
      return null;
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
      set((state) => ({
        data: state.data
          ? {
              ...state.data,
              workspace: { ...state.data.workspace, activeEnvironmentId: envId },
            }
          : state.data,
        workspaces: state.workspaces.map((w) =>
          w.id === data.workspace.id ? { ...w, activeEnvironmentId: envId } : w,
        ),
      }));
    } catch (error) {
      get().toast('error', t('toast.activateEnvironment', { error: String(error) }));
    }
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
      set((state) =>
        state.data ? { data: { ...state.data, history: [] } } : state,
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

  async replayHistory(entry) {
    const state = get();
    const data = state.data;
    if (!data) return;
    if (entry.requestId) {
      const existing = findRequest(data.tree, entry.requestId);
      if (existing) {
        get().openRequest(existing.id);
        return;
      }
    }
    const collections = collectCollections(data.tree);
    let parentId = state.config.ui.lastCollectionId;
    const parent = parentId ? findNode(data.tree, parentId) : null;
    if (!parent || parent.type === 'request') parentId = collections[0]?.id ?? null;
    if (!parentId) {
      const collection = await get().createNode(null, 'collection', t('new.myCollection'));
      parentId = collection?.id ?? null;
    }
    if (!parentId) return;
    const node = await get().createNode(
      parentId,
      'request',
      entry.requestName || t('new.replayRequest'),
    );
    if (!node || node.type !== 'request') return;
    get().updateRequest(node.id, { method: entry.method, url: entry.url });
    await get().saveRequestNow(node.id);
    await get().sendRequest(node.id);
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
          // Nobody consumes the commit list from `gitLog`; the version panel
          // loads its own snapshots, so skip an extra git process per refresh.
          const status = await api.gitStatus();
          set({ gitStatus: status, gitAvailable: status.available });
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
          api.versionRemoteStatus(),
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

  async commitGit(message) {
    try {
      const result = await api.gitCommit(message);
      get().toast(
        result.committed ? 'success' : 'info',
        result.committed ? t('toast.committed') : t('toast.nothingToCommit'),
      );
      await get().refreshGit();
    } catch (error) {
      get().toast('error', t('toast.commitFailed', { error: String(error) }));
    }
  },

  async checkUpdate(manual = false) {
    const phase = get().update.phase;
    if (phase === 'checking' || phase === 'downloading') return;
    set((state) => ({ update: { ...state.update, phase: 'checking', error: null } }));
    try {
      const info = await api.updateCheck();
      const downloaded = info.downloadedPath !== null;
      set({
        update: {
          phase: downloaded ? 'downloaded' : info.available ? 'available' : 'idle',
          info,
          error: null,
        },
      });
      if (manual && !info.available) get().toast('info', t('update.latest'));
      if (info.available && !downloaded && get().config.updates.autoDownload) {
        await get().downloadUpdate();
      }
    } catch (error) {
      set((state) => {
        const previous = state.update;
        const phase = previous.info?.downloadedPath
          ? 'downloaded'
          : previous.info?.available
            ? 'available'
            : 'error';
        return { update: { ...previous, phase, error: String(error) } };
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
    set((state) => ({ update: { ...state.update, phase: 'downloading' } }));
    try {
      const path = await api.updateDownload(latestVersion, assetName, assetUrl);
      set((state) => ({
        update: {
          phase: 'downloaded',
          info: state.update.info ? { ...state.update.info, downloadedPath: path } : null,
          error: null,
        },
      }));
      get().toast('success', t('update.downloaded', { version: latestVersion }));
    } catch (error) {
      set((state) => ({ update: { ...state.update, phase: 'available', error: String(error) } }));
      get().toast('error', t('update.downloadFailed', { error: String(error) }));
    }
  },

  async installUpdate() {
    const { info, phase } = get().update;
    if (phase !== 'downloaded' || !info?.downloadedPath) return;
    const version = info.latestVersion ?? '';
    const ok = await get().askConfirm({
      title: t('update.install.title', { version }),
      message: t('update.install.message'),
      confirmLabel: t('update.install.confirm'),
    });
    if (!ok) return;
    try {
      const result = await api.updateInstall(info.downloadedPath);
      if (result.installed) {
        get().toast('success', t('update.installing'));
        setTimeout(() => void api.updateRestart(), 800);
      } else {
        get().toast('info', t('update.fallback'));
      }
    } catch (error) {
      get().toast('error', t('update.installFailed', { error: String(error) }));
    }
  },

  toast(kind, message, action) {
    const id = crypto.randomUUID();
    set((state) => ({
      toasts: [...state.toasts, { id, kind, message, action }].slice(-3),
    }));
    setTimeout(
      () => get().dismissToast(id),
      action ? 8000 : kind === 'error' ? 5000 : 3200,
    );
  },

  dismissToast(id) {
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

  toggleSidebar() {
    get().patchConfig({
      ui: { sidebarCollapsed: !get().config.ui.sidebarCollapsed },
    });
  },

  requestNewCollection() {
    set((state) => ({ newCollectionSignal: state.newCollectionSignal + 1 }));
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
      },
    }));
  },

  closePalette() {
    set((state) => ({ overlays: { ...state.overlays, palette: false } }));
  },

  openSettings(section = 'appearance') {
    set((state) => ({
      overlays: {
        ...state.overlays,
        palette: false,
        workspaceSettings: false,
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

  openWorkspaceSettings(section = 'environments') {
    set((state) => ({
      overlays: {
        ...state.overlays,
        palette: false,
        settings: false,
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
}));