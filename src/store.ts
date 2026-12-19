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
} from './lib/tree';
import { buildWireRequest } from './lib/wire';
import { applyTheme, nextThemeMode } from './lib/theme';
import { applyLanguage, t } from './i18n';
import type {
  AppConfig,
  ChangeEntity,
  CommitOutcome,
  ConfirmOptions,
  Environment,
  EnvironmentInput,
  GitCommit,
  GitStatus,
  HistoryEntry,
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
  WorkspaceData,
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
  theme: { mode: 'dark', accent: 'aurora', glass: 72, aurora: true, motion: true },
  request: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true },
  git: { autoCommit: true },
  ui: { sidebarWidth: 286, split: 0.46, tabs: {}, lastCollectionId: null },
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
const editVersions = new Map<string, number>();
let configTimer: ReturnType<typeof setTimeout> | null = null;
let gitTimer: ReturnType<typeof setTimeout> | null = null;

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
  dirty: Record<string, boolean>;
  saving: Record<string, boolean>;
  sending: Record<string, boolean>;
  responses: Record<string, ResponseState>;
  gitStatus: GitStatus | null;
  gitLog: GitCommit[];
  versionOpen: boolean;
  versionTab: VersionTab;
  versionChanges: ChangeEntity[];
  versionFindings: SensitiveFinding[];
  versionSnapshots: SnapshotInfo[];
  versionRemote: RemoteStatus | null;
  versionLoading: boolean;
  versionDetail: { hash: string; entities: ChangeEntity[] } | null;
  sidebarMode: SidebarTab;
  searchQuery: string;
  revealedSecrets: Record<string, boolean>;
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

  reloadWorkspace: (autoOpen?: boolean) => Promise<void>;
  createNode: (
    parentId: string | null,
    type: 'collection' | 'folder' | 'request',
    name?: string,
  ) => Promise<TreeNode | null>;
  renameNode: (id: string, name: string) => Promise<void>;
  deleteNode: (id: string) => Promise<void>;
  moveNode: (nodeId: string, parentId: string | null) => Promise<void>;

  updateRequest: (id: string, patch: RequestPatch) => void;
  saveRequestNow: (id: string) => Promise<void>;
  flushSaves: () => Promise<void>;

  openRequest: (id: string) => void;
  closeTab: (id: string) => void;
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

  clearHistory: () => Promise<void>;
  replayHistory: (entry: HistoryEntry) => Promise<void>;

  refreshGit: () => Promise<void>;
  commitGit: (message: string) => Promise<void>;
  openVersionPanel: (tab?: VersionTab) => void;
  closeVersionPanel: () => void;
  setVersionTab: (tab: VersionTab) => void;
  refreshVersion: (full?: boolean) => Promise<void>;
  openVersionSnapshot: (snapshot: SnapshotInfo) => Promise<void>;
  closeVersionSnapshot: () => void;

  toast: (kind: ToastItem['kind'], message: string) => void;
  dismissToast: (id: string) => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (value: boolean) => void;

  setSidebarMode: (mode: SidebarTab) => void;
  setSearchQuery: (query: string) => void;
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

function scheduleRequestSave(get: () => AppStore, id: string) {
  const existing = saveTimers.get(id);
  if (existing) clearTimeout(existing);
  saveTimers.set(
    id,
    setTimeout(() => {
      saveTimers.delete(id);
      void get().saveRequestNow(id);
    }, 600),
  );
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
  dirty: {},
  saving: {},
  sending: {},
  responses: {},
  gitStatus: null,
  gitLog: [],
  versionOpen: false,
  versionTab: 'changes',
  versionChanges: [],
  versionFindings: [],
  versionSnapshots: [],
  versionRemote: null,
  versionLoading: false,
  versionDetail: null,
  sidebarMode: 'collections',
  searchQuery: '',
  revealedSecrets: {},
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
      const config: AppConfig = {
        ...boot.config,
        language: boot.config.language ?? 'system',
      };
      applyLanguage(config.language);
      applyTheme(config.theme);
      const ws = boot.activeWorkspace;
      let tabs: string[] = [];
      let active: string | null = null;
      if (ws) {
        const saved = config.ui.tabs[ws.workspace.id];
        const ids = allRequestIds(ws.tree);
        tabs = (saved?.open ?? []).filter((id) => ids.has(id));
        active = saved?.active && tabs.includes(saved.active) ? saved.active : (tabs[0] ?? null);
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
      });
      if (ws && !config.ui.tabs[ws.workspace.id] && tabs.length) get().persistTabs();
      void get().refreshGit();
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
    queueConfigPersist(get);
  },

  setTheme(theme) {
    get().patchConfig({ theme });
  },

  toggleTheme() {
    get().setTheme({ mode: nextThemeMode(get().config.theme.mode) });
  },

  persistTabs() {
    const { data, tabs, activeTabId } = get();
    if (!data) return;
    get().patchConfig({
      ui: { tabs: { [data.workspace.id]: { open: tabs, active: activeTabId } } },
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
        workspaces: state.workspaces.map((w) => (w.id === data.workspace.id ? data.workspace : w)),
        config: { ...state.config, activeWorkspaceId: id },
        searchQuery: '',
      }));
      if (!saved && tabs.length) get().persistTabs();
      void get().refreshGit();
    } catch (error) {
      get().toast('error', t('toast.switchWorkspace', { error: String(error) }));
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
        else set({ data: null, tabs: [], activeTabId: null });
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
        workspaces: state.workspaces.map((w) =>
          w.id === data.workspace.id ? data.workspace : w,
        ),
      }));
      get().persistTabs();
      void get().refreshGit();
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
      if (node.type === 'request') get().openRequest(node.id);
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
    if (affected.length) {
      const ok = await get().askConfirm({
        title: t('version.deleteTabsTitle', { name: node.name }),
        message: t('version.deleteTabsMessage', { count: affected.length }),
        confirmLabel: t('version.deleteAndCloseTabs'),
        danger: true,
      });
      if (!ok) return;
    }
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

  async moveNode(nodeId, parentId) {
    const data = get().data;
    if (!data) return;
    try {
      await api.moveNode({
        workspaceId: data.workspace.id,
        nodeId,
        parentId,
        index: 9999,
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
    editVersions.set(id, (editVersions.get(id) ?? 0) + 1);
    scheduleRequestSave(get, id);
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
      const saved = await api.updateRequest(workspaceId, id, {
        name: request.name,
        method: request.method,
        url: request.url,
        params: request.params,
        headers: request.headers,
        body: request.body,
        auth: request.auth,
        docs: request.docs,
      });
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

  openRequest(id) {
    const state = get();
    if (!state.data || !findRequest(state.data.tree, id)) return;
    set((current) => ({
      tabs: current.tabs.includes(id) ? current.tabs : [...current.tabs, id],
      activeTabId: id,
    }));
    get().persistTabs();
  },

  closeTab(id) {
    const { tabs, activeTabId } = get();
    const index = tabs.indexOf(id);
    if (index < 0) return;
    const next = tabs.filter((tabId) => tabId !== id);
    let active = activeTabId;
    if (active === id) active = next[Math.min(index, next.length - 1)] ?? null;
    set({ tabs: next, activeTabId: active });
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
    const environment = activeEnvironmentOf(state);
    let built;
    try {
      built = buildWireRequest(request, environment, state.config.request);
    } catch (error) {
      get().toast('error', error instanceof Error ? error.message : String(error));
      return;
    }
    const workspaceId = data.workspace.id;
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
    set((current) => ({
      sending: { ...current.sending, [id]: true },
      responses: {
        ...current.responses,
        [id]: { status: 'loading', startedAt: Date.now() },
      },
    }));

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
    const status = cancelled
      ? 'cancelled'
      : response.error
        ? 'error'
        : 'success';
    set((current) => ({
      sending: { ...current.sending, [id]: false },
      responses: {
        ...current.responses,
        [id]: { status, response },
      },
    }));

    if (!cancelled) {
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
    api.cancelRequest(id).catch((error) => {
      get().toast('error', t('toast.cancelRequest', { error: String(error) }));
    });
  },

  clearResponse(id) {
    set((current) => {
      const responses = { ...current.responses };
      delete responses[id];
      return { responses };
    });
  },

  async saveEnvironment(env) {
    const data = get().data;
    if (!data) return null;
    try {
      const saved = await api.saveEnvironment({ workspaceId: data.workspace.id, env });
      await get().reloadWorkspace();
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
    try {
      await api.deleteEnvironment(data.workspace.id, envId);
      await get().reloadWorkspace();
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
    try {
      const [status, log] = await Promise.all([api.gitStatus(), api.gitLog(20)]);
      set({ gitStatus: status, gitLog: log, gitAvailable: status.available });
      const workspaceId = get().data?.workspace.id;
      if (workspaceId) {
        const changes = await api.versionChanges(workspaceId);
        set({ versionChanges: changes });
      }
    } catch (error) {
      console.warn('[yame] git status unavailable', error);
    }
  },

  openVersionPanel(tab = 'changes') {
    set({ versionOpen: true, versionTab: tab, versionDetail: null });
    void get().refreshVersion(true);
  },

  closeVersionPanel() {
    set({ versionOpen: false, versionDetail: null });
  },

  setVersionTab(tab) {
    set({ versionTab: tab, versionDetail: null });
  },

  async refreshVersion(full = false) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return;
    set({ versionLoading: true });
    try {
      const [changes, remote] = await Promise.all([
        api.versionChanges(workspaceId),
        api.versionRemoteStatus(),
      ]);
      set({ versionChanges: changes, versionRemote: remote });
      if (full) {
        const [findings, snapshots] = await Promise.all([
          api.versionSensitive(workspaceId),
          api.versionSnapshots(workspaceId, 50),
        ]);
        set({ versionFindings: findings, versionSnapshots: snapshots });
      }
    } catch (error) {
      console.warn('[yame] version refresh failed', error);
    } finally {
      set({ versionLoading: false });
    }
  },

  async openVersionSnapshot(snapshot) {
    const workspaceId = get().data?.workspace.id;
    if (!workspaceId) return;
    try {
      const entities = await api.versionSnapshotDetail(workspaceId, snapshot.hash);
      set({ versionDetail: { hash: snapshot.hash, entities } });
    } catch (error) {
      get().toast('error', t('version.detailFailed', { error: String(error) }));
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

  toast(kind, message) {
    const id = crypto.randomUUID();
    set((state) => ({
      toasts: [...state.toasts, { id, kind, message }].slice(-3),
    }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 5000 : 3200);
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