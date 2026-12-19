import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  History,
  KeyRound,
  Layers,
  Lock,
  Upload,
  Download,
  X,
} from 'lucide-react';
import { api } from '../../api';
import { useApp } from '../../store';
import { useT, type MessageKey } from '../../i18n';
import { IconButton, MethodBadge, Modal, Spinner } from '../ui';
import type {
  ChangeEntity,
  ChangeKind,
  ChangeLevel,
  ConflictEntity,
  SensitiveFinding,
  SnapshotInfo,
  UpdatePreview,
  UpdateResolution,
} from '../../types';

const GROUPS: { level: ChangeLevel; key: MessageKey }[] = [
  { level: 'request', key: 'version.groupRequest' },
  { level: 'collection', key: 'version.groupCollection' },
  { level: 'project', key: 'version.groupProject' },
];

const KIND_KEY: Record<ChangeKind, MessageKey> = {
  add: 'version.kindAdd',
  mod: 'version.kindMod',
  del: 'version.kindDel',
  ren: 'version.kindRen',
};

const REASON_KEY: Record<SensitiveFinding['code'], MessageKey> = {
  'auth-token': 'version.reasonAuthToken',
  'auth-password': 'version.reasonAuthPassword',
  'auth-apikey': 'version.reasonAuthApikey',
  'header-token': 'version.reasonHeaderToken',
  'unmarked-secret': 'version.reasonUnmarkedSecret',
};

type Choice = 'mine' | 'theirs' | 'merge';

type PanelModal =
  | { kind: 'sensitive'; findings: SensitiveFinding[] }
  | { kind: 'push'; workspaces: string[] }
  | { kind: 'update'; preview: UpdatePreview; choices: Record<string, Choice> }
  | { kind: 'remote'; url: string }
  | { kind: 'restore'; snapshot: SnapshotInfo }
  | null;

function entityName(entity: ChangeEntity, t: ReturnType<typeof useT>): string {
  return entity.name === 'project' ? t('version.projectSettings') : entity.name;
}

function entityContext(entity: ChangeEntity, t: ReturnType<typeof useT>): string {
  if (entity.level === 'request') {
    return entity.collection ?? '';
  }
  if (entity.level === 'collection') {
    if (entity.cascade.length) {
      return t('version.containsRequests', { count: entity.cascade.length });
    }
    return entity.detail === 'folder' ? t('version.folder') : '';
  }
  return entity.detail === 'environment' ? t('version.environment') : '';
}

function EntityRow({
  entity,
  cascade = false,
}: {
  entity: ChangeEntity;
  cascade?: boolean;
}) {
  const t = useT();
  const context = entityContext(entity, t);
  return (
    <div className={`version-entity${cascade ? ' cascade' : ''}`}>
      <span className={`version-kind ${entity.kind}`}>{t(KIND_KEY[entity.kind] ?? 'version.kindMod')}</span>
      {entity.level === 'request' && entity.method ? (
        <MethodBadge method={entity.method} size="xs" />
      ) : entity.level === 'collection' ? (
        <Folder size={13} className="version-entity-icon" />
      ) : (
        <Layers size={13} className="version-entity-icon" />
      )}
      <span className="version-entity-name">{entityName(entity, t)}</span>
      {cascade ? (
        <span className="version-entity-context">{t('version.cascadeTag')}</span>
      ) : context ? (
        <span className="version-entity-context">{context}</span>
      ) : null}
    </div>
  );
}

function EntityGroups({ entities }: { entities: ChangeEntity[] }) {
  const t = useT();
  return (
    <>
      {GROUPS.map((group) => {
        const items = entities.filter((entity) => entity.level === group.level);
        if (!items.length) return null;
        return (
          <section className="version-group" key={group.level}>
            <div className="version-group-head">
              <span>{t(group.key)}</span>
              <span className="version-group-count">{items.length}</span>
            </div>
            {items.map((entity) => (
              <div key={entity.id}>
                <EntityRow entity={entity} />
                {entity.cascade.map((child) => (
                  <EntityRow key={child.id} entity={child} cascade />
                ))}
              </div>
            ))}
          </section>
        );
      })}
    </>
  );
}

function findingReason(finding: SensitiveFinding, t: ReturnType<typeof useT>) {
  return t(REASON_KEY[finding.code] ?? 'version.reasonUnmarkedSecret');
}

export function VersionPanel() {
  const t = useT();
  const open = useApp((state) => state.versionOpen);
  const tab = useApp((state) => state.versionTab);
  const changes = useApp((state) => state.versionChanges);
  const findings = useApp((state) => state.versionFindings);
  const snapshots = useApp((state) => state.versionSnapshots);
  const remote = useApp((state) => state.versionRemote);
  const loading = useApp((state) => state.versionLoading);
  const detail = useApp((state) => state.versionDetail);
  const data = useApp((state) => state.data);
  const root = useApp((state) => state.root);

  const closeVersionPanel = useApp((state) => state.closeVersionPanel);
  const setVersionTab = useApp((state) => state.setVersionTab);
  const refreshVersion = useApp((state) => state.refreshVersion);
  const refreshGit = useApp((state) => state.refreshGit);
  const openVersionSnapshot = useApp((state) => state.openVersionSnapshot);
  const closeVersionSnapshot = useApp((state) => state.closeVersionSnapshot);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const openRequest = useApp((state) => state.openRequest);
  const reloadWorkspace = useApp((state) => state.reloadWorkspace);
  const askConfirm = useApp((state) => state.askConfirm);
  const toast = useApp((state) => state.toast);

  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<PanelModal>(null);

  const workspaceId = data?.workspace.id;
  const changeCount = useMemo(
    () => changes.reduce((total, entity) => total + 1 + entity.cascade.length, 0),
    [changes],
  );
  const findingCount = findings.length;

  useEffect(() => {
    if (open) return;
    setMessage('');
    setBusy(false);
    setModal(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || modal) return;
      event.stopPropagation();
      closeVersionPanel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, modal, closeVersionPanel]);

  useEffect(() => {
    if (!open || !workspaceId) return;
    void refreshVersion(true);
  }, [open, workspaceId, refreshVersion]);

  if (!open || !data || !workspaceId) return null;

  const fixFinding = (finding?: SensitiveFinding) => {
    closeVersionPanel();
    if (finding?.requestId) {
      openRequest(finding.requestId);
      return;
    }
    openWorkspaceSettings('environments');
  };

  const openFolder = async () => {
    try {
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(root);
    } catch (error) {
      toast('error', String(error));
    }
  };

  const saveSnapshot = async (force = false) => {
    if (busy) return;
    setBusy(true);
    try {
      const outcome = await api.versionCommit(
        workspaceId,
        message.trim() || t('version.saved'),
        force,
      );
      if (outcome.blocked) {
        setModal({ kind: 'sensitive', findings: outcome.findings });
        return;
      }
      toast(
        outcome.committed ? 'success' : 'info',
        outcome.committed ? t('version.saved') : t('version.nothing'),
      );
      if (outcome.committed) {
        setMessage('');
        void refreshVersion(true);
        void refreshGit();
      }
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const restoreSnapshot = async (snapshot: SnapshotInfo) => {
    if (busy) return;
    setBusy(true);
    try {
      const outcome = await api.versionRestore(workspaceId, snapshot.hash);
      if (outcome.restored) {
        toast('success', t('version.restored'));
      } else {
        toast('info', t('version.nothing'));
      }
      closeVersionSnapshot();
      await reloadWorkspace();
      void refreshVersion(true);
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
      setModal(null);
    }
  };

  const askRestore = (snapshot: SnapshotInfo) => {
    setModal({ kind: 'restore', snapshot });
  };

  const checkUpdates = async () => {
    if (!remote?.configured) {
      setModal({ kind: 'remote', url: '' });
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const preview = await api.versionUpdatePreview(workspaceId);
      if (preview.error) {
        toast('error', preview.error);
        return;
      }
      if (!preview.available && !preview.entities.length) {
        toast('info', t('version.upToDate'));
        return;
      }
      const choices: Record<string, Choice> = {};
      for (const conflict of preview.conflicts) choices[conflict.id] = 'merge';
      setModal({ kind: 'update', preview, choices });
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const applyUpdate = async () => {
    if (!modal || modal.kind !== 'update' || busy) return;
    const resolutions: UpdateResolution[] = Object.entries(modal.choices).map(
      ([id, choice]) => ({ id, choice }),
    );
    setBusy(true);
    try {
      const outcome = await api.versionApplyUpdate(workspaceId, resolutions);
      toast('success', outcome.updated ? t('version.updateSuccess') : t('version.upToDate'));
      setModal(null);
      await reloadWorkspace();
      void refreshVersion(true);
    } catch (error) {
      const message = String(error);
      toast(
        'error',
        /merge|合并/i.test(message) ? t('version.mergeFailed') : message,
      );
    } finally {
      setBusy(false);
    }
  };

  const pushBackup = async (force = false) => {
    if (busy) return;
    if (!remote?.configured) {
      setModal({ kind: 'remote', url: '' });
      return;
    }
    setBusy(true);
    try {
      const outcome = await api.versionPush(force);
      if (outcome.needsConfirmation) {
        setModal({ kind: 'push', workspaces: outcome.workspaces });
        return;
      }
      if (outcome.pushed) {
        toast('success', t('version.pushSuccess'));
        setModal(null);
        void refreshVersion(true);
      }
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const saveRemote = async (url: string) => {
    setBusy(true);
    try {
      await api.versionSetRemote(url);
      toast('success', t('version.remoteSaved'));
      setModal(null);
      void refreshVersion(true);
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const tabs: { id: 'changes' | 'history' | 'sensitive'; label: string; count?: number }[] = [
    { id: 'changes', label: t('version.tabChanges'), count: changeCount || undefined },
    { id: 'history', label: t('version.tabHistory') },
    { id: 'sensitive', label: t('version.tabSensitive'), count: findingCount || undefined },
  ];

  return (
    <div className="version-layer">
      <div className="version-scrim" onMouseDown={closeVersionPanel} />
      <aside className="version-drawer" aria-label={t('version.title')}>
        <header className="version-head">
          <div className="version-head-icon">
            <History size={17} />
          </div>
          <div className="version-head-text">
            <b>{t('version.title')}</b>
            <span>
              {data.workspace.name} · {t('version.subtitle')}
            </span>
          </div>
          <IconButton
            label={t('common.close')}
            icon={<X size={14} />}
            onClick={closeVersionPanel}
          />
        </header>

        <div className="version-status">
          <span className={`version-state ${changeCount ? 'warn' : 'ok'}`}>
            {changeCount ? <AlertTriangle size={11} /> : <Check size={11} />}
            {changeCount
              ? t('version.statusChanges', { count: changeCount })
              : t('version.statusClean')}
          </span>
          <span className="version-status-sub">
            {t('version.statusDisk')}
            {remote?.behind ? ` · ${t('version.remoteNew')}` : ''}
          </span>
          <div className="version-actions">
            <button
              type="button"
              className="btn btn-primary version-action"
              onClick={() => void checkUpdates()}
              disabled={busy}
            >
              {busy ? <Spinner size={11} /> : <Download size={12} />}
              {t('version.update')}
              {remote?.behind ? <span className="version-badge">{remote.behind}</span> : null}
            </button>
            <button
              type="button"
              className="btn btn-ghost version-action"
              onClick={() => void pushBackup(false)}
              disabled={busy}
            >
              <Upload size={12} />
              {t('version.backup')}
            </button>
            <button
              type="button"
              className="icon-btn version-folder"
              title={t('version.openFolder')}
              onClick={() => void openFolder()}
            >
              <Folder size={14} />
            </button>
          </div>
        </div>

        <nav className="version-tabs">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`version-tab ${tab === item.id ? 'on' : ''}`}
              onClick={() => setVersionTab(item.id)}
            >
              {item.label}
              {item.count ? (
                <span className={`version-tab-count ${item.id === 'sensitive' ? 'hot' : ''}`}>
                  {item.count}
                </span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="version-body">
          {tab === 'changes' ? (
            changeCount ? (
              <>
                <div className="version-note">
                  <Check size={13} />
                  <span>{t('version.saveNote')}</span>
                </div>
                <EntityGroups entities={changes} />
              </>
            ) : (
              <div className="version-empty">
                <div className="version-empty-ring">
                  <Check size={23} />
                </div>
                <b>{t('version.emptyTitle')}</b>
                <p>{t('version.emptyBody')}</p>
              </div>
            )
          ) : null}

          {tab === 'history' ? (
            detail ? (
              <div className="version-detail">
                <div className="version-detail-head">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={closeVersionSnapshot}
                    title={t('version.tabHistory')}
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <span className="version-group-count">
                    {snapshots.find((snapshot) => snapshot.hash === detail.hash)?.shortHash ??
                      detail.hash.slice(0, 7)}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost version-action"
                    onClick={() => {
                      const snapshot = snapshots.find((item) => item.hash === detail.hash);
                      if (snapshot) askRestore(snapshot);
                    }}
                  >
                    <History size={12} />
                    {t('version.restore')}
                  </button>
                </div>
                <div className="version-snapshot-title">
                  {snapshots.find((snapshot) => snapshot.hash === detail.hash)?.subject ?? ''}
                </div>
                <div className="version-snapshot-meta">
                  {snapshots.find((snapshot) => snapshot.hash === detail.hash)?.author}
                  {' · '}
                  {snapshots.find((snapshot) => snapshot.hash === detail.hash)?.date}
                </div>
                <div className="version-section-label">
                  {t('version.snapshotContains')}
                  <span>{detail.entities.length}</span>
                </div>
                <EntityGroups entities={detail.entities} />
                <div className="version-callout">
                  <Lock size={13} />
                  <span>{t('version.restoreLatestHint')}</span>
                </div>
              </div>
            ) : loading && !snapshots.length ? (
              <div className="version-loading">
                <Spinner size={13} /> {t('version.loading')}
              </div>
            ) : snapshots.length ? (
              snapshots.map((snapshot) => (
                <button
                  key={snapshot.hash}
                  type="button"
                  className="version-snapshot"
                  onClick={() => void openVersionSnapshot(snapshot)}
                >
                  <span className="version-snapshot-main">
                    <span className="version-snapshot-subject">{snapshot.subject}</span>
                    <span className="version-snapshot-meta">
                      {snapshot.shortHash} · {snapshot.author} · {snapshot.date}
                    </span>
                  </span>
                  <ChevronRight size={13} className="version-chev" />
                </button>
              ))
            ) : (
              <div className="version-empty">
                <div className="version-empty-ring">
                  <History size={23} />
                </div>
                <b>{t('version.historyEmpty')}</b>
              </div>
            )
          ) : null}

          {tab === 'sensitive' ? (
            findingCount ? (
              <>
                <div className="version-banner">
                  <KeyRound size={17} />
                  <div>
                    <b>{t('version.sensitiveBanner', { count: findingCount })}</b>
                    <span>{t('version.sensitiveBannerHint')}</span>
                  </div>
                </div>
                {findings.map((finding) => (
                  <div className="version-finding" key={finding.id}>
                    <span className="version-finding-mark">!</span>
                    <div className="version-finding-main">
                      <b>
                        {finding.name} · {finding.field}
                      </b>
                      <span>
                        {finding.collection ? `${finding.collection} · ` : ''}
                        {findingReason(finding, t)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost version-action"
                      onClick={() => fixFinding(finding)}
                    >
                      {finding.requestId
                        ? t('version.openRequest')
                        : t('version.goSettings')}
                    </button>
                  </div>
                ))}
                <div className="version-callout">
                  <Lock size={13} />
                  <span>{t('version.sensitiveCallout')}</span>
                </div>
              </>
            ) : (
              <>
                <div className="version-empty">
                  <div className="version-empty-ring">
                    <Check size={23} />
                  </div>
                  <b>{t('version.sensitiveEmptyTitle')}</b>
                  <p>{t('version.sensitiveEmptyBody')}</p>
                </div>
                <div className="version-callout">
                  <Lock size={13} />
                  <span>{t('version.sensitiveCallout')}</span>
                </div>
              </>
            )
          ) : null}
        </div>

        {tab === 'changes' && changeCount ? (
          <footer className="version-foot">
            <div className="version-composer">
              <input
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder={t('version.savePlaceholder')}
                spellCheck={false}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void saveSnapshot(false);
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void saveSnapshot(false)}
                disabled={busy}
              >
                {busy ? <Spinner size={11} /> : null}
                {t('version.save')}
              </button>
            </div>
            <div className="version-foot-note">
              {t('version.saveFoot', { count: changeCount })}
            </div>
          </footer>
        ) : null}
      </aside>

      <Modal
        open={modal?.kind === 'sensitive'}
        onClose={() => setModal(null)}
        title={t('version.saveBlockedTitle', {
          count: modal?.kind === 'sensitive' ? modal.findings.length : 0,
        })}
        subtitle={t('version.saveBlockedDesc')}
        width={460}
        footer={
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                fixFinding(modal?.kind === 'sensitive' ? modal.findings[0] : undefined)
              }
            >
              {t('version.goSettings')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setModal(null);
                void saveSnapshot(true);
              }}
            >
              {t('version.saveAnyway')}
            </button>
          </>
        }
      >
        {modal?.kind === 'sensitive'
          ? modal.findings.map((finding) => (
              <div className="version-finding" key={finding.id}>
                <span className="version-finding-mark">!</span>
                <div className="version-finding-main">
                  <b>
                    {finding.name} · {finding.field}
                  </b>
                  <span>{findingReason(finding, t)}</span>
                </div>
              </div>
            ))
          : null}
      </Modal>

      <Modal
        open={modal?.kind === 'push'}
        onClose={() => setModal(null)}
        title={t('version.pushTitle')}
        subtitle={t('version.pushDesc', {
          count: modal?.kind === 'push' ? modal.workspaces.length : 0,
          list: modal?.kind === 'push' ? modal.workspaces.join(', ') : '',
        })}
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-primary" onClick={() => setModal(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void pushBackup(true)}
            >
              {t('version.pushConfirm')}
            </button>
          </>
        }
      >
        <span />
      </Modal>

      <Modal
        open={modal?.kind === 'update'}
        onClose={() => setModal(null)}
        title={t('version.updateTitle')}
        subtitle={
          modal?.kind === 'update'
            ? t('version.updateDesc', { count: modal.preview.available })
            : ''
        }
        width={520}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void applyUpdate()}
              disabled={busy}
            >
              {busy ? <Spinner size={11} /> : null}
              {t('version.applyUpdate')}
            </button>
          </>
        }
      >
        {modal?.kind === 'update' ? (
          <>
            <div className="version-callout">
              <Download size={13} />
              <span>
                {t('version.updateRepoWide', {
                  count: modal.preview.workspaces.length,
                })}
              </span>
            </div>
            <EntityGroups entities={modal.preview.entities} />
            {modal.preview.conflicts.map((conflict) => (
              <div className="version-conflict" key={conflict.id}>
                <div className="version-conflict-head">
                  <AlertTriangle size={13} />
                  <b>{conflict.name}</b>
                  <span>
                    {[conflict.workspace, conflict.collection]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <div className="version-conflict-choices">
                  {(
                    [
                      ['merge', 'version.conflictMerge', 'version.conflictMergeHint'],
                      ['mine', 'version.conflictMine', 'version.conflictMineHint'],
                      ['theirs', 'version.conflictTheirs', 'version.conflictTheirsHint'],
                    ] as [Choice, MessageKey, MessageKey][]
                  ).map(([choice, label, hint]) => (
                    <button
                      key={choice}
                      type="button"
                      className={`version-choice ${
                        modal.choices[conflict.id] === choice ? 'on' : ''
                      }`}
                      onClick={() =>
                        setModal({
                          ...modal,
                          choices: { ...modal.choices, [conflict.id]: choice },
                        })
                      }
                    >
                      <span className={`version-choice-dot ${choice}`} />
                      <span>
                        <b>{t(label)}</b>
                        <small>{t(hint)}</small>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </>
        ) : null}
      </Modal>

      <Modal
        open={modal?.kind === 'remote'}
        onClose={() => setModal(null)}
        title={t('version.setRemoteTitle')}
        subtitle={t('version.setRemoteDesc')}
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !(modal?.kind === 'remote' && modal.url.trim())}
              onClick={() => {
                if (modal?.kind === 'remote') void saveRemote(modal.url);
              }}
            >
              {t('version.saveRemote')}
            </button>
          </>
        }
      >
        <input
          className="version-input"
          value={modal?.kind === 'remote' ? modal.url : ''}
          placeholder={t('version.remoteUrlPlaceholder')}
          spellCheck={false}
          onChange={(event) =>
            setModal({ kind: 'remote', url: event.target.value })
          }
        />
      </Modal>

      <Modal
        open={modal?.kind === 'restore'}
        onClose={() => setModal(null)}
        title={t('version.restoreConfirmTitle')}
        subtitle={t('version.restoreConfirmDesc')}
        width={440}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                if (modal?.kind === 'restore') void restoreSnapshot(modal.snapshot);
              }}
            >
              {t('version.restore')}
            </button>
          </>
        }
      >
        <div className="version-snapshot-title">
          {modal?.kind === 'restore' ? modal.snapshot.subject : ''}
        </div>
      </Modal>
    </div>
  );
}