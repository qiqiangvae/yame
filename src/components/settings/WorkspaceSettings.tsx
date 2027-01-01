import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Cookie,
  Copy,
  Download,
  Droplet,
  Eye,
  EyeOff,
  FileDown,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Info,
  Lock,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash,
  Zap,
} from 'lucide-react';
import { api } from '../../api';
import { useApp } from '../../store';
import { findRequest, rootFolders, walkRequests } from '../../lib/tree';
import { enabledVariables, templateWithEnvironment } from '../../lib/wire';
import { relativeTime } from '../../lib/format';
import { parseDotEnv } from '../../lib/dotenv';
import {
  ENV_GROUP_ALL,
  environmentGroupKey,
  groupEnvironments,
  matchEnvironment,
} from '../../lib/environmentGroups';
import {
  environmentSyncEffect,
  environmentSyncTargets,
  mergeSyncedVariables,
  type EnvironmentSyncScope,
} from '../../lib/environmentSync';
import type {
  Environment,
  EnvironmentInput,
  EnvironmentVariable,
  RemoteStatus,
  WorkspaceData,
  WorkspaceSettingsSection,
} from '../../types';
import {
  EmptyState,
  IconButton,
  Modal,
  Pill,
  SearchField,
  Segmented,
  Switch,
  TabGroup,
  WindowBar,
} from '../ui';
import {
  formatDate,
  revealPath,
  shortHash,
  useOverlayFocus,
} from './shared';
import { useT, type MessageKey } from '../../i18n';
import { WorkspaceHooksSection } from '../hooks/WorkspaceHooksSection';
import { WorkspaceColorField, WorkspaceMarkField } from './WorkspaceIdentityFields';
import { WorkspaceMark, clampMark } from '../sidebar/WorkspaceMark';
import { workspaceGradient, workspaceInitial } from '../sidebar/workspacePalette';
import { ImportSection } from './ImportSection';
import { CookieJarSection } from './CookieJarSection';
import { AnimatePresence, motion } from 'motion/react';
import { panelTransition, scrimTransition } from '../../lib/motion';

const NAV_ITEMS: {
  id: WorkspaceSettingsSection;
  labelKey: MessageKey;
  icon: typeof SlidersHorizontal;
}[] = [
  { id: 'general', labelKey: 'wsettings.nav.general', icon: SlidersHorizontal },
  { id: 'environments', labelKey: 'wsettings.nav.environments', icon: Droplet },
  { id: 'cookies', labelKey: 'wsettings.nav.cookies', icon: Cookie },
  { id: 'import', labelKey: 'wsettings.nav.import', icon: Download },
  { id: 'hooks', labelKey: 'wsettings.nav.hooks', icon: Zap },
  { id: 'git', labelKey: 'wsettings.nav.git', icon: GitBranch },
  { id: 'danger', labelKey: 'wsettings.nav.danger', icon: Trash },
];

export function WorkspaceSettings() {
  const t = useT();
  const open = useApp((state) => state.overlays.workspaceSettings);
  const section = useApp((state) => state.overlays.workspaceSettingsSection);
  const setSection = useApp((state) => state.setWorkspaceSettingsSection);
  const closeWorkspaceSettings = useApp((state) => state.closeWorkspaceSettings);
  const data = useApp((state) => state.data);
  const workspaces = useApp((state) => state.workspaces);
  const root = useApp((state) => state.root);

  const panelRef = useOverlayFocus(open, closeWorkspaceSettings);

  if (!data) return null;

  const workspace = data.workspace;
  const workspacePath = data.dataDir || (root ? `${root}/workspaces/${workspace.slug}` : '~/.yame');
  const requestCount = walkRequests(data.tree).length;
  const folderCount = rootFolders(data.tree).length;
  const environmentCount = data.environments.length;

  return createPortal(
    // Same spring as the system settings window.
    <AnimatePresence>
      {open ? (
        <motion.div
          key="project-overlay"
          className="project-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={scrimTransition()}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeWorkspaceSettings();
          }}
        >
      <motion.div
        ref={panelRef}
        key="project-sheet"
        className="project-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('wsettings.aria', { name: workspace.name })}
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.985, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.985, y: 8 }}
        transition={panelTransition()}
      >
        <WindowBar
          title={t('wsettings.subtitle')}
          closeLabel={t('wsettings.close')}
          onClose={closeWorkspaceSettings}
        />

        <header className="project-head">
          <div className="project-avatar" aria-hidden="true">
            {workspace.name.trim().charAt(0).toUpperCase() || 'W'}
          </div>
          <div className="project-head-text">
            <h1>{workspace.name}</h1>
            <p>
              {t('wsettings.subtitle')} · <b>{workspacePath}</b>
            </p>
          </div>
          <div className="project-head-right">
            <Pill tone="success" dot>
              {t('wsettings.local')}
            </Pill>
          </div>
        </header>

        <div className="project-body">
          <nav className="project-nav" aria-label={t('wsettings.sections')}>
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const danger = item.id === 'danger';
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`${section === item.id ? 'on' : ''} ${danger ? 'danger' : ''}`}
                  aria-current={section === item.id ? 'page' : undefined}
                  onClick={() => setSection(item.id)}
                >
                  <Icon size={14} />
                  <span>{t(item.labelKey)}</span>
                  {item.id === 'environments' ? (
                    <span className="project-nav-count count-quiet">{environmentCount}</span>
                  ) : item.id === 'hooks' ? (
                    <span className="project-nav-count count-quiet">{data.hooks?.length ?? 0}</span>
                  ) : null}
                </button>
              );
            })}
            <div className="project-nav-foot">
              {t('common.requestsCount', { count: requestCount })} ·{' '}
              {t('common.foldersCount', { count: folderCount })}
              <br />
              {t('wsettings.created', { date: formatDate(workspace.createdAt) })}
            </div>
          </nav>

          <section className="project-content">
            <div
              className={`project-scroll ${section === 'environments' ? 'is-fitted' : ''}`}
              key={section}
            >
              {section === 'general' ? (
                <WorkspaceGeneralSection data={data} />
              ) : null}
              {section === 'environments' ? (
                <EnvironmentsSection data={data} />
              ) : null}
              {section === 'cookies' ? <CookieJarSection data={data} /> : null}
              {section === 'import' ? <ImportSection /> : null}
              {section === 'hooks' ? (
                <WorkspaceHooksSection data={data} />
              ) : null}
              {section === 'git' ? <VersionControlSection /> : null}
              {section === 'danger' ? (
                <DangerZoneSection
                  data={data}
                  workspacesCount={workspaces.length}
                  onClose={closeWorkspaceSettings}
                />
              ) : null}
            </div>
          </section>
        </div>

        <footer className="project-foot">
          <span>{t('wsettings.footer.yaml')}</span>
          <button type="button" className="project-done" onClick={closeWorkspaceSettings}>
            {t('wsettings.done')}
          </button>
        </footer>
        </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* General                                                             */
/* ------------------------------------------------------------------ */

function WorkspaceGeneralSection({ data }: { data: WorkspaceData }) {
  const t = useT();
  const workspace = data.workspace;
  const root = useApp((state) => state.root);
  const renameWorkspace = useApp((state) => state.renameWorkspace);
  const updateWorkspaceAppearance = useApp((state) => state.updateWorkspaceAppearance);
  const setActiveEnvironment = useApp((state) => state.setActiveEnvironment);
  const [name, setName] = useState(workspace.name);
  const [mark, setMark] = useState(clampMark(workspace.mark));

  useEffect(() => {
    setName(workspace.name);
  }, [workspace.id, workspace.name]);

  useEffect(() => {
    setMark(clampMark(workspace.mark));
  }, [workspace.id, workspace.mark]);

  const commitMark = (next: string) => {
    const clamped = clampMark(next);
    setMark(clamped);
    if (clamped === clampMark(workspace.mark)) return;
    void updateWorkspaceAppearance(workspace.id, { mark: clamped });
  };

  const dataPath = data.dataDir || (root ? `${root}/workspaces/${workspace.slug}` : '~/.yame');
  const requestCount = walkRequests(data.tree).length;
  const folderCount = rootFolders(data.tree).length;

  const commitName = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === workspace.name) {
      setName(workspace.name);
      return;
    }
    await renameWorkspace(workspace.id, trimmed);
    const current = useApp.getState().data?.workspace;
    setName(current && current.id === workspace.id ? current.name : workspace.name);
  };

  return (
    <div className="project-section-view">
      <h2>{t('wsettings.general.title')}</h2>

      <div className="project-field">
        <label htmlFor="workspace-name">{t('wsettings.general.name')}</label>
        <div className="ws-name-row">
          <span
            className="ws-identity-tile"
            style={{ background: workspaceGradient(workspace.color) }}
            aria-hidden="true"
          >
            <WorkspaceMark mark={workspace.mark} name={workspace.name} />
          </span>
          <input
            id="workspace-name"
            className="project-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void commitName()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <span className="project-field-hint">{t('wsettings.general.nameHint')}</span>
      </div>

      <div className="project-field">
        <label htmlFor="workspace-mark">{t('appearance.markAndColor')}</label>
        <div className="ws-identity-row">
          <WorkspaceMarkField
            inputId="workspace-mark"
            value={mark}
            onChange={setMark}
            onSubmit={commitMark}
            fallback={workspaceInitial(workspace.name)}
          />
          <WorkspaceColorField
            value={workspace.color}
            mark={mark}
            name={workspace.name}
            onChange={(color) => void updateWorkspaceAppearance(workspace.id, { color })}
          />
        </div>
        <span className="project-field-hint">{t('appearance.markHint')}</span>
      </div>

      <div className="project-field">
        <label>{t('wsettings.general.dataPath')}</label>
        <div className="project-path-card">
          <FolderOpen size={14} />
          <code title={dataPath}>{dataPath}</code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(dataPath, t('wsettings.general.revealFolder'))}
          >
            {t('wsettings.general.reveal')}
          </button>
        </div>
      </div>

      <div className="project-stats">
        <div className="project-stat">
          <span>{t('wsettings.general.requests')}</span>
          <b>{requestCount}</b>
        </div>
        <div className="project-stat">
          <span>{t('wsettings.general.folders')}</span>
          <b>{folderCount}</b>
        </div>
        <div className="project-stat">
          <span>{t('wsettings.general.environments')}</span>
          <b>{data.environments.length}</b>
        </div>
      </div>

      <div className="project-field">
        <label htmlFor="workspace-active-env">{t('wsettings.general.activeEnv')}</label>
        <div className="project-select-wrap">
          <select
            id="workspace-active-env"
            className="project-select"
            value={workspace.activeEnvironmentId ?? ''}
            onChange={(event) => {
              void setActiveEnvironment(event.target.value || null);
            }}
          >
            <option value="">{t('wsettings.general.noEnv')}</option>
            {data.environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </select>
          <ChevronDown size={12} aria-hidden="true" />
        </div>
        <span className="project-field-hint">
          {t('wsettings.general.activeEnvHintPre')} <code>{'{{variable}}'}</code>{' '}
          {t('wsettings.general.activeEnvHintPost')}
        </span>
      </div>

      <div className="project-field">
        <label>{t('wsettings.general.created')}</label>
        <div className="project-readonly">{formatDate(workspace.createdAt)}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Environments                                                        */
/* ------------------------------------------------------------------ */

interface EnvRow extends EnvironmentVariable {
  uid: string;
}

interface EnvDraft {
  key: string;
  id?: string;
  name: string;
  rows: EnvRow[];
}

interface SyncDraft {
  /** Set when the dialog was opened from one variable row. */
  singleKey: string | null;
  picked: Set<string>;
  scope: EnvironmentSyncScope;
  custom: Set<string>;
}

function fromEnvironment(environment: Environment): EnvDraft {
  return {
    key: environment.id,
    id: environment.id,
    name: environment.name,
    rows: environment.variables.map((variable) => ({
      ...variable,
      uid: crypto.randomUUID(),
    })),
  };
}

function emptyDraft(name: string): EnvDraft {
  return {
    key: `draft-${crypto.randomUUID()}`,
    name,
    rows: [],
  };
}

function variablesOf(rows: EnvRow[]): EnvironmentVariable[] {
  return rows.map(({ key, value, enabled, secret }) => ({ key, value, enabled, secret }));
}

function syncableKeysOf(rows: EnvRow[]): string[] {
  return rows.filter((row) => row.key.trim()).map((row) => row.key);
}

function EnvironmentsSection({ data }: { data: WorkspaceData }) {
  const t = useT();
  const root = useApp((state) => state.root);
  const activeTabId = useApp((state) => state.activeTabId);
  const revealedSecrets = useApp((state) => state.revealedSecrets);
  const toggleSecretVisibility = useApp((state) => state.toggleSecretVisibility);
  const setActiveEnvironment = useApp((state) => state.setActiveEnvironment);
  const deleteEnvironment = useApp((state) => state.deleteEnvironment);
  const askConfirm = useApp((state) => state.askConfirm);
  const toast = useApp((state) => state.toast);
  const [draft, setDraft] = useState<EnvDraft | null>(() => {
    const initial =
      data.environments.find((environment) => environment.id === data.workspace.activeEnvironmentId) ??
      data.environments[0] ??
      null;
    return initial ? fromEnvironment(initial) : null;
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(() => draft?.key ?? null);
  const [envQuery, setEnvQuery] = useState('');
  /** null means "follow the active environment's group" until a tab is picked. */
  const [envGroupKey, setEnvGroupKey] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [sync, setSync] = useState<SyncDraft | null>(null);
  const [syncing, setSyncing] = useState(false);

  const draftRef = useRef<EnvDraft | null>(draft);
  draftRef.current = draft;
  const selectedRef = useRef<string | null>(selectedKey);
  selectedRef.current = selectedKey;

  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Promise<Environment | null> | null>(null);
  const revisionRef = useRef(0);
  const savedRevisionRef = useRef(0);
  const activateOnCreateRef = useRef(false);
  const duplicatingRef = useRef(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const applyEnvironment = (environment: Environment | null) => {
    if (environment) {
      const next = fromEnvironment(environment);
      draftRef.current = next;
      setDraft(next);
      setSelectedKey(environment.id);
    } else {
      draftRef.current = null;
      setDraft(null);
      setSelectedKey(null);
    }
    revisionRef.current = 0;
    savedRevisionRef.current = 0;
    activateOnCreateRef.current = false;
  };

  const startSave = useCallback(async (): Promise<Environment | null> => {
    if (inFlightRef.current) return inFlightRef.current;
    const current = draftRef.current;
    if (!current) return null;
    const revision = revisionRef.current;
    const payload: EnvironmentInput = {
      id: current.id,
      name: current.name.trim() || t('wsettings.env.untitled'),
      variables: variablesOf(current.rows),
      makeActive: !current.id && activateOnCreateRef.current,
    };
    const promise = useApp
      .getState()
      .saveEnvironment(payload)
      .then((result) => {
        if (result.reloaded) {
          // The user dropped the local draft; show what is on disk instead.
          if (timerRef.current) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          const disk = result.environment ?? useApp.getState().data?.environments[0] ?? null;
          applyEnvironment(disk);
          return disk;
        }
        const saved = result.environment;
        if (!saved) return null;
        if (!current.id && draftRef.current?.key === current.key) {
          const next: EnvDraft = { ...draftRef.current, id: saved.id, key: saved.id };
          draftRef.current = next;
          setDraft(next);
          setSelectedKey((previous) => (previous === current.key ? saved.id : previous));
        }
        const latest = draftRef.current;
        if (latest && (latest.key === current.key || latest.id === saved.id) && !latest.name.trim()) {
          const next: EnvDraft = { ...latest, name: saved.name };
          draftRef.current = next;
          setDraft(next);
        }
        if (!current.id) activateOnCreateRef.current = false;
        if (revisionRef.current === revision) savedRevisionRef.current = revision;
        return saved;
      })
      .finally(() => {
        inFlightRef.current = null;
      });
    inFlightRef.current = promise;
    return promise;
  }, []);

  const persistLatest = useCallback(async (): Promise<Environment | null> => {
    if (inFlightRef.current) await inFlightRef.current;
    if (!draftRef.current) return null;
    if (revisionRef.current === savedRevisionRef.current) return null;
    return startSave();
  }, [startSave]);

  const scheduleSave = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void persistLatest();
    }, 600);
  }, [persistLatest]);

  const flush = useCallback(async () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    await persistLatest();
  }, [persistLatest]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (revisionRef.current !== savedRevisionRef.current || inFlightRef.current) {
        void flush();
      }
    };
  }, [flush]);

  useEffect(() => {
    if (!draft?.id) return;
    if (data.environments.some((environment) => environment.id === draft.id)) return;
    const first = data.environments[0] ?? null;
    applyEnvironment(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.environments, draft?.id]);

  const commitDraft = (updater: (previous: EnvDraft) => EnvDraft) => {
    const current = draftRef.current;
    if (!current) return;
    const next = updater(current);
    draftRef.current = next;
    setDraft(next);
    revisionRef.current += 1;
    scheduleSave();
  };

  const selectEnvironment = async (environment: Environment) => {
    if (environment.id === selectedRef.current) return;
    await flush();
    const latest = useApp
      .getState()
      .data?.environments.find((item) => item.id === environment.id);
    if (latest) applyEnvironment(latest);
  };

  const createEnvironment = async () => {
    await flush();
    const next = emptyDraft(t('wsettings.env.new'));
    draftRef.current = next;
    setDraft(next);
    setSelectedKey(next.key);
    revisionRef.current = 1;
    savedRevisionRef.current = 0;
    activateOnCreateRef.current = true;
    scheduleSave();
    window.requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    });
  };

  const duplicateEnvironment = async () => {
    if (duplicatingRef.current) return;
    duplicatingRef.current = true;
    try {
      await flush();
      const source = draftRef.current;
      if (!source) return;

      const existing = useApp.getState().data?.environments ?? [];
      const sourceName = source.name.trim() || t('wsettings.env.untitled');
      const taken = new Set(existing.map((environment) => environment.name));
      let name = t('wsettings.env.copyName', { name: sourceName });
      for (let n = 2; taken.has(name); n += 1) {
        name = t('wsettings.env.copyNameNumbered', { name: sourceName, n });
      }

      const { environment: saved } = await useApp.getState().saveEnvironment({
        name,
        variables: variablesOf(source.rows),
        makeActive: false,
      });
      if (!saved) return;
      applyEnvironment(saved);
      useApp
        .getState()
        .toast(
          'success',
          t('toast.environmentDuplicated', { source: sourceName, name: saved.name }),
        );
    } finally {
      duplicatingRef.current = false;
    }
  };

  const removeEnvironment = async () => {
    await flush();
    const latest = draftRef.current;
    if (!latest) return;
    if (!latest.id) {
      const first = useApp.getState().data?.environments[0] ?? null;
      applyEnvironment(first);
      return;
    }
    const environmentId = latest.id;
    const isActive = data.workspace.activeEnvironmentId === environmentId;
    const confirmed = await askConfirm({
      title: t('wsettings.env.deleteTitle'),
      message: isActive
        ? t('wsettings.env.deleteActive', {
            name: latest.name || t('wsettings.env.untitled'),
          })
        : t('wsettings.env.deleteMessage', {
            name: latest.name || t('wsettings.env.untitled'),
          }),
      confirmLabel: t('wsettings.env.deleteConfirm'),
      danger: true,
    });
    if (!confirmed) return;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    revisionRef.current = savedRevisionRef.current;
    await deleteEnvironment(environmentId);
    const remaining = useApp.getState().data?.environments ?? [];
    const activeId = useApp.getState().data?.workspace.activeEnvironmentId ?? null;
    const next =
      remaining.find((environment) => environment.id === activeId) ??
      remaining.find((environment) => environment.id !== environmentId) ??
      null;
    applyEnvironment(next);
  };

  const activateDraft = async () => {
    await flush();
    const id = draftRef.current?.id;
    if (!id) return;
    await setActiveEnvironment(id);
  };

  const addRow = () => {
    commitDraft((previous) => ({
      ...previous,
      rows: [
        ...previous.rows,
        {
          uid: crypto.randomUUID(),
          key: '',
          value: '',
          enabled: true,
          secret: false,
        },
      ],
    }));
  };

  const updateRow = (uid: string, patch: Partial<EnvironmentVariable>) => {
    commitDraft((previous) => ({
      ...previous,
      rows: previous.rows.map((row) => (row.uid === uid ? { ...row, ...patch } : row)),
    }));
  };

  const removeRow = (uid: string) => {
    commitDraft((previous) => ({
      ...previous,
      rows: previous.rows.filter((row) => row.uid !== uid),
    }));
  };

  const closeImport = () => {
    setImportOpen(false);
    setImportText('');
  };

  const applyImport = () => {
    const { entries } = parseDotEnv(importText);
    if (!entries.length) return;
    commitDraft((previous) => {
      const rows = [...previous.rows];
      for (const entry of entries) {
        // A repeated key overwrites the value only; row flags stay as they were.
        const index = rows.findIndex((row) => row.key === entry.key);
        if (index >= 0) {
          rows[index] = { ...rows[index], value: entry.value };
        } else {
          rows.push({
            uid: crypto.randomUUID(),
            key: entry.key,
            value: entry.value,
            enabled: true,
            secret: false,
          });
        }
      }
      return { ...previous, rows };
    });
    closeImport();
  };

  const openSync = (singleKey: string | null = null) => {
    const current = draftRef.current;
    if (!current?.id) return;
    const keys = syncableKeysOf(current.rows);
    setSync({
      singleKey,
      picked: new Set(singleKey ? [singleKey] : keys),
      scope: 'group',
      custom: new Set(),
    });
  };

  const confirmSync = async () => {
    const current = sync;
    if (!current || syncing) return;
    const sourceDraft = draftRef.current;
    if (!sourceDraft?.id) return;
    setSyncing(true);
    try {
      await flush();
      const latest = draftRef.current;
      const environmentsNow = useApp.getState().data?.environments ?? [];
      if (!latest?.id) {
        setSync(null);
        return;
      }
      const allKeys = syncableKeysOf(latest.rows);
      const keys = current.singleKey
        ? allKeys.filter((key) => key === current.singleKey)
        : allKeys.filter((key) => current.picked.has(key));
      const source: Environment = {
        id: latest.id,
        name: latest.name.trim() || t('wsettings.env.untitled'),
        order: 0,
        variables: variablesOf(latest.rows),
        relPath: '',
      };
      const targets = environmentSyncTargets(environmentsNow, source, current.scope, current.custom);
      if (!keys.length || !targets.length) {
        setSync(null);
        return;
      }
      const variables = variablesOf(latest.rows);
      let done = 0;
      for (const target of targets) {
        const result = await useApp.getState().saveEnvironment({
          id: target.id,
          name: target.name,
          variables: mergeSyncedVariables(target.variables, variables, keys),
          makeActive: false,
        });
        if (result.environment) done += 1;
      }
      if (done === targets.length) {
        toast(
          'success',
          current.singleKey
            ? t('toast.environmentSynced', { name: current.singleKey, count: done })
            : t('toast.environmentSyncedMany', { count: keys.length, envs: done }),
        );
      } else {
        toast('error', t('toast.environmentSyncPartial', { done, total: targets.length }));
      }
      setSync(null);
    } finally {
      setSyncing(false);
    }
  };

  const imported = parseDotEnv(importText);
  const importKeys = new Set(draft?.rows.map((row) => row.key) ?? []);
  const importConflicts = imported.entries.filter((entry) => importKeys.has(entry.key)).length;

  const environments = data.environments;
  const unsavedDraft = draft && !draft.id ? draft : null;
  const activeEnvironment =
    environments.find((environment) => environment.id === data.workspace.activeEnvironmentId) ??
    null;
  const storedEnvironment = draft?.id
    ? environments.find((environment) => environment.id === draft.id) ?? null
    : null;
  const previewEnvironment: Environment | null =
    draft && draft.id && draft.id === data.workspace.activeEnvironmentId
      ? {
          id: draft.id,
          name: draft.name || t('wsettings.env.untitled'),
          order: storedEnvironment?.order ?? 0,
          variables: variablesOf(draft.rows),
          relPath: storedEnvironment?.relPath ?? '',
        }
      : activeEnvironment;

  const currentRequest = findRequest(data.tree, activeTabId);
  const rawUrl = currentRequest?.url?.trim() || '{{baseUrl}}/v1/customers';
  const tokenMatch = rawUrl.match(/\{\{\s*([\w.-]+)\s*\}\}/);
  const tokenName = tokenMatch?.[1] ?? null;
  const previewVariables = enabledVariables(previewEnvironment);
  const tokenValue = tokenName ? (previewVariables.get(tokenName) ?? null) : null;
  const resolvedUrl = templateWithEnvironment(rawUrl, previewEnvironment);
  const tokenPrefix = tokenMatch ? rawUrl.slice(0, tokenMatch.index ?? 0) : '';
  const tokenSuffix = tokenMatch
    ? rawUrl.slice((tokenMatch.index ?? 0) + tokenMatch[0].length)
    : '';

  const syncSource: Environment | null = draft?.id
    ? {
        id: draft.id,
        name: draft.name.trim() || t('wsettings.env.untitled'),
        order: storedEnvironment?.order ?? 0,
        variables: variablesOf(draft.rows),
        relPath: storedEnvironment?.relPath ?? '',
      }
    : null;
  const syncableRows = draft ? draft.rows.filter((row) => row.key.trim()) : [];
  const syncableKeys = syncableRows.map((row) => row.key);
  const syncOthers = syncSource ? environments.filter((item) => item.id !== syncSource.id) : [];
  const syncKeys = sync
    ? sync.singleKey
      ? syncableKeys.filter((key) => key === sync.singleKey)
      : syncableKeys.filter((key) => sync.picked.has(key))
    : [];
  const syncTargets =
    sync && syncSource
      ? environmentSyncTargets(environments, syncSource, sync.scope, sync.custom)
      : [];
  const syncEffect = draft
    ? environmentSyncEffect(variablesOf(draft.rows), syncTargets, syncKeys)
    : { added: 0, overwritten: 0 };
  const syncGroupCount = syncSource
    ? environmentSyncTargets(environments, syncSource, 'group', new Set()).length
    : 0;
  const allPicked = syncableKeys.length > 0 && syncableKeys.every((key) => sync?.picked.has(key));
  const syncGroupLabel = (environment: Environment) =>
    environmentGroupKey(environment.name) || t('wsettings.env.groupOther');

  const syncVarRow = (row: EnvRow, fixed: boolean) => {
    const on = fixed || Boolean(sync?.picked.has(row.key));
    return (
      <button
        key={row.uid}
        type="button"
        className={`project-env-sync-var ${on ? 'is-on' : ''} ${fixed ? 'is-fixed' : ''}`}
        aria-pressed={on}
        onClick={() => {
          if (fixed || !sync) return;
          const picked = new Set(sync.picked);
          if (picked.has(row.key)) picked.delete(row.key);
          else picked.add(row.key);
          setSync({ ...sync, picked });
        }}
      >
        <span className={`project-env-sync-check ${on ? 'is-on' : ''}`}>
          <Check size={10} strokeWidth={2.4} />
        </span>
        <code>{row.key}</code>
        <span className="project-env-sync-var-value">{row.secret ? '••••••' : row.value}</span>
        {row.secret ? <Lock size={12} className="project-env-sync-var-lock" /> : null}
      </button>
    );
  };

  return (
    <div className="project-section-view project-env-view">
      <h2>{t('wsettings.env.title')}</h2>
      <div className="project-env-head">
        <p className="project-desc">
          {t('wsettings.env.descPre')} <code>{'{{name}}'}</code>
          {t('wsettings.env.descPost')}
        </p>
        <SearchField
          className="project-env-search"
          value={envQuery}
          onChange={(next) => {
            // Typing jumps to "all" so every hit is on screen; picking a tab afterwards wins.
            if (!envQuery.trim() && next.trim()) setEnvGroupKey(ENV_GROUP_ALL);
            setEnvQuery(next);
          }}
          placeholder={t('wsettings.env.search')}
        />
      </div>

      {(() => {
        const query = envQuery.trim().toLowerCase();
        const draftEnvironment: Environment | null = unsavedDraft
          ? {
              id: unsavedDraft.key,
              name: unsavedDraft.name,
              order: 0,
              variables: variablesOf(unsavedDraft.rows),
              relPath: '',
            }
          : null;
        const groups = groupEnvironments(environments, {
          all: t('wsettings.env.groupAll'),
          other: t('wsettings.env.groupOther'),
        }).map((group) => ({
          ...group,
          hits: group.items.filter((environment) => matchEnvironment(environment, query).hit),
        }));

        const followKey = environments.length
          ? environmentGroupKey(
              (activeEnvironment ?? environments[0]).name,
            )
          : ENV_GROUP_ALL;
        let activeKey = envGroupKey ?? (query ? ENV_GROUP_ALL : followKey);
        let group = groups.find((item) => item.key === activeKey) ?? groups[groups.length - 1];
        // A group emptied by the search falls through to the first one that still has hits.
        if (!group.hits.length && query) {
          const firstHit = groups.find((item) => item.hits.length > 0);
          if (firstHit) group = firstHit;
        }
        activeKey = group.key;

        const draftVisible = draftEnvironment
          ? matchEnvironment(draftEnvironment, query).hit
          : false;

        return (
          <>
            <TabGroup
              className="project-env-subtabs"
              ariaLabel={t('wsettings.env.title')}
              value={activeKey}
              onChange={(key) => setEnvGroupKey(key)}
              items={groups.map((item) => ({
                id: item.key,
                label: item.label,
                count: query ? `${item.hits.length}/${item.items.length}` : item.items.length,
                dot:
                  item.key !== ENV_GROUP_ALL &&
                  item.items.some(
                    (environment) => environment.id === data.workspace.activeEnvironmentId,
                  )
                    ? 'success'
                    : undefined,
                muted: !!query && !item.hits.length,
              }))}
            />

            <div className="project-env-top">
              {draftVisible ? (
                <button type="button" className="project-env-tab on" aria-current="true">
                  <span className="project-env-tab-name">
                    {unsavedDraft?.name.trim() || t('wsettings.env.new')}
                  </span>
                  <span className="project-env-tab-count count-quiet">
                    {unsavedDraft?.rows.length ?? 0}
                  </span>
                </button>
              ) : null}
              {group.hits.map((environment) => {
                const variable = query ? matchEnvironment(environment, query).variable : null;
                return (
                  <button
                    key={environment.id}
                    type="button"
                    className={`project-env-tab ${selectedKey === environment.id ? 'on' : ''}`}
                    title={`${environment.name} · ${t('common.vars', {
                      count: environment.variables.length,
                    })}`}
                    onClick={() => void selectEnvironment(environment)}
                  >
                    <span className="project-env-tab-name">{environment.name}</span>
                    {variable ? <span className="project-env-tab-hit">{variable}</span> : null}
                    <span className="project-env-tab-count count-quiet">{environment.variables.length}</span>
                  </button>
                );
              })}
              <button
                type="button"
                className="project-env-tab project-env-tab-add"
                aria-label={t('wsettings.env.new')}
                title={t('wsettings.env.new')}
                onClick={() => void createEnvironment()}
              >
                <Plus size={13} />
              </button>
              <button
                type="button"
                className="project-new-env"
                onClick={() => void createEnvironment()}
              >
                {t('wsettings.env.new')}
              </button>
            </div>
            {!draftVisible && !group.hits.length ? (
              <p className="project-env-empty">
                {query
                  ? t('wsettings.env.noMatch', { query: envQuery.trim() })
                  : t('wsettings.env.empty')}
              </p>
            ) : null}
          </>
        );
      })()}

      {draft ? (
        <>
          <div className="project-env-card">
            <div className="project-env-card-head">
              <input
                ref={nameInputRef}
                className="project-env-name"
                value={draft.name}
                onChange={(event) =>
                  commitDraft((previous) => ({ ...previous, name: event.target.value }))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
                aria-label={t('wsettings.env.nameAria')}
                spellCheck={false}
                autoComplete="off"
              />
              {draft.id && data.workspace.activeEnvironmentId === draft.id ? (
                <Pill tone="success" size="xs" dot>
                  {t('wsettings.env.active')}
                </Pill>
              ) : null}
              <div className="project-env-head-right">
                {draft.id && data.workspace.activeEnvironmentId !== draft.id ? (
                  <button
                    type="button"
                    className="project-env-activate"
                    onClick={() => void activateDraft()}
                  >
                    {t('wsettings.env.setActive')}
                  </button>
                ) : null}
                <span className="project-env-path" title={storedEnvironment?.relPath}>
                  {storedEnvironment?.relPath || '—'}
                </span>
                {draft.id ? (
                  <button
                    type="button"
                    className="project-env-sync"
                    title={t('wsettings.env.sync')}
                    onClick={() => openSync()}
                  >
                    <RefreshCw size={11} />
                    {t('wsettings.env.sync')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="project-env-duplicate"
                  aria-label={t('wsettings.env.duplicateAria', {
                    name: draft.name.trim() || t('wsettings.env.untitled'),
                  })}
                  title={t('wsettings.env.duplicate')}
                  onClick={() => void duplicateEnvironment()}
                >
                  <Copy size={11} />
                  {t('wsettings.env.duplicate')}
                </button>
                <IconButton
                  size="sm"
                  label={t('wsettings.env.delete')}
                  icon={<Trash size={13} />}
                  onClick={() => void removeEnvironment()}
                />
              </div>
            </div>

            <div className="project-env-hrow">
              <span>{t('wsettings.env.variable')}</span>
              <span>{t('wsettings.env.value')}</span>
              <span className="project-env-center">{t('wsettings.env.secret')}</span>
              <span className="project-env-center">{t('wsettings.env.on')}</span>
              <span aria-hidden="true" />
            </div>

            <div className="project-env-scroll">
              {draft.rows.map((row) => {
                const visibilityKey = `${draft.id ?? draft.key}:${row.key || row.uid}`;
                const revealed = Boolean(revealedSecrets[visibilityKey]);
                return (
                  <div className="project-env-row" key={row.uid}>
                    <input
                      className="project-env-input"
                      value={row.key}
                      onChange={(event) => updateRow(row.uid, { key: event.target.value })}
                      placeholder={t('wsettings.env.variablePlaceholder')}
                      aria-label={t('wsettings.env.variableAria')}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <div className="project-env-value-wrap">
                      <input
                        className="project-env-input"
                        type={row.secret && !revealed ? 'password' : 'text'}
                        value={row.value}
                        onChange={(event) => updateRow(row.uid, { value: event.target.value })}
                        placeholder={t('wsettings.env.valuePlaceholder')}
                        aria-label={t('wsettings.env.valueAria', {
                          name: row.key || t('common.variable'),
                        })}
                        spellCheck={false}
                        autoComplete="off"
                      />
                      {row.secret ? (
                        <button
                          type="button"
                          className="project-eye-btn"
                          aria-label={revealed ? t('wsettings.env.hideSecret') : t('wsettings.env.revealSecret')}
                          title={revealed ? t('wsettings.env.hideSecret') : t('wsettings.env.revealSecret')}
                          onClick={() =>
                            toggleSecretVisibility(
                              draft.id ?? draft.key,
                              row.key || row.uid,
                            )
                          }
                        >
                          {revealed ? <EyeOff size={12} /> : <Eye size={12} />}
                        </button>
                      ) : null}
                    </div>
                    <div className="project-secret-cell">
                      <button
                        type="button"
                        className={`project-secret-btn ${row.secret ? 'on' : ''}`}
                        aria-label={
                          row.secret
                            ? t('wsettings.env.markNotSecret', {
                                name: row.key || t('common.variable'),
                              })
                            : t('wsettings.env.markSecret', {
                                name: row.key || t('common.variable'),
                              })
                        }
                        title={row.secret ? t('wsettings.env.secretValue') : t('wsettings.env.markAsSecret')}
                        onClick={() => updateRow(row.uid, { secret: !row.secret })}
                      >
                        {row.secret ? <Lock size={11} /> : '—'}
                      </button>
                    </div>
                    <div className="project-env-center">
                      <Switch
                        small
                        checked={row.enabled}
                        onChange={(enabled) => updateRow(row.uid, { enabled })}
                        label={t('wsettings.env.enable', { name: row.key || t('common.variable') })}
                      />
                    </div>
                    <div className="project-env-row-actions">
                      {draft.id && row.key.trim() ? (
                        <button
                          type="button"
                          className="project-row-sync"
                          aria-label={t('wsettings.env.syncVarAria', {
                            name: row.key,
                          })}
                          title={t('wsettings.env.syncRowTitle')}
                          onClick={() => openSync(row.key)}
                        >
                          <RefreshCw size={12} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="project-row-delete"
                        aria-label={t('wsettings.env.deleteVarAria', {
                          name: row.key || t('common.variable'),
                        })}
                        title={t('wsettings.env.deleteVarTitle')}
                        onClick={() => removeRow(row.uid)}
                      >
                        <Trash size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}

              <div className="project-callout">
                <Lock size={12} />
                {t('wsettings.env.masked')}
              </div>

              <div className="project-preview">
                <div className="project-preview-head">
                  <Globe size={11} />
                  {t('wsettings.env.resolved', {
                    name: previewEnvironment?.name ?? t('wsettings.env.noEnvLower'),
                  })}
                </div>
                <div className="project-preview-url">
                  {tokenPrefix ? (
                    <span className="project-preview-path">{tokenPrefix}</span>
                  ) : null}
                  {tokenMatch ? (
                    <span className="project-preview-var">{tokenMatch[0]}</span>
                  ) : null}
                  {tokenMatch ? <span className="project-preview-arrow">→</span> : null}
                  <span
                    className={`project-preview-res ${tokenMatch && !tokenValue ? 'missing' : ''}`}
                  >
                    {tokenMatch ? (tokenValue ?? tokenMatch[0]) : resolvedUrl}
                  </span>
                  {tokenSuffix ? (
                    <span className="project-preview-path">{tokenSuffix}</span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="project-env-actions">
              <button type="button" className="project-add-var" onClick={addRow}>
                <Plus size={11} />
                {t('wsettings.env.addVariable')}
              </button>
              <button
                type="button"
                className="project-env-import-trigger"
                onClick={() => setImportOpen(true)}
              >
                <FileDown size={11} />
                {t('wsettings.env.import')}
              </button>
            </div>
          </div>

          <Modal
            open={importOpen}
            onClose={closeImport}
            title={t('wsettings.env.importTitle')}
            subtitle={t('wsettings.env.importDesc', {
              name: draft.name.trim() || t('wsettings.env.untitled'),
            })}
            width={540}
            className="project-env-import-modal"
            footer={
              <>
                <button type="button" className="btn btn-ghost" onClick={closeImport}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!imported.entries.length}
                  onClick={applyImport}
                >
                  {imported.entries.length
                    ? t('wsettings.env.importConfirm', { count: imported.entries.length })
                    : t('wsettings.env.importAction')}
                </button>
              </>
            }
          >
            <div className="project-env-import-body">
              <textarea
                className="project-env-import-text"
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                placeholder={t('wsettings.env.importPlaceholder')}
                aria-label={t('wsettings.env.importTitle')}
                spellCheck={false}
                autoFocus
              />

              <div className="project-env-import-meta">
                <span className="project-env-import-count">
                  {imported.entries.length
                    ? t('wsettings.env.importCount', { count: imported.entries.length })
                    : t('wsettings.env.importNothing')}
                </span>
                {importConflicts ? (
                  <span className="project-env-import-badge">
                    {t('wsettings.env.importConflict', { count: importConflicts })}
                  </span>
                ) : null}
                {imported.ignored ? (
                  <span className="project-env-import-ignored">
                    {t('wsettings.env.importIgnored', { count: imported.ignored })}
                  </span>
                ) : null}
              </div>

              <div className="project-env-import-list">
                {imported.entries.length ? (
                  imported.entries.map((entry, index) => {
                    const conflict = importKeys.has(entry.key);
                    return (
                      <div
                        key={`${entry.key}-${index}`}
                        className={`project-env-import-row ${conflict ? 'is-conflict' : ''}`}
                      >
                        <span className="project-env-import-key">{entry.key}</span>
                        <span
                          className={`project-env-import-value ${entry.value ? '' : 'is-empty'}`}
                        >
                          {entry.value || t('wsettings.env.importEmptyValue')}
                        </span>
                        <span
                          className={`project-env-import-tag ${conflict ? 'is-overwrite' : ''}`}
                        >
                          {conflict
                            ? t('wsettings.env.importOverwrite')
                            : t('wsettings.env.importNew')}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="project-env-import-empty">
                    {importText.trim()
                      ? t('wsettings.env.importNothing')
                      : t('wsettings.env.importPreviewEmpty')}
                  </div>
                )}
              </div>

              <p className="project-env-import-hint">{t('wsettings.env.importHint')}</p>
            </div>
          </Modal>
          <Modal
            open={Boolean(sync)}
            onClose={() => {
              if (!syncing) setSync(null);
            }}
            title={t('wsettings.env.syncTitle')}
            subtitle={
              sync?.singleKey
                ? t('wsettings.env.syncDescSingle', {
                    name: draft.name.trim() || t('wsettings.env.untitled'),
                    key: sync.singleKey,
                  })
                : t('wsettings.env.syncDesc', {
                    name: draft.name.trim() || t('wsettings.env.untitled'),
                  })
            }
            width={520}
            className="project-env-sync-modal"
            footer={
              sync ? (
                <>
                  <span className="project-env-sync-summary">
                    {t('wsettings.env.syncSummary', {
                      vars: syncKeys.length,
                      envs: syncTargets.length,
                      added: syncEffect.added,
                      overwritten: syncEffect.overwritten,
                    })}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={syncing}
                    onClick={() => setSync(null)}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={syncing || !syncKeys.length || !syncTargets.length}
                    onClick={() => void confirmSync()}
                  >
                    {syncing
                      ? t('wsettings.env.syncRunning')
                      : t('wsettings.env.syncConfirm')}
                  </button>
                </>
              ) : undefined
            }
          >
            {sync && syncSource ? (
              <div className="project-env-sync-body">
                <div>
                  <div className="project-env-sync-label">{t('wsettings.env.syncTargetsLabel')}</div>
                  <div className="project-env-sync-scope">
                    <Segmented
                      ariaLabel={t('wsettings.env.syncTargetsLabel')}
                      value={sync.scope}
                      onChange={(scope) =>
                        setSync((previous) => (previous ? { ...previous, scope } : previous))
                      }
                      options={[
                        {
                          id: 'group',
                          label: t('wsettings.env.syncScopeGroup', { count: syncGroupCount }),
                        },
                        {
                          id: 'all',
                          label: t('wsettings.env.syncScopeAll', { count: syncOthers.length }),
                        },
                        {
                          id: 'custom',
                          label: t('wsettings.env.syncScopeCustom', { count: sync.custom.size }),
                        },
                      ]}
                    />
                  </div>
                  {sync.scope === 'custom' ? (
                    syncOthers.length ? (
                      <div className="project-env-sync-envs">
                        {syncOthers.map((environment) => {
                          const on = sync.custom.has(environment.id);
                          return (
                            <button
                              key={environment.id}
                              type="button"
                              className={`project-env-sync-env ${on ? 'is-on' : ''}`}
                              aria-pressed={on}
                              onClick={() => {
                                const custom = new Set(sync.custom);
                                if (custom.has(environment.id)) custom.delete(environment.id);
                                else custom.add(environment.id);
                                setSync({ ...sync, custom });
                              }}
                            >
                              <span className={`project-env-sync-check ${on ? 'is-on' : ''}`}>
                                <Check size={10} strokeWidth={2.4} />
                              </span>
                              <span className="project-env-sync-env-name">{environment.name}</span>
                              <span className="project-env-sync-env-group">
                                {syncGroupLabel(environment)}
                              </span>
                              <span className="project-env-sync-env-meta">
                                {t('common.vars', { count: environment.variables.length })}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="project-env-sync-empty">
                        {t('wsettings.env.syncNoTargets')}
                      </div>
                    )
                  ) : syncTargets.length ? (
                    <div className="project-env-sync-targets">
                      <span>
                        {sync.scope === 'group'
                          ? t('wsettings.env.syncGroupLabel', { group: syncGroupLabel(syncSource) })
                          : t('wsettings.env.syncAllLabel')}
                      </span>
                      {syncTargets.map((target) => (
                        <span key={target.id} className="project-env-sync-chip">
                          {target.name}
                          <span>{target.variables.length}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="project-env-sync-empty">
                      {sync.scope === 'group'
                        ? t('wsettings.env.syncGroupEmpty', { group: syncGroupLabel(syncSource) })
                        : t('wsettings.env.syncNoTargets')}
                    </div>
                  )}
                </div>
                <div>
                  {sync.singleKey ? (
                    <>
                      <div className="project-env-sync-vars">
                        {draft.rows
                          .filter((row) => row.key === sync.singleKey)
                          .map((row) => syncVarRow(row, true))}
                      </div>
                      <div className="project-env-sync-single-note">
                        {t('wsettings.env.syncSingleNote')}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="project-env-sync-list-head">
                        <div className="project-env-sync-label">
                          {t('wsettings.env.syncVarsLabel')}
                        </div>
                        <button
                          type="button"
                          className="project-env-sync-toggle-all"
                          onClick={() =>
                            setSync({
                              ...sync,
                              picked: allPicked ? new Set() : new Set(syncableKeys),
                            })
                          }
                        >
                          {allPicked
                            ? t('wsettings.env.syncSelectNone')
                            : t('wsettings.env.syncSelectAll')}
                        </button>
                      </div>
                      <div className="project-env-sync-vars">
                        {syncableRows.map((row) => syncVarRow(row, false))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : null}
          </Modal>
        </>
      ) : (
        <EmptyState
          compact
          icon={<Globe size={18} />}
          title={t('wsettings.env.empty.title')}
          description={t('wsettings.env.empty.desc')}
          action={
            <button type="button" className="btn btn-primary" onClick={() => void createEnvironment()}>
              <Plus size={12} />
              {t('wsettings.env.create')}
            </button>
          }
        />
      )}

      <p className="project-env-footnote">
        {t('wsettings.env.footnotePre')}{' '}
        <code>
          {root
            ? `${root}/workspaces/${data.workspace.slug}`
            : t('wsettings.env.yourWorkspace')}
        </code>
        {t('wsettings.env.footnotePost')}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Version control                                                     */
/* ------------------------------------------------------------------ */

function changeTone(status: string): string {
  const value = status.trim().toUpperCase();
  if (value.includes('?')) return 'untracked';
  if (value.startsWith('A')) return 'added';
  if (value.startsWith('D')) return 'deleted';
  if (value.startsWith('M')) return 'modified';
  if (value.startsWith('R')) return 'renamed';
  return 'other';
}

function VersionControlSection() {
  const t = useT();
  const workspaceId = useApp((state) => state.data?.workspace.id);
  const openVersionPanel = useApp((state) => state.openVersionPanel);
  const closeWorkspaceSettings = useApp((state) => state.closeWorkspaceSettings);
  const toast = useApp((state) => state.toast);
  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    setRemote(null);
    let alive = true;
    api
      .versionRemoteStatus(workspaceId)
      .then((status) => {
        if (alive) setRemote(status);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [workspaceId]);

  const remoteUrl = remote?.remoteUrl ?? '';

  const saveRemote = async () => {
    if (!workspaceId || draft === null) return;
    const url = draft.trim();
    if (!url) return;
    setSaving(true);
    try {
      setRemote(await api.versionSetRemote(workspaceId, url));
      setDraft(null);
      toast('success', t('wsettings.vc.remoteSaved'));
    } catch (error) {
      toast('error', String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="project-section-view">
      <div className="project-section-head">
        <div>
          <h2>{t('wsettings.vc.title')}</h2>
          <p className="project-desc">{t('wsettings.vc.desc')}</p>
        </div>
      </div>

      <div className="project-card">
        <div className="project-card-head">
          <span>{t('version.title')}</span>
        </div>
        <div className="project-row">
          <div className="project-row-text">
            <b>{t('version.title')}</b>
            <span>{t('version.saveNote')}</span>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              closeWorkspaceSettings();
              openVersionPanel('changes');
            }}
          >
            {t('version.title')}
          </button>
        </div>
      </div>

      <div className="project-field">
        <label>{t('wsettings.vc.remoteLabel')}</label>
        <div className="project-path-card">
          <GitBranch size={14} />
          <code className={remoteUrl ? '' : 'empty'} title={remoteUrl || undefined}>
            {remoteUrl || t('wsettings.vc.remoteEmpty')}
          </code>
          <button
            type="button"
            className={remoteUrl ? 'btn btn-ghost' : 'btn btn-primary'}
            onClick={() => setDraft(remoteUrl)}
          >
            {remoteUrl ? t('wsettings.vc.remoteChange') : t('wsettings.vc.remoteSet')}
          </button>
        </div>
        <span className="project-field-hint">
          {remoteUrl ? t('wsettings.vc.remoteHint') : t('wsettings.vc.remoteHintEmpty')}
        </span>
      </div>

      <div className="project-callout">
        <Lock size={12} />
        {t('version.sensitiveCallout')}
      </div>

      <Modal
        open={draft !== null}
        onClose={() => setDraft(null)}
        title={t('wsettings.vc.remoteTitle')}
        subtitle={t('wsettings.vc.remoteDesc')}
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || !draft?.trim()}
              onClick={() => void saveRemote()}
            >
              {t('wsettings.vc.remoteSave')}
            </button>
          </>
        }
      >
        <input
          className="version-remote-input"
          value={draft ?? ''}
          placeholder={t('version.remoteUrlPlaceholder')}
          spellCheck={false}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
        />
        <p className="project-field-hint remote-support-hint">
          {t('wsettings.vc.remoteSupportHint')}
        </p>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Danger zone                                                         */
/* ------------------------------------------------------------------ */

function DangerZoneSection({
  data,
  workspacesCount,
  onClose,
}: {
  data: WorkspaceData;
  workspacesCount: number;
  onClose: () => void;
}) {
  const t = useT();
  const deleteWorkspace = useApp((state) => state.deleteWorkspace);
  const askConfirm = useApp((state) => state.askConfirm);
  const [deleting, setDeleting] = useState(false);
  const isLast = workspacesCount <= 1;

  const remove = async () => {
    if (isLast || deleting) return;
    const confirmed = await askConfirm({
      title: t('wsettings.danger.confirmTitle'),
      message: t('wsettings.danger.confirmMessage', { name: data.workspace.name }),
      confirmLabel: t('wsettings.danger.confirmLabel'),
      danger: true,
      requireText: data.workspace.name,
    });
    if (!confirmed) return;
    setDeleting(true);
    await deleteWorkspace(data.workspace.id);
    setDeleting(false);
    const stillExists = useApp.getState().workspaces.some(
      (workspace) => workspace.id === data.workspace.id,
    );
    if (!stillExists) onClose();
  };

  return (
    <div className="project-section-view">
      <h2>{t('wsettings.danger.title')}</h2>

      <div className="project-danger-card">
        <div>
          <h3>{t('wsettings.danger.deleteTitle')}</h3>
          <p>
            {t('wsettings.danger.deleteDescPre')}{' '}
            <strong>{data.workspace.name}</strong>{' '}
            {t('wsettings.danger.deleteDescPost')}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-danger"
          disabled={isLast || deleting}
          onClick={() => void remove()}
        >
          <Trash size={13} />
          {deleting ? t('wsettings.danger.deleting') : t('wsettings.danger.delete')}
        </button>
        {isLast ? (
          <p className="project-danger-note">{t('wsettings.danger.lastNote')}</p>
        ) : null}
      </div>

      <div className="project-notice subtle">
        <Info size={13} />
        <span>{t('wsettings.danger.confirmNote')}</span>
      </div>
    </div>
  );
}