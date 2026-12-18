import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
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
  plural,
  revealPath,
  shortHash,
  useOverlayFocus,
  type SaveState,
} from './shared';

const NAV_ITEMS: {
  id: WorkspaceSettingsSection;
  label: string;
  icon: typeof SlidersHorizontal;
}[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'environments', label: 'Environments', icon: Droplet },
  { id: 'git', label: 'Version control', icon: GitBranch },
  { id: 'danger', label: 'Danger zone', icon: Trash },
];

export function WorkspaceSettings() {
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
        aria-label={`${workspace.name} workspace settings`}
        tabIndex={-1}
      >
        <header className="project-head">
          <div className="project-avatar" aria-hidden="true">
            {workspace.name.trim().charAt(0).toUpperCase() || 'W'}
          </div>
          <div className="project-head-text">
            <h1>{workspace.name}</h1>
            <p>
              Workspace settings · <b>{workspacePath}</b>
            </p>
          </div>
          <div className="project-head-right">
            <span className="project-local-pill">
              <i />
              Local
            </span>
            <IconButton
              className="project-close"
              label="Close workspace settings"
              icon={<X size={14} />}
              onClick={closeWorkspaceSettings}
            />
          </div>
        </header>

        <div className="project-body">
          <nav className="project-nav" aria-label="Workspace settings sections">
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
                  <span>{item.label}</span>
                  {item.id === 'environments' ? (
                    <span className="project-nav-count">{environmentCount}</span>
                  ) : null}
                </button>
              );
            })}
            <div className="project-nav-foot">
              {requestCount} {plural(requestCount, 'request')} · {collectionCount}{' '}
              {plural(collectionCount, 'collection')}
              <br />
              Created {formatDate(workspace.createdAt)}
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
              All changes saved
            </span>
          ) : saveState === 'saving' ? (
            <span className="project-foot-saving">
              <Spinner size={10} />
              Saving changes…
            </span>
          ) : (
            <span className="project-foot-saving">
              <i className="project-foot-dot" />
              Unsaved changes
            </span>
          )}
          <span className="project-foot-sep">·</span>
          <span>Plain YAML · ready for Git</span>
          <button type="button" className="project-done" onClick={closeWorkspaceSettings}>
            Done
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
      <h2>General</h2>
      <p className="project-desc">Identity and defaults for this workspace.</p>

      <div className="project-field">
        <label htmlFor="workspace-name">Workspace name</label>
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
        <span className="project-field-hint">
          Renames the folder on disk. Tabs stay exactly where they are.
        </span>
      </div>

      <div className="project-field">
        <label>Data path</label>
        <div className="project-path-card">
          <FolderOpen size={14} />
          <code title={dataPath}>{dataPath}</code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(dataPath, 'workspace folder')}
          >
            Reveal
          </button>
        </div>
      </div>

      <div className="project-stats">
        <div className="project-stat">
          <span>Requests</span>
          <b>{requestCount}</b>
        </div>
        <div className="project-stat">
          <span>Collections</span>
          <b>{collectionCount}</b>
        </div>
        <div className="project-stat">
          <span>Environments</span>
          <b>{data.environments.length}</b>
        </div>
      </div>

      <div className="project-field">
        <label htmlFor="workspace-active-env">Active environment</label>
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
            <option value="">No environment</option>
            {data.environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </select>
          <ChevronDown size={12} aria-hidden="true" />
        </div>
        <span className="project-field-hint">
          Used whenever Yame resolves <code>{'{{variable}}'}</code> placeholders.
        </span>
      </div>

      <div className="project-field">
        <label>Created</label>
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

function emptyDraft(): EnvDraft {
  return {
    key: `draft-${crypto.randomUUID()}`,
    name: 'New environment',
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
  const nameInputRef = useRef<HTMLInputElement>(null);

  const startSave = useCallback(async (): Promise<Environment | null> => {
    if (inFlightRef.current) return inFlightRef.current;
    const current = draftRef.current;
    if (!current) return null;
    const revision = revisionRef.current;
    const payload: EnvironmentInput = {
      id: current.id,
      name: current.name.trim() || 'Untitled environment',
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
    const next = emptyDraft();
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
      title: 'Delete environment?',
      message: isActive
        ? `“${latest.name || 'Untitled environment'}” is the active environment. Yame will switch to another one. Its variables will be removed permanently.`
        : `“${latest.name || 'Untitled environment'}” and all of its variables will be removed permanently.`,
      confirmLabel: 'Delete environment',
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
          name: draft.name || 'Untitled environment',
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
      <h2>Environments</h2>
      <p className="project-desc">
        Variables are substituted wherever you type <code>{'{{name}}'}</code>.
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
              {environment.variables.length} {plural(environment.variables.length, 'var')}
            </span>
          </button>
        ))}
        {unsavedDraft ? (
          <button type="button" className="project-env-tab on" aria-current="true">
            <span className="project-env-tab-name">
              {unsavedDraft.name.trim() || 'New environment'}
            </span>
            <span className="project-env-tab-count">
              {unsavedDraft.rows.length} {plural(unsavedDraft.rows.length, 'var')}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          className="project-env-tab project-env-tab-add"
          aria-label="New environment"
          title="New environment"
          onClick={() => void createEnvironment()}
        >
          <Plus size={13} />
        </button>
        <button type="button" className="project-new-env" onClick={() => void createEnvironment()}>
          New environment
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
                aria-label="Environment name"
                spellCheck={false}
                autoComplete="off"
              />
              {draft.id && data.workspace.activeEnvironmentId === draft.id ? (
                <span className="project-active-pill">
                  <i />
                  Active
                </span>
              ) : null}
              <div className="project-env-head-right">
                {draft.id && data.workspace.activeEnvironmentId !== draft.id ? (
                  <button
                    type="button"
                    className="project-env-activate"
                    onClick={() => void activateDraft()}
                  >
                    Set active
                  </button>
                ) : null}
                <span className="project-env-path" title={storedEnvironment?.relPath}>
                  {storedEnvironment?.relPath || 'Not saved yet'}
                </span>
                <IconButton
                  size="sm"
                  label="Delete environment"
                  icon={<Trash size={13} />}
                  onClick={() => void removeEnvironment()}
                />
              </div>
            </div>

            <div className="project-env-hrow">
              <span>Variable</span>
              <span>Value</span>
              <span className="project-env-center">Secret</span>
              <span className="project-env-center">On</span>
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
                    placeholder="variable"
                    aria-label="Variable name"
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <div className="project-env-value-wrap">
                    <input
                      className="project-env-input"
                      type={row.secret && !revealed ? 'password' : 'text'}
                      value={row.value}
                      onChange={(event) => updateRow(row.uid, { value: event.target.value })}
                      placeholder="value"
                      aria-label={`Value for ${row.key || 'variable'}`}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    {row.secret ? (
                      <button
                        type="button"
                        className="project-eye-btn"
                        aria-label={revealed ? 'Hide secret value' : 'Reveal secret value'}
                        title={revealed ? 'Hide secret value' : 'Reveal secret value'}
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
                          ? `Mark ${row.key || 'variable'} as not secret`
                          : `Mark ${row.key || 'variable'} as secret`
                      }
                      title={row.secret ? 'Secret value' : 'Mark as secret'}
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
                      label={`Enable ${row.key || 'variable'}`}
                    />
                  </div>
                  <button
                    type="button"
                    className="project-row-delete"
                    aria-label={`Delete ${row.key || 'variable'}`}
                    title="Delete variable"
                    onClick={() => removeRow(row.uid)}
                  >
                    <Trash size={12} />
                  </button>
                </div>
              );
            })}

            <button type="button" className="project-add-var" onClick={addRow}>
              <Plus size={11} />
              Add variable
            </button>
          </div>

          <div className="project-callout">
            <Lock size={12} />
            Secret values are masked in the interface and excluded from Git.
          </div>

          <div className="project-preview">
            <div className="project-preview-head">
              <Globe size={11} />
              Resolved with {previewEnvironment?.name ?? 'no environment'}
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
          title="No environments yet"
          description="Environments hold variables like base URLs and tokens. Create one to use {{placeholders}} in requests."
          action={
            <button type="button" className="btn btn-primary" onClick={() => void createEnvironment()}>
              <Plus size={12} />
              Create environment
            </button>
          }
        />
      )}

      <p className="project-env-footnote">
        Environment files live under <code>{root ? `${root}/workspaces/${data.workspace.slug}` : 'your workspace'}</code>.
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
          <h2>Version control</h2>
          <p className="project-desc">
            Your data is plain YAML in a local Git repository. Nothing leaves this Mac.
          </p>
        </div>
        <div className="project-inline-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void onRefresh()}>
            <RefreshCw size={12} className={busy ? 'project-spin' : undefined} />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, 'data folder')}
          >
            <FolderOpen size={12} />
            Open data folder
          </button>
        </div>
      </div>

      {!available ? (
        <div className="project-notice">
          <Info size={14} />
          <div>
            <b>Git is not available</b>
            <span>
              Install Git to track history. Yame keeps saving your data to disk either way.
            </span>
          </div>
        </div>
      ) : !initialized ? (
        <div className="project-notice">
          <GitBranch size={14} />
          <div>
            <b>No repository yet</b>
            <span>Yame initializes a local repository the next time it writes data.</span>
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
              ? 'Clean'
              : `${changes.length} ${plural(changes.length, 'change')}`
            : 'Checking…'}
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
          <b>Auto-commit</b>
          <span>Commit automatically a couple of seconds after each save.</span>
        </div>
        <Switch
          checked={autoCommit}
          onChange={(value) => patchConfig({ git: { autoCommit: value } })}
          label="Auto-commit changes"
        />
      </div>

      <div className="project-card">
        <div className="project-card-head">
          <span>Changes</span>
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
              {change.staged ? <span className="project-change-staged">staged</span> : null}
            </div>
          ))
        ) : (
          <div className="project-empty-row">
            <Check size={12} />
            Working tree clean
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
          placeholder="Commit message"
          aria-label="Commit message"
          disabled={!available || !initialized}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!available || !initialized || !message.trim() || busy}
        >
          Commit changes
        </button>
      </form>

      <div className="project-card">
        <div className="project-card-head">
          <span>Recent commits</span>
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
            No commits yet
          </div>
        )}
      </div>

      <div className="project-callout">
        <Lock size={12} />
        Secret environments are ignored by Git through <code>.gitignore</code>.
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
  const deleteWorkspace = useApp((state) => state.deleteWorkspace);
  const askConfirm = useApp((state) => state.askConfirm);
  const [deleting, setDeleting] = useState(false);
  const isLast = workspacesCount <= 1;

  const remove = async () => {
    if (isLast || deleting) return;
    const confirmed = await askConfirm({
      title: 'Delete workspace?',
      message: `This permanently removes “${data.workspace.name}”, including its collections, requests, environments and history. This cannot be undone.`,
      confirmLabel: 'Delete workspace',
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
      <h2>Danger zone</h2>
      <p className="project-desc">Irreversible actions. Take a breath first.</p>

      <div className="project-danger-card">
        <div>
          <h3>Delete this workspace</h3>
          <p>
            Removes <strong>{data.workspace.name}</strong> and every file under its folder. Yame
            switches to another workspace automatically.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-danger"
          disabled={isLast || deleting}
          onClick={() => void remove()}
        >
          <Trash size={13} />
          {deleting ? 'Deleting…' : 'Delete workspace'}
        </button>
        {isLast ? (
          <p className="project-danger-note">
            This is your only workspace. Create another one before deleting this.
          </p>
        ) : null}
      </div>

      <div className="project-notice subtle">
        <Info size={13} />
        <span>
          Typing the workspace name is required to confirm. Removed data cannot be recovered.
        </span>
      </div>
    </div>
  );
}