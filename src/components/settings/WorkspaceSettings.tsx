import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Copy,
  Droplet,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Info,
  Lock,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash,
  X,
  Zap,
} from 'lucide-react';
import { useApp } from '../../store';
import { collectCollections, findRequest, walkRequests } from '../../lib/tree';
import { enabledVariables, templateWithEnvironment } from '../../lib/wire';
import { relativeTime } from '../../lib/format';
import type {
  Environment,
  EnvironmentInput,
  EnvironmentVariable,
  WorkspaceData,
  WorkspaceSettingsSection,
} from '../../types';
import { EmptyState, IconButton, Spinner, Switch } from '../ui';
import {
  formatDate,
  revealPath,
  shortHash,
  useOverlayFocus,
  type SaveState,
} from './shared';
import { useT, type MessageKey } from '../../i18n';
import { WorkspaceHooksSection } from '../hooks/WorkspaceHooksSection';

const NAV_ITEMS: {
  id: WorkspaceSettingsSection;
  labelKey: MessageKey;
  icon: typeof SlidersHorizontal;
}[] = [
  { id: 'general', labelKey: 'wsettings.nav.general', icon: SlidersHorizontal },
  { id: 'environments', labelKey: 'wsettings.nav.environments', icon: Droplet },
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
  const [saveState, setSaveState] = useState<SaveState>('saved');

  const panelRef = useOverlayFocus(open, closeWorkspaceSettings);
  const reportSave = useCallback((value: SaveState) => setSaveState(value), []);

  useEffect(() => {
    if (open) setSaveState('saved');
  }, [open]);

  if (!open || !data) return null;

  const workspace = data.workspace;
  const workspacePath = data.dataDir || (root ? `${root}/workspaces/${workspace.slug}` : '~/.yame');
  const requestCount = walkRequests(data.tree).length;
  const collectionCount = collectCollections(data.tree).length;
  const environmentCount = data.environments.length;

  return createPortal(
    <div
      className="project-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeWorkspaceSettings();
      }}
    >
      <div
        ref={panelRef}
        className="project-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('wsettings.aria', { name: workspace.name })}
        tabIndex={-1}
      >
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
            <span className="project-local-pill">
              <i />
              {t('wsettings.local')}
            </span>
            <IconButton
              className="project-close"
              label={t('wsettings.close')}
              icon={<X size={14} />}
              onClick={closeWorkspaceSettings}
            />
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
                    <span className="project-nav-count">{environmentCount}</span>
                  ) : item.id === 'hooks' ? (
                    <span className="project-nav-count">{data.hooks?.length ?? 0}</span>
                  ) : null}
                </button>
              );
            })}
            <div className="project-nav-foot">
              {t('common.requestsCount', { count: requestCount })} ·{' '}
              {t('common.collectionsCount', { count: collectionCount })}
              <br />
              {t('wsettings.created', { date: formatDate(workspace.createdAt) })}
            </div>
          </nav>

          <section className="project-content">
            <div className="project-scroll" key={section}>
              {section === 'general' ? (
                <WorkspaceGeneralSection data={data} reportSave={reportSave} />
              ) : null}
              {section === 'environments' ? (
                <EnvironmentsSection data={data} reportSave={reportSave} />
              ) : null}
              {section === 'hooks' ? (
                <WorkspaceHooksSection data={data} reportSave={reportSave} />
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
          {saveState === 'saved' ? (
            <span className="project-foot-ok">
              <Check size={11} />
              {t('wsettings.footer.saved')}
            </span>
          ) : saveState === 'saving' ? (
            <span className="project-foot-saving">
              <Spinner size={10} />
              {t('wsettings.footer.saving')}
            </span>
          ) : (
            <span className="project-foot-saving">
              <i className="project-foot-dot" />
              {t('wsettings.footer.unsaved')}
            </span>
          )}
          <span className="project-foot-sep">·</span>
          <span>{t('wsettings.footer.yaml')}</span>
          <button type="button" className="project-done" onClick={closeWorkspaceSettings}>
            {t('wsettings.done')}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* General                                                             */
/* ------------------------------------------------------------------ */

function WorkspaceGeneralSection({
  data,
  reportSave,
}: {
  data: WorkspaceData;
  reportSave: (state: SaveState) => void;
}) {
  const t = useT();
  const workspace = data.workspace;
  const root = useApp((state) => state.root);
  const renameWorkspace = useApp((state) => state.renameWorkspace);
  const setActiveEnvironment = useApp((state) => state.setActiveEnvironment);
  const [name, setName] = useState(workspace.name);

  useEffect(() => {
    setName(workspace.name);
  }, [workspace.id, workspace.name]);

  const dataPath = data.dataDir || (root ? `${root}/workspaces/${workspace.slug}` : '~/.yame');
  const requestCount = walkRequests(data.tree).length;
  const collectionCount = collectCollections(data.tree).length;

  const commitName = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === workspace.name) {
      setName(workspace.name);
      return;
    }
    reportSave('saving');
    await renameWorkspace(workspace.id, trimmed);
    const current = useApp.getState().data?.workspace;
    setName(current && current.id === workspace.id ? current.name : workspace.name);
    reportSave('saved');
  };

  return (
    <div className="project-section-view">
      <h2>{t('wsettings.general.title')}</h2>
      <p className="project-desc">{t('wsettings.general.desc')}</p>

      <div className="project-field">
        <label htmlFor="workspace-name">{t('wsettings.general.name')}</label>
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
        <span className="project-field-hint">{t('wsettings.general.nameHint')}</span>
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
          <span>{t('wsettings.general.collections')}</span>
          <b>{collectionCount}</b>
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
              reportSave('saving');
              void setActiveEnvironment(event.target.value || null).finally(() =>
                reportSave('saved'),
              );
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

function EnvironmentsSection({
  data,
  reportSave,
}: {
  data: WorkspaceData;
  reportSave: (state: SaveState) => void;
}) {
  const t = useT();
  const root = useApp((state) => state.root);
  const activeTabId = useApp((state) => state.activeTabId);
  const revealedSecrets = useApp((state) => state.revealedSecrets);
  const toggleSecretVisibility = useApp((state) => state.toggleSecretVisibility);
  const setActiveEnvironment = useApp((state) => state.setActiveEnvironment);
  const deleteEnvironment = useApp((state) => state.deleteEnvironment);
  const askConfirm = useApp((state) => state.askConfirm);
  const [draft, setDraft] = useState<EnvDraft | null>(() => {
    const initial =
      data.environments.find((environment) => environment.id === data.workspace.activeEnvironmentId) ??
      data.environments[0] ??
      null;
    return initial ? fromEnvironment(initial) : null;
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(() => draft?.key ?? null);

  const draftRef = useRef<EnvDraft | null>(draft);
  draftRef.current = draft;
  const selectedRef = useRef<string | null>(selectedKey);
  selectedRef.current = selectedKey;

  const reportRef = useRef(reportSave);
  reportRef.current = reportSave;

  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Promise<Environment | null> | null>(null);
  const revisionRef = useRef(0);
  const savedRevisionRef = useRef(0);
  const activateOnCreateRef = useRef(false);
  const duplicatingRef = useRef(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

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
    reportRef.current('saving');
    const promise = useApp
      .getState()
      .saveEnvironment(payload)
      .then((saved) => {
        if (!saved) {
          reportRef.current('dirty');
          return null;
        }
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
        if (revisionRef.current === revision) {
          savedRevisionRef.current = revision;
          reportRef.current('saved');
        } else {
          reportRef.current('dirty');
        }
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
    reportRef.current('saved');
  };

  useEffect(() => {
    reportRef.current('saved');
  }, []);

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
    reportRef.current('dirty');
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
    reportRef.current('dirty');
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

      reportRef.current('saving');
      const saved = await useApp.getState().saveEnvironment({
        name,
        variables: variablesOf(source.rows),
        makeActive: false,
      });
      if (!saved) {
        reportRef.current('saved');
        return;
      }
      applyEnvironment(saved);
      reportRef.current('saved');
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
    reportRef.current('saving');
    await setActiveEnvironment(id);
    reportRef.current('saved');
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

  return (
    <div className="project-section-view">
      <h2>{t('wsettings.env.title')}</h2>
      <p className="project-desc">
        {t('wsettings.env.descPre')} <code>{'{{name}}'}</code>
        {t('wsettings.env.descPost')}
      </p>

      <div className="project-env-top">
        {environments.map((environment) => (
          <button
            key={environment.id}
            type="button"
            className={`project-env-tab ${selectedKey === environment.id ? 'on' : ''}`}
            onClick={() => void selectEnvironment(environment)}
          >
            <span className="project-env-tab-name">{environment.name}</span>
            <span className="project-env-tab-count">
              {t('common.vars', { count: environment.variables.length })}
            </span>
          </button>
        ))}
        {unsavedDraft ? (
          <button type="button" className="project-env-tab on" aria-current="true">
            <span className="project-env-tab-name">
              {unsavedDraft.name.trim() || t('wsettings.env.new')}
            </span>
            <span className="project-env-tab-count">
              {t('common.vars', { count: unsavedDraft.rows.length })}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          className="project-env-tab project-env-tab-add"
          aria-label={t('wsettings.env.new')}
          title={t('wsettings.env.new')}
          onClick={() => void createEnvironment()}
        >
          <Plus size={13} />
        </button>
        <button type="button" className="project-new-env" onClick={() => void createEnvironment()}>
          {t('wsettings.env.new')}
        </button>
      </div>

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
                <span className="project-active-pill">
                  <i />
                  {t('wsettings.env.active')}
                </span>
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
                  {storedEnvironment?.relPath || t('wsettings.env.notSaved')}
                </span>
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
              );
            })}

            <button type="button" className="project-add-var" onClick={addRow}>
              <Plus size={11} />
              {t('wsettings.env.addVariable')}
            </button>
          </div>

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
              {tokenPrefix ? <span className="project-preview-path">{tokenPrefix}</span> : null}
              {tokenMatch ? (
                <span className="project-preview-var">{tokenMatch[0]}</span>
              ) : null}
              {tokenMatch ? <span className="project-preview-arrow">→</span> : null}
              <span
                className={`project-preview-res ${tokenMatch && !tokenValue ? 'missing' : ''}`}
              >
                {tokenMatch ? (tokenValue ?? tokenMatch[0]) : resolvedUrl}
              </span>
              {tokenSuffix ? <span className="project-preview-path">{tokenSuffix}</span> : null}
            </div>
          </div>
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
  const root = useApp((state) => state.root);
  const gitStatus = useApp((state) => state.gitStatus);
  const gitLog = useApp((state) => state.gitLog);
  const gitAvailable = useApp((state) => state.gitAvailable);
  const autoCommit = useApp((state) => state.config.git.autoCommit);
  const patchConfig = useApp((state) => state.patchConfig);
  const refreshGit = useApp((state) => state.refreshGit);
  const commitGit = useApp((state) => state.commitGit);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const available = gitStatus?.available ?? gitAvailable;
  const initialized = Boolean(gitStatus?.initialized);
  const changes = gitStatus?.changes ?? [];
  const clean = gitStatus?.clean ?? true;
  const lastCommit = gitStatus?.lastCommit;
  const commits = gitLog.slice(0, 8);

  const onRefresh = async () => {
    setBusy(true);
    await refreshGit();
    setBusy(false);
  };

  const onCommit = async () => {
    const trimmed = message.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    await commitGit(trimmed);
    setBusy(false);
    setMessage('');
  };

  return (
    <div className="project-section-view">
      <div className="project-section-head">
        <div>
          <h2>{t('wsettings.vc.title')}</h2>
          <p className="project-desc">{t('wsettings.vc.desc')}</p>
        </div>
        <div className="project-inline-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void onRefresh()}>
            <RefreshCw size={12} className={busy ? 'project-spin' : undefined} />
            {t('common.refresh')}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, t('settings.dataFolder.heading'))}
          >
            <FolderOpen size={12} />
            {t('wsettings.vc.openFolder')}
          </button>
        </div>
      </div>

      {!available ? (
        <div className="project-notice">
          <Info size={14} />
          <div>
            <b>{t('wsettings.vc.gitUnavailable')}</b>
            <span>{t('wsettings.vc.installGit')}</span>
          </div>
        </div>
      ) : !initialized ? (
        <div className="project-notice">
          <GitBranch size={14} />
          <div>
            <b>{t('wsettings.vc.noRepo')}</b>
            <span>{t('wsettings.vc.noRepoDesc')}</span>
          </div>
        </div>
      ) : null}

      <div className="project-vc-overview">
        <span className="project-branch-pill">
          <GitBranch size={12} />
          {gitStatus?.branch ?? '—'}
        </span>
        <span className={`project-status-chip ${clean ? 'clean' : 'dirty'}`}>
          <i />
          {gitStatus
            ? clean
              ? t('wsettings.vc.clean')
              : t('common.changes', { count: changes.length })
            : t('wsettings.vc.checking')}
        </span>
        {gitStatus && (gitStatus.ahead > 0 || gitStatus.behind > 0) ? (
          <span className="project-status-chip neutral">
            {gitStatus.ahead > 0 ? `↑ ${gitStatus.ahead}` : ''}
            {gitStatus.ahead > 0 && gitStatus.behind > 0 ? ' ' : ''}
            {gitStatus.behind > 0 ? `↓ ${gitStatus.behind}` : ''}
          </span>
        ) : null}
        {lastCommit ? (
          <span className="project-last-commit" title={lastCommit.subject}>
            <Check size={11} />
            {shortHash(lastCommit.hash)} · {relativeTime(lastCommit.date)}
          </span>
        ) : null}
      </div>

      <div className="project-row">
        <div className="project-row-text">
          <b>{t('wsettings.vc.autoCommit')}</b>
          <span>{t('wsettings.vc.autoCommitDesc')}</span>
        </div>
        <Switch
          checked={autoCommit}
          onChange={(value) => patchConfig({ git: { autoCommit: value } })}
          label={t('wsettings.vc.autoCommitLabel')}
        />
      </div>

      <div className="project-card">
        <div className="project-card-head">
          <span>{t('wsettings.vc.changesTitle')}</span>
          <span className="project-card-count">{changes.length}</span>
        </div>
        {changes.length ? (
          changes.map((change) => (
            <div className="project-change" key={`${change.path}-${change.status}-${change.staged}`}>
              <span className={`project-change-badge ${changeTone(change.status)}`}>
                {change.status.trim() || 'M'}
              </span>
              <span className="project-change-path" title={change.path}>
                {change.path}
              </span>
              {change.staged ? (
                <span className="project-change-staged">{t('wsettings.vc.staged')}</span>
              ) : null}
            </div>
          ))
        ) : (
          <div className="project-empty-row">
            <Check size={12} />
            {t('wsettings.vc.cleanTree')}
          </div>
        )}
      </div>

      <form
        className="project-commit-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onCommit();
        }}
      >
        <input
          className="project-input"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder={t('wsettings.vc.commitPlaceholder')}
          aria-label={t('wsettings.vc.commitAria')}
          disabled={!available || !initialized}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!available || !initialized || !message.trim() || busy}
        >
          {t('wsettings.vc.commitButton')}
        </button>
      </form>

      <div className="project-card">
        <div className="project-card-head">
          <span>{t('wsettings.vc.recent')}</span>
          <span className="project-card-count">{commits.length}</span>
        </div>
        {commits.length ? (
          commits.map((commit) => (
            <div className="project-commit-row" key={commit.hash}>
              <div className="project-commit-subject" title={commit.subject}>
                {commit.subject}
              </div>
              <div className="project-commit-meta">
                <code>{shortHash(commit.hash)}</code>
                <span>{commit.author}</span>
                <span>{relativeTime(commit.date)}</span>
              </div>
            </div>
          ))
        ) : (
          <div className="project-empty-row">
            <GitCommitHorizontal size={12} />
            {t('wsettings.vc.noCommits')}
          </div>
        )}
      </div>

      <div className="project-callout">
        <Lock size={12} />
        {t('wsettings.vc.secretsIgnored')} <code>.gitignore</code>.
      </div>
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
      <p className="project-desc">{t('wsettings.danger.desc')}</p>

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