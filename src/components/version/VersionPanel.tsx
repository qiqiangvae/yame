import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  Filter,
  Folder,
  GitBranch,
  History,
  Layers,
  Plus,
  Search,
  Shield,
  Upload,
  Workflow,
} from 'lucide-react';
import { api } from '../../api';
import { findNode } from '../../lib/tree';
import { useApp } from '../../store';
import { getLanguageTag, useT, type MessageKey } from '../../i18n';
import { MethodBadge, Modal, SearchField, Spinner, WindowBar } from '../ui';
import { useExitPresence } from '../../hooks/useExitPresence';
import type {
  BranchInfo,
  ChangeEntity,
  ChangeKind,
  ChangeLevel,
  DiffRow,
  EntityDiff,
  RestorePreview,
  SensitiveFinding,
  SnapshotInfo,
  UpdatePreview,
  UpdateResolution,
} from '../../types';

const GROUPS: { level: ChangeLevel; key: MessageKey }[] = [
  { level: 'request', key: 'version.groupRequest' },
  { level: 'flow', key: 'version.groupFlow' },
  { level: 'folder', key: 'version.groupFolder' },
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

const SECTION_KEY: Record<string, MessageKey> = {
  基本信息: 'version.diffBasic',
  查询参数: 'version.diffParams',
  请求头: 'version.diffHeaders',
  请求体: 'version.diffBody',
  认证: 'version.diffAuth',
  Hooks: 'version.diffHooks',
  环境信息: 'version.diffEnvInfo',
  环境变量: 'version.diffEnvVars',
  文件夹信息: 'version.diffFolder',
  项目设置: 'version.diffWorkspace',
  文件内容: 'version.diffFile',
};

const FIELD_KEY: Record<string, MessageKey> = {
  名称: 'version.fieldName',
  方法: 'version.fieldMethod',
  地址: 'version.fieldUrl',
  说明: 'version.fieldDocs',
  类型: 'version.fieldType',
  文件路径: 'version.fieldFilePath',
  文件名: 'version.fieldFileName',
  用户名: 'version.fieldUsername',
  密码: 'version.fieldPassword',
  添加到: 'version.fieldAddTo',
  排序: 'version.fieldOrder',
  颜色: 'version.fieldColor',
  停用的全局Hooks: 'version.fieldDisabledHooks',
  '停用的全局 Hooks': 'version.fieldDisabledHooks',
  Token: 'version.fieldToken',
  Key: 'version.fieldKey',
  Value: 'version.fieldValue',
};

const SUFFIX_KEY: Record<string, MessageKey> = {
  启用: 'version.fieldEnabled',
  敏感值: 'version.fieldSecret',
  类型: 'version.fieldType',
  文件路径: 'version.fieldFilePath',
  文件名: 'version.fieldFileName',
  脚本: 'version.fieldScript',
  时机: 'version.fieldTiming',
  请求: 'version.fieldRequest',
  提取: 'version.fieldExtractions',
  失败继续: 'version.fieldContinueOnError',
};

type Choice = 'mine' | 'theirs' | 'merge';
type Mode = 'current' | 'snapshot';

type PanelModal =
  | { kind: 'restore'; preview: RestorePreview }
  | {
      kind: 'sensitive';
      findings: SensitiveFinding[];
      mode: 'save' | 'restore' | 'switch';
      after: (() => void) | null;
    }
  | { kind: 'update'; preview: UpdatePreview; choices: Record<string, Choice> }
  | { kind: 'remote'; url: string }
  | { kind: 'branch'; branch: BranchInfo }
  | { kind: 'branch-create'; name: string }
  | null;

function countEntities(entities: ChangeEntity[]): number {
  return entities.reduce((total, entity) => total + 1 + entity.cascade.length, 0);
}

function matchesPath(path: string | null, filterPath: string): boolean {
  if (!path) return false;
  return path === filterPath || path.endsWith('/' + filterPath);
}

function filterEntityList(
  entities: ChangeEntity[],
  filterPath: string | null,
): ChangeEntity[] {
  if (!filterPath) return entities;
  const output: ChangeEntity[] = [];
  for (const entity of entities) {
    if (matchesPath(entity.path, filterPath) || matchesPath(entity.oldPath, filterPath)) {
      output.push(entity);
      continue;
    }
    const cascade = entity.cascade.filter(
      (child) =>
        matchesPath(child.path, filterPath) || matchesPath(child.oldPath, filterPath),
    );
    if (cascade.length) output.push({ ...entity, cascade });
  }
  return output;
}

function dayKey(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(
  timestamp: number,
  t: ReturnType<typeof useT>,
  languageTag: string,
): string {
  const date = new Date(timestamp * 1000);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (day === today) return t('version.today');
  if (day === today - 86_400_000) return t('version.yesterday');
  return new Intl.DateTimeFormat(languageTag, {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function timeLabel(timestamp: number, languageTag: string): string {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat(languageTag, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp * 1000));
}

function dateTimeLabel(timestamp: number, languageTag: string): string {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat(languageTag, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp * 1000));
}

function diffLabel(key: string | null, t: ReturnType<typeof useT>): string {
  if (!key) return '';
  const [base, ...rest] = key.split(' · ');
  const label = FIELD_KEY[base] ? t(FIELD_KEY[base]) : base;
  if (!rest.length) return label;
  const suffix = rest.join(' · ');
  return `${label} · ${SUFFIX_KEY[suffix] ? t(SUFFIX_KEY[suffix]) : suffix}`;
}

function findingReason(finding: SensitiveFinding, t: ReturnType<typeof useT>): string {
  return t(REASON_KEY[finding.code] ?? 'version.reasonUnmarkedSecret');
}

function diffSummary(summary: string, t: ReturnType<typeof useT>): string {
  if (summary === '新增') return t('version.diffAdd');
  if (summary === '删除') return t('version.diffDel');
  if (summary === '没有变化') return t('version.diffNoChanges');
  const match = /^(\d+) 处变化$/.exec(summary);
  if (match) return t('version.diffChanges', { count: Number(match[1]) });
  return summary;
}

function entityContext(entity: ChangeEntity, t: ReturnType<typeof useT>): string {
  if (entity.level === 'request' || entity.level === 'flow') return entity.container ?? '';
  if (entity.level === 'folder') {
    if (entity.cascade.length) {
      return t('version.containsRequests', { count: entity.cascade.length });
    }
    // Root-level folders have no parent container to show.
    return entity.container ?? '';
  }
  return entity.detail === 'environment' ? t('version.environment') : '';
}

export function VersionPanel() {
  const t = useT();
  const languageTag = getLanguageTag();
  const open = useApp((state) => state.versionOpen);
  const initialTab = useApp((state) => state.versionTab);
  const filter = useApp((state) => state.versionFilter);
  const changes = useApp((state) => state.versionChanges);
  const findings = useApp((state) => state.versionFindings);
  const snapshots = useApp((state) => state.versionSnapshots);
  const remote = useApp((state) => state.versionRemote);
  const detail = useApp((state) => state.versionDetail);
  const loading = useApp((state) => state.versionLoading);
  const workspaceId = useApp((state) => state.data?.workspace.id ?? null);
  const workspaceName = useApp((state) => state.data?.workspace.name ?? '');
  const root = useApp((state) => state.root);

  const closeVersionPanel = useApp((state) => state.closeVersionPanel);
  const refreshVersion = useApp((state) => state.refreshVersion);
  const refreshGit = useApp((state) => state.refreshGit);
  const openVersionSnapshot = useApp((state) => state.openVersionSnapshot);
  const closeVersionSnapshot = useApp((state) => state.closeVersionSnapshot);
  const setVersionFilter = useApp((state) => state.setVersionFilter);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const openRequest = useApp((state) => state.openRequest);
  const reloadWorkspace = useApp((state) => state.reloadWorkspace);
  const flushSaves = useApp((state) => state.flushSaves);
  const toast = useApp((state) => state.toast);

  const [mode, setMode] = useState<Mode>('current');
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<PanelModal>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [diff, setDiff] = useState<EntityDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [detailFailedHash, setDetailFailedHash] = useState<string | null>(null);
  const [restoreNote, setRestoreNote] = useState<{
    name: string;
    backupHash: string | null;
    path?: string | null;
    file?: boolean;
  } | null>(null);
  const [fileRestore, setFileRestore] = useState<{
    entity: ChangeEntity;
    targetPath: string;
  } | null>(null);
  const detailRequest = useRef<string | null>(null);
  const { mounted, closing } = useExitPresence(open);

  const filterPath = filter?.path ?? null;

  const filteredChanges = useMemo(
    () => filterEntityList(changes, filterPath),
    [changes, filterPath],
  );
  const currentFindings = useMemo(
    () =>
      filterPath
        ? findings.filter((finding) => matchesPath(finding.path, filterPath))
        : findings,
    [findings, filterPath],
  );
  const snapshotFilter = useMemo(() => {
    if (!detail || detail.hash !== selectedHash) {
      return { entities: [] as ChangeEntity[], fallback: false };
    }
    const filtered = filterEntityList(detail.entities, filterPath);
    const fallback = Boolean(filterPath && !filtered.length && detail.entities.length);
    return {
      entities: fallback ? detail.entities : filtered,
      fallback,
    };
  }, [detail, selectedHash, filterPath]);
  const snapshotEntities = snapshotFilter.entities;
  const snapshotFilterFallback = snapshotFilter.fallback;
  const activeEntities = useMemo(
    () => (mode === 'current' ? filteredChanges : snapshotEntities),
    [mode, filteredChanges, snapshotEntities],
  );
  const selectedEntity = useMemo(
    () =>
      activeEntities.find((entity) => entity.id === selectedEntityId) ??
      activeEntities[0] ??
      null,
    [activeEntities, selectedEntityId],
  );
  const selectedSnapshot = useMemo(
    () => snapshots.find((snapshot) => snapshot.hash === selectedHash) ?? null,
    [snapshots, selectedHash],
  );
  const changeCount = countEntities(filteredChanges);
  const totalChangeCount = countEntities(changes);
  const snapshotCount = countEntities(snapshotEntities);

  const visibleSnapshots = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return snapshots;
    return snapshots.filter(
      (snapshot) =>
        snapshot.subject.toLowerCase().includes(query) ||
        snapshot.author.toLowerCase().includes(query) ||
        snapshot.shortHash.toLowerCase().includes(query),
    );
  }, [snapshots, search]);

  const timelineGroups = useMemo(() => {
    const groups: { key: string; label: string; items: SnapshotInfo[] }[] = [];
    for (const snapshot of visibleSnapshots) {
      const key = dayKey(snapshot.timestamp);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.items.push(snapshot);
      else
        groups.push({
          key,
          label: dayLabel(snapshot.timestamp, t, languageTag),
          items: [snapshot],
        });
    }
    return groups;
  }, [visibleSnapshots, t, languageTag]);

  useEffect(() => {
    if (!open) return;
    setMode(initialTab === 'history' ? 'snapshot' : 'current');
    setSelectedHash(null);
    setSelectedEntityId(null);
    setSearch('');
    setModal(null);
    setBackupOpen(false);
    setBranchOpen(false);
    setBranches([]);
    setBranchError(null);
    setRestoreNote(null);
    setDetailFailedHash(null);
    detailRequest.current = null;
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || !filterPath) return;
    setMode('snapshot');
    setSelectedHash(null);
    setSelectedEntityId(null);
    setModal(null);
    setRestoreNote(null);
    setDetailFailedHash(null);
    detailRequest.current = null;
  }, [open, filterPath]);

  useEffect(() => {
    if (!open) return;
    void refreshVersion(true);
  }, [open, workspaceId, filterPath, refreshVersion]);

  useEffect(() => {
    if (mode !== 'snapshot') return;
    if (!snapshots.length) {
      setSelectedHash(null);
      return;
    }
    if (!selectedHash || !snapshots.some((snapshot) => snapshot.hash === selectedHash)) {
      setSelectedHash(snapshots[0].hash);
    }
  }, [mode, snapshots, selectedHash]);

  useEffect(() => {
    if (mode !== 'snapshot' || loading || snapshots.length || !filteredChanges.length) {
      return;
    }
    setMode('current');
  }, [mode, loading, snapshots.length, filteredChanges.length]);

  useEffect(() => {
    if (mode !== 'snapshot' || !selectedHash) {
      detailRequest.current = null;
      return;
    }
    if (detail?.hash === selectedHash || detailRequest.current === selectedHash) return;
    const snapshot = snapshots.find((item) => item.hash === selectedHash);
    if (!snapshot) return;
    detailRequest.current = selectedHash;
    void openVersionSnapshot(snapshot).then((ok) => {
      if (!ok) setDetailFailedHash(snapshot.hash);
    });
  }, [mode, selectedHash, snapshots, detail?.hash, openVersionSnapshot]);

  useEffect(() => {
    if (!activeEntities.length) {
      setSelectedEntityId(null);
      return;
    }
    if (
      !selectedEntityId ||
      !activeEntities.some((entity) => entity.id === selectedEntityId)
    ) {
      setSelectedEntityId(activeEntities[0].id);
    }
  }, [activeEntities, selectedEntityId]);

  useEffect(() => {
    if (!open || !workspaceId || !selectedEntity) {
      setDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    api
      .versionEntityDiff(
        workspaceId,
        selectedEntity.id,
        mode === 'snapshot' ? selectedHash : null,
      )
      .then((result) => {
        if (!cancelled) setDiff(result);
      })
      .catch((error) => {
        if (!cancelled) {
          setDiff(null);
          toast('error', t('version.diffFailed', { error: String(error) }));
        }
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    workspaceId,
    selectedEntity,
    mode,
    selectedHash,
    changes,
    detail,
    t,
    toast,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (modal || fileRestore) return;
      if (backupOpen) {
        setBackupOpen(false);
        return;
      }
      if (branchOpen) {
        setBranchOpen(false);
        return;
      }
      event.stopPropagation();
      closeVersionPanel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, modal, fileRestore, backupOpen, branchOpen, closeVersionPanel]);

  const entityFindings = useMemo(() => {
    if (mode !== 'current' || !selectedEntity?.path) return [];
    return currentFindings.filter((finding) => finding.path === selectedEntity.path);
  }, [mode, selectedEntity, currentFindings]);

  const hasFinding = (entity: ChangeEntity) =>
    mode === 'current' &&
    Boolean(entity.path) &&
    currentFindings.some((finding) => finding.path === entity.path);

  const currentPathFor = (entity: ChangeEntity): string | null => {
    if (!entity.stableId) return null;
    const data = useApp.getState().data;
    if (entity.level === 'request') {
      const node = findNode(data?.tree ?? [], entity.stableId);
      return node?.type === 'request' ? node.relPath : null;
    }
    if (entity.level === 'project' && entity.detail === 'environment') {
      return (
        data?.environments.find((environment) => environment.id === entity.stableId)
          ?.relPath ?? null
      );
    }
    return null;
  };

  const canRestoreFile = (entity: ChangeEntity | null): boolean => {
    if (!entity || mode !== 'snapshot' || !selectedHash || !entity.path) return false;
    if (entity.kind === 'del') return false;
    if (
      entity.level !== 'request' &&
      !(entity.level === 'project' && entity.detail === 'environment')
    ) {
      return false;
    }
    return Boolean(currentPathFor(entity));
  };

  const selectCurrent = () => {
    setMode('current');
    setSelectedHash(null);
    setSelectedEntityId(null);
  };

  const selectSnapshot = (snapshot: SnapshotInfo) => {
    detailRequest.current = null;
    setDetailFailedHash(null);
    setMode('snapshot');
    setSelectedHash(snapshot.hash);
    setSelectedEntityId(null);
  };

  const selectFirstFindingEntity = () => {
    const finding = currentFindings[0];
    if (!finding) return;
    const match = filteredChanges.find(
      (entity) => entity.path && entity.path === finding.path,
    );
    if (match) {
      setSelectedEntityId(match.id);
      return;
    }
    fixFinding(finding);
  };

  const fixFinding = (finding?: SensitiveFinding) => {
    setModal(null);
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
    if (!workspaceId || busy) return;
    setBusy(true);
    try {
      const outcome = await api.versionCommit(
        workspaceId,
        message.trim() || t('version.saved'),
        force,
      );
      if (outcome.blocked) {
        setModal({
          kind: 'sensitive',
          findings: outcome.findings,
          mode: 'save',
          after: () => void saveSnapshot(true),
        });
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

  const askRestore = async (snapshot: SnapshotInfo) => {
    if (!workspaceId || busy) return;
    setBusy(true);
    try {
      const preview = await api.versionRestorePreview(workspaceId, snapshot.hash);
      setModal({ kind: 'restore', preview });
    } catch (error) {
      toast('error', t('version.restorePreviewFailed', { error: String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const undoRestore = async (
    hash: string,
    force = false,
    filePath?: string | null,
  ) => {
    if (!workspaceId) return;
    setBusy(true);
    try {
      const outcome = filePath
        ? await api.versionRestoreFile(workspaceId, hash, filePath, filePath, force)
        : await api.versionRestore(workspaceId, hash, force);
      if (outcome.blocked) {
        if (!useApp.getState().versionOpen) {
          toast('info', t('version.undoBlocked'));
          return;
        }
        setModal({
          kind: 'sensitive',
          findings: outcome.findings,
          mode: 'restore',
          after: () => void undoRestore(hash, true, filePath),
        });
        return;
      }
      setModal(null);
      setRestoreNote(null);
      toast('success', t('version.undoDone'));
      await reloadWorkspace();
      void refreshVersion(true);
    } catch (error) {
      toast('error', t('version.restoreFailed', { error: String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const restoreFile = async (
    entity: ChangeEntity,
    targetPath: string,
    force = false,
  ) => {
    if (!workspaceId || !selectedHash) return;
    setBusy(true);
    try {
      const outcome = await api.versionRestoreFile(
        workspaceId,
        selectedHash,
        entity.path!,
        targetPath,
        force,
      );
      if (outcome.blocked) {
        setFileRestore(null);
        setModal({
          kind: 'sensitive',
          findings: outcome.findings,
          mode: 'restore',
          after: () => void restoreFile(entity, targetPath, true),
        });
        return;
      }
      setFileRestore(null);
      setModal(null);
      if (outcome.restored) {
        setRestoreNote({
          name: entity.name,
          backupHash: outcome.backupCommit?.hash ?? null,
          path: targetPath,
          file: true,
        });
        toast(
          'success',
          t('version.restoreFileDone', { name: entity.name }),
          outcome.backupCommit
            ? {
                label: t('version.undo'),
                onClick: () =>
                  void undoRestore(outcome.backupCommit!.hash, false, targetPath),
              }
            : undefined,
        );
      } else {
        toast('info', t('version.upToDate'));
      }
      await reloadWorkspace();
      void refreshVersion(true);
    } catch (error) {
      toast('error', t('version.restoreFailed', { error: String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const doRestore = async (preview: RestorePreview, force: boolean) => {
    if (!workspaceId || busy) return;
    setBusy(true);
    try {
      const outcome = await api.versionRestore(
        workspaceId,
        preview.snapshot.hash,
        force,
      );
      if (outcome.blocked) {
        setModal({
          kind: 'sensitive',
          findings: outcome.findings,
          mode: 'restore',
          after: () => void doRestore(preview, true),
        });
        return;
      }
      setModal(null);
      if (outcome.restored) {
        setRestoreNote({
          name: preview.snapshot.subject,
          backupHash: outcome.backupCommit?.hash ?? null,
        });
        toast(
          'success',
          t('version.restoredToast', { name: preview.snapshot.subject }),
          outcome.backupCommit
            ? {
                label: t('version.undo'),
                onClick: () => void undoRestore(outcome.backupCommit!.hash),
              }
            : undefined,
        );
      } else {
        toast('info', t('version.upToDate'));
      }
      await reloadWorkspace();
      void refreshVersion(true);
    } catch (error) {
      toast('error', t('version.restoreFailed', { error: String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const checkUpdates = async () => {
    if (!workspaceId) return;
    if (!remote?.configured) {
      setModal({ kind: 'remote', url: '' });
      return;
    }
    setBusy(true);
    try {
      const preview = await api.versionUpdatePreview(workspaceId);
      if (preview.error) {
        toast('error', preview.error);
        void refreshVersion(false);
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
      void refreshVersion(false);
    } finally {
      setBusy(false);
    }
  };

  const applyUpdate = async () => {
    if (!workspaceId || !modal || modal.kind !== 'update' || busy) return;
    const resolutions: UpdateResolution[] = Object.entries(modal.choices).map(
      ([id, choice]) => ({ id, choice }),
    );
    setBusy(true);
    try {
      const outcome = await api.versionApplyUpdate(workspaceId, resolutions);
      toast(
        'success',
        outcome.updated ? t('version.updateSuccess') : t('version.upToDate'),
      );
      setModal(null);
      await reloadWorkspace();
      void refreshVersion(true);
    } catch (error) {
      const message = String(error);
      toast(
        'error',
        /merge|合并/i.test(message) ? t('version.mergeFailed') : message,
      );
      setModal(null);
      void refreshVersion(false);
    } finally {
      setBusy(false);
    }
  };

  const pushBackup = async () => {
    if (busy || !workspaceId) return;
    if (!remote?.configured) {
      setModal({ kind: 'remote', url: '' });
      return;
    }
    setBusy(true);
    try {
      const outcome = await api.versionPush(workspaceId);
      if (outcome.behind > 0) {
        setBackupOpen(false);
        setModal(null);
        toast('info', t('version.pushBlockedByRemote'));
        window.setTimeout(() => void checkUpdates(), 0);
        return;
      }
      setModal(null);
      if (outcome.pushed) {
        setBackupOpen(false);
        toast('success', t('version.pushSuccess'));
        void refreshVersion(true);
      } else {
        toast('info', t('version.pushNothing'));
      }
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const saveRemote = async (url: string) => {
    if (!workspaceId) return;
    setBusy(true);
    try {
      await api.versionSetRemote(workspaceId, url);
      toast('success', t('version.remoteSaved'));
      setModal(null);
      void refreshVersion(true);
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const openBranches = async () => {
    if (!workspaceId) return;
    if (branchOpen) {
      setBranchOpen(false);
      return;
    }
    if (branchesLoading) return;
    setBackupOpen(false);
    setBranchOpen(true);
    setBranchesLoading(true);
    setBranchError(null);
    try {
      setBranches(await api.versionBranches(workspaceId));
    } catch (error) {
      setBranchError(String(error));
    } finally {
      setBranchesLoading(false);
    }
  };

  const switchBranch = async (branch: string, force = false, isNew = false) => {
    if (!workspaceId || busy) return;
    setBusy(true);
    try {
      await flushSaves();
      const outcome = await api.versionSwitchBranch(workspaceId, branch, force);
      if (outcome.blocked) {
        setModal({
          kind: 'sensitive',
          findings: outcome.findings,
          mode: 'switch',
          after: () => void switchBranch(branch, true, isNew),
        });
        return;
      }
      if (!outcome.switched) {
        setModal(null);
        setBranchOpen(false);
        toast('info', t('version.branchAlready', { branch }));
        return;
      }
      setModal(null);
      setBranchOpen(false);
      setBranches([]);
      setVersionFilter(null);
      setMode('snapshot');
      setSelectedHash(null);
      setSelectedEntityId(null);
      setSearch('');
      setRestoreNote(null);
      setBackupOpen(false);
      setDetailFailedHash(null);
      detailRequest.current = null;
      closeVersionSnapshot();
      await reloadWorkspace();
      await refreshVersion(true);
      toast(
        'success',
        isNew
          ? t('version.branchCreated', { branch })
          : t('version.branchSwitched', { branch }),
      );
    } catch (error) {
      toast('error', String(error));
    } finally {
      setBusy(false);
    }
  };

  const stepEntity = (direction: 1 | -1) => {
    if (activeEntities.length < 2) return;
    const index = activeEntities.findIndex((entity) => entity.id === selectedEntity?.id);
    const next = (index + direction + activeEntities.length) % activeEntities.length;
    setSelectedEntityId(activeEntities[next].id);
  };

  if (!mounted || !workspaceId) return null;

  const restoreModal = modal?.kind === 'restore' ? modal : null;
  const sensitiveModal = modal?.kind === 'sensitive' ? modal : null;
  const updateModal = modal?.kind === 'update' ? modal : null;
  const remoteModal = modal?.kind === 'remote' ? modal : null;
  const branchModal = modal?.kind === 'branch' ? modal : null;
  const branchCreateModal = modal?.kind === 'branch-create' ? modal : null;
  const branchLabel = remote?.branch ?? 'main';
  const backupTime = remote?.lastBackup
    ? dateTimeLabel(Date.parse(remote.lastBackup) / 1000, languageTag)
    : t('version.neverBackedUp');
  const backupLabel = !remote?.configured
    ? t('version.noRemote')
    : remote.behind
      ? `${t('version.remoteNew')} ↓${remote.behind}`
      : remote.ahead
        ? t('version.unbackedSnapshots', { count: remote.ahead })
        : remote.lastBackup
          ? t('version.backedUp')
          : t('version.neverBackedUp');

  const renderEntityRow = (entity: ChangeEntity) => {
    const context = entityContext(entity, t);
    const selected = selectedEntity?.id === entity.id;
    return (
      <div key={entity.id}>
        <button
          type="button"
          className={`version-entity${selected ? ' on' : ''}`}
          onClick={() => setSelectedEntityId(entity.id)}
        >
          <span className={`version-kind ${entity.kind}`}>
            {t(KIND_KEY[entity.kind] ?? 'version.kindMod')}
          </span>
          {entity.level === 'request' && entity.method ? (
            <MethodBadge method={entity.method} size="xs" />
          ) : entity.level === 'flow' ? (
            <Workflow size={13} className="version-entity-icon" />
          ) : entity.level === 'folder' ? (
            <Folder size={13} className="version-entity-icon" />
          ) : (
            <Layers size={13} className="version-entity-icon" />
          )}
          <span className="version-entity-name">{entity.name}</span>
          {hasFinding(entity) ? <span className="version-alert-dot" /> : null}
          {context ? <span className="version-entity-context">{context}</span> : null}
        </button>
        {entity.cascade.map((child) => (
          <div key={child.id} className="version-entity cascade">
            <span className={`version-kind ${child.kind}`}>
              {t(KIND_KEY[child.kind] ?? 'version.kindMod')}
            </span>
            {child.method ? (
              <MethodBadge method={child.method} size="xs" />
            ) : null}
            <span className="version-entity-name">{child.name}</span>
            <span className="version-entity-context">{t('version.cascadeTag')}</span>
          </div>
        ))}
      </div>
    );
  };

  const renderEntityGroups = (entities: ChangeEntity[]) => (
    <>
      {GROUPS.map((group) => {
        const items = entities.filter((entity) => entity.level === group.level);
        if (!items.length) return null;
        return (
          <section className="version-entity-group" key={group.level}>
            <div className="version-group-head">
              <span>{t(group.key)}</span>
              <span>{items.length}</span>
            </div>
            {items.map(renderEntityRow)}
          </section>
        );
      })}
    </>
  );

  const renderDiffRow = (row: DiffRow, index: number) => {
    if (row.kind === 'chg') {
      return (
        <div className="version-diff-chg" key={index}>
          <span className="version-diff-key">{diffLabel(row.key, t)}</span>
          <span className={row.sensitive ? 'version-diff-old sensitive' : 'version-diff-old'}>
            {row.old}
          </span>
          <span className="version-diff-arrow">→</span>
          <span className={row.sensitive ? 'version-diff-new sensitive' : 'version-diff-new'}>
            {row.new}
          </span>
        </div>
      );
    }
    if (row.kind === 'add' || row.kind === 'del') {
      const text =
        row.text ??
        (row.key
          ? `${diffLabel(row.key, t)}: ${row.kind === 'add' ? row.new ?? '' : row.old ?? ''}`
          : '');
      return (
        <div
          className={`version-diff-line ${row.kind}${row.sensitive ? ' sensitive' : ''}`}
          key={index}
        >
          <span className="version-diff-sign">{row.kind === 'add' ? '+' : '−'}</span>
          <code>{text}</code>
        </div>
      );
    }
    return (
      <div className="version-diff-line ctx" key={index}>
        <span className="version-diff-sign" />
        <code>{row.text ?? row.key ?? ''}</code>
      </div>
    );
  };

  return (
    <div className={`version-layer ${closing ? 'is-closing' : ''}`}>
      <div
        className={`version-scrim ${closing ? 'is-closing' : ''}`}
        onMouseDown={closeVersionPanel}
      />
      <section className={`version-window ${closing ? 'is-closing' : ''}`} aria-label={t('version.title')}>
        <WindowBar
          title={t('version.title')}
          closeLabel={t('common.close')}
          onClose={closeVersionPanel}
        />

        {backupOpen || branchOpen ? (
          <div
            className="version-popover-scrim"
            onMouseDown={() => {
              setBackupOpen(false);
              setBranchOpen(false);
            }}
          />
        ) : null}

        <header className="version-head">
          <div className="version-head-icon">
            <History size={16} />
          </div>
          <div className="version-head-text">
            <span>
              {workspaceName} · {t('version.statusDisk')}
            </span>
          </div>
          {mode === 'snapshot' ? (
            <span className={`version-state-pill ${totalChangeCount ? 'warn' : 'ok'}`}>
              {totalChangeCount ? <AlertTriangle size={11} /> : <Check size={11} />}
              {totalChangeCount
                ? t('version.statusChanges', { count: totalChangeCount })
                : t('version.statusClean')}
            </span>
          ) : null}
          <button
            type="button"
            className="version-branch-pill"
            onClick={() => void openBranches()}
            title={t('version.branchSwitch')}
          >
            <GitBranch size={12} />
            <b>{branchLabel}</b>
            <ChevronDown size={10} className="version-branch-chev" />
          </button>
          <button
            type="button"
            className={`version-backup-pill${remote?.behind || remote?.ahead ? ' warn' : ''}`}
            onClick={() => {
              setBranchOpen(false);
              setBackupOpen((value) => !value);
            }}
          >
            <Cloud size={13} />
            {remote?.behind || remote?.ahead ? (
              <span className="version-backup-dot" />
            ) : null}
            <span>{backupLabel}</span>
          </button>
        </header>

        {mode === 'current' ? (
          <div className="version-commitbar">
            <div className="version-commit-state">
              <b>
                {totalChangeCount
                  ? t('version.changesToSave', { count: totalChangeCount })
                  : t('version.statusClean')}
              </b>
              <span>{t('version.statusDisk')}</span>
            </div>
            {findings.length ? (
              <span className="version-commit-alert">
                <Shield size={11} />
                {t('version.sensitiveCount', { count: findings.length })}
              </span>
            ) : null}
            <input
              className="version-commit-input"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={t('version.savePlaceholder')}
              spellCheck={false}
              disabled={!totalChangeCount || busy}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && totalChangeCount) {
                  event.preventDefault();
                  void saveSnapshot(false);
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void saveSnapshot(false)}
              disabled={!totalChangeCount || busy}
            >
              {busy ? <Spinner size={11} /> : null}
              {t('version.save')}
            </button>
          </div>
        ) : null}

        <div className="version-cols">
          <aside className="version-timeline">
            <SearchField
              className="version-search"
              value={search}
              onChange={setSearch}
              placeholder={t('version.searchPlaceholder')}
            />
            {filter ? (
              <button
                type="button"
                className="version-filter-chip"
                onClick={() => setVersionFilter(null)}
              >
                <Filter size={11} />
                {t('version.filterOnly', { name: filter.name })}
                <span>×</span>
              </button>
            ) : null}
            <div className="version-timeline-scroll">
              <button
                type="button"
                className={`version-timeline-item version-now${mode === 'current' ? ' on' : ''}`}
                onClick={selectCurrent}
              >
                <span className="version-now-title">
                  <span className="version-now-dot" />
                  {t('version.currentChanges')}
                  <span className="version-count-badge">{changeCount}</span>
                </span>
                <span className="version-timeline-meta">
                  {t('version.statusDisk')} · {t('version.compareLast')}
                </span>
              </button>

              {timelineGroups.map((group) => (
                <div key={group.key}>
                  <div className="version-day">{group.label}</div>
                  {group.items.map((snapshot) => (
                    <button
                      key={snapshot.hash}
                      type="button"
                      className={`version-timeline-item${
                        mode === 'snapshot' && selectedHash === snapshot.hash ? ' on' : ''
                      }`}
                      onClick={() => selectSnapshot(snapshot)}
                    >
                      <span className="version-timeline-subject">{snapshot.subject}</span>
                      <span className="version-timeline-meta">
                        {timeLabel(snapshot.timestamp, languageTag)} · {snapshot.author} ·{' '}
                        <span className="version-mono">{snapshot.shortHash}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ))}
              {!visibleSnapshots.length ? (
                <div className="version-empty-small">{t('version.noMatchingSnapshots')}</div>
              ) : null}
              {loading && !snapshots.length ? (
                <div className="version-loading">
                  <Spinner size={13} /> {t('version.loading')}
                </div>
              ) : null}
            </div>
            <div className="version-timeline-foot">
              <span>{t('version.snapshotsTotal', { count: snapshots.length })}</span>
              <button type="button" onClick={() => void openFolder()}>
                {t('version.openFolder')}
              </button>
            </div>
          </aside>

          <section className="version-mid">
            <div className="version-mid-scroll">
              {restoreNote ? (
                <div className="version-restore-note">
                  <Check size={13} />
                  <span>
                    {restoreNote.file
                      ? t('version.restoreFileDone', { name: restoreNote.name })
                      : t('version.restoredToast', { name: restoreNote.name })}
                  </span>
                  {restoreNote.backupHash ? (
                    <button
                      type="button"
                      onClick={() =>
                        void undoRestore(
                          restoreNote.backupHash!,
                          false,
                          restoreNote.path,
                        )
                      }
                    >
                      {t('version.undo')}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {mode === 'current' ? (
                <>
                  <div className="version-mid-head">
                    <div className="version-mid-title">{t('version.currentChanges')}</div>
                    <div className="version-mid-meta">
                      {t('version.compareLast')} · {t('version.statusDisk')}
                    </div>
                  </div>
                  {currentFindings.length ? (
                    <div className="version-sensitive-banner">
                      <Shield size={14} />
                      <div>
                        <b>
                          {t('version.sensitiveInlineTitle', {
                            count: currentFindings.length,
                          })}
                        </b>
                        <span>
                          {currentFindings
                            .slice(0, 2)
                            .map((finding) =>
                              [finding.name, finding.field].filter(Boolean).join(' · '),
                            )
                            .join('；')}
                        </span>
                      </div>
                      <button type="button" onClick={selectFirstFindingEntity}>
                        {t('version.check')}
                      </button>
                    </div>
                  ) : null}
                  <div className="version-mid-label">
                    {t('version.pendingChanges')}
                    <span>{changeCount}</span>
                  </div>
                  {filteredChanges.length ? (
                    renderEntityGroups(filteredChanges)
                  ) : (
                    <div className="version-empty">
                      <div className="version-empty-ring">
                        <Check size={22} />
                      </div>
                      <b>
                        {filterPath
                          ? t('version.emptyFilteredTitle')
                          : t('version.emptyTitle')}
                      </b>
                      <p>
                        {filterPath
                          ? t('version.emptyFilteredBody')
                          : t('version.emptyBody')}
                      </p>
                    </div>
                  )}
                </>
              ) : selectedSnapshot ? (
                <>
                  <div className="version-mid-head">
                    <div className="version-mid-title">{selectedSnapshot.subject}</div>
                    <div className="version-mid-meta">
                      {dateTimeLabel(selectedSnapshot.timestamp, languageTag)} ·{' '}
                      {selectedSnapshot.author} ·{' '}
                      <span className="version-mono">{selectedSnapshot.shortHash}</span>
                    </div>
                  </div>
                  <div className="version-mid-label">
                    {filter
                      ? snapshotFilterFallback
                        ? t('version.renameFallback')
                        : t('version.requestChanges')
                      : t('version.snapshotChanges')}
                    <span>{snapshotCount}</span>
                  </div>
                  {snapshotEntities.length ? (
                    renderEntityGroups(snapshotEntities)
                  ) : detail?.hash === selectedHash ? (
                    <div className="version-empty">
                      <div className="version-empty-ring">
                        <Layers size={22} />
                      </div>
                      <b>{t('version.diffNoChanges')}</b>
                    </div>
                  ) : detailFailedHash === selectedHash ? (
                    <div className="version-empty">
                      <div className="version-empty-ring">
                        <AlertTriangle size={22} />
                      </div>
                      <b>{t('version.detailLoadFailed')}</b>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          if (!selectedSnapshot) return;
                          setDetailFailedHash(null);
                          detailRequest.current = selectedSnapshot.hash;
                          void openVersionSnapshot(selectedSnapshot).then((ok) => {
                            if (!ok) setDetailFailedHash(selectedSnapshot.hash);
                          });
                        }}
                      >
                        {t('common.retry')}
                      </button>
                    </div>
                  ) : (
                    <div className="version-loading">
                      <Spinner size={13} /> {t('version.loading')}
                    </div>
                  )}
                </>
              ) : (
                <div className="version-empty">
                  <div className="version-empty-ring">
                    <History size={22} />
                  </div>
                  <b>{t('version.historyEmpty')}</b>
                </div>
              )}
            </div>

            {mode === 'snapshot' && selectedSnapshot ? (
              <div className="version-mid-foot">
                <button
                  type="button"
                  className="btn btn-primary version-wide"
                  onClick={() => void askRestore(selectedSnapshot)}
                  disabled={busy}
                >
                  <History size={12} />
                  {t('version.restore')}
                </button>
                <div className="version-foot-note">{t('version.restoreAutoSave')}</div>
              </div>
            ) : null}
          </section>

          <section className="version-diffpane">
            {selectedEntity ? (
              <>
                <div className="version-diff-head">
                  <span className={`version-kind ${selectedEntity.kind}`}>
                    {t(KIND_KEY[selectedEntity.kind] ?? 'version.kindMod')}
                  </span>
                  {selectedEntity.level === 'request' && selectedEntity.method ? (
                    <MethodBadge method={selectedEntity.method} size="xs" />
                  ) : selectedEntity.level === 'flow' ? (
                    <Workflow size={13} className="version-entity-icon" />
                  ) : selectedEntity.level === 'folder' ? (
                    <Folder size={13} className="version-entity-icon" />
                  ) : (
                    <Layers size={13} className="version-entity-icon" />
                  )}
                  <b>{selectedEntity.name}</b>
                  <span className="version-diff-path">
                    {selectedEntity.level === 'request' ||
                    selectedEntity.level === 'flow' ||
                    selectedEntity.level === 'folder'
                      ? [selectedEntity.container, selectedEntity.name]
                          .filter(Boolean)
                          .join(' / ')
                      : `${t('version.projectSettings')} / ${selectedEntity.name}`}
                  </span>
                  <span className="version-diff-compare">
                    {mode === 'current'
                      ? t('version.compareLast')
                      : t('version.comparePrevious')}
                  </span>
                  {diff ? (
                    <span className="version-diff-summary">
                      {diffSummary(diff.summary, t)}
                    </span>
                  ) : null}
                  {canRestoreFile(selectedEntity) ? (
                    <button
                      type="button"
                      className="btn btn-ghost version-file-restore"
                      onClick={() => {
                        const targetPath = currentPathFor(selectedEntity);
                        if (targetPath) {
                          setFileRestore({ entity: selectedEntity, targetPath });
                        }
                      }}
                    >
                      <History size={12} />
                      {t('version.restoreFile')}
                    </button>
                  ) : null}
                  <div className="version-diff-nav">
                    <button
                      type="button"
                      onClick={() => stepEntity(-1)}
                      title={t('version.comparePrevious')}
                    >
                      <ChevronLeft size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => stepEntity(1)}
                      title={t('version.comparePrevious')}
                    >
                      <ChevronRight size={12} />
                    </button>
                  </div>
                </div>
                <div className="version-diff-body">
                  {diffLoading ? (
                    <div className="version-loading">
                      <Spinner size={13} /> {t('version.loading')}
                    </div>
                  ) : diff ? (
                    <>
                      {diff.sections.map((section) => (
                        <div className="version-diff-section" key={section.title}>
                          <div className="version-diff-section-head">
                            <span>
                              {SECTION_KEY[section.title]
                                ? t(SECTION_KEY[section.title])
                                : section.title}
                            </span>
                            <span>
                              {section.rows.filter((row) => row.kind !== 'ctx').length}
                            </span>
                          </div>
                          {section.rows.map(renderDiffRow)}
                        </div>
                      ))}
                      {mode === 'current' && entityFindings.length ? (
                        <div className="version-diff-alert">
                          <AlertTriangle size={14} />
                          <div>
                            <b>
                              {t('version.sensitiveDiffTitle', {
                                field: entityFindings[0].field,
                              })}
                            </b>
                            <span>{t('version.sensitiveDiffBody')}</span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => fixFinding(entityFindings[0])}
                          >
                            {entityFindings[0].requestId
                              ? t('version.openRequest')
                              : t('version.goSettings')}
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="version-diff-empty">
                      <div className="version-empty-ring">
                        <Layers size={22} />
                      </div>
                      <b>{t('version.selectChange')}</b>
                      <p>{t('version.selectChangeHint')}</p>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="version-diff-empty">
                <div className="version-empty-ring">
                  <Layers size={22} />
                </div>
                <b>{t('version.selectChange')}</b>
                <p>{t('version.selectChangeHint')}</p>
              </div>
            )}
          </section>
        </div>

        {branchOpen ? (
          <div
            className={`version-popover version-branch-popover${mode === 'current' ? ' below-commit' : ''}`}
          >
            <div className="version-popover-head">
              <b>{t('version.branchSwitch')}</b>
              <span>{workspaceName}</span>
            </div>
            {branchesLoading ? (
              <div className="version-branch-state">
                <Spinner size={11} />
                {t('version.branchLoading')}
              </div>
            ) : branchError ? (
              <div className="version-branch-state error">{branchError}</div>
            ) : (
              <>
                <div className="version-branch-group">
                  <span>{t('version.branchLocal')}</span>
                  {branches
                    .filter((branch) => !branch.remote)
                    .map((branch) => (
                      <button
                        type="button"
                        key={branch.name}
                        className={`version-branch-item${branch.current ? ' on' : ''}`}
                        onClick={() => {
                          if (branch.current) {
                            setBranchOpen(false);
                          } else {
                            setBranchOpen(false);
                            setModal({ kind: 'branch', branch });
                          }
                        }}
                      >
                        <Check size={11} className="version-branch-check" />
                        <span>{branch.name}</span>
                        {branch.current ? (
                          <small>{t('version.branchCurrent')}</small>
                        ) : null}
                      </button>
                    ))}
                </div>
                {branches.some((branch) => branch.remote) ? (
                  <div className="version-branch-group">
                    <span>{t('version.branchRemoteGroup')}</span>
                    {branches
                      .filter((branch) => branch.remote)
                      .map((branch) => (
                        <button
                          type="button"
                          key={branch.name}
                          className="version-branch-item"
                          onClick={() => {
                            setBranchOpen(false);
                            setModal({ kind: 'branch', branch });
                          }}
                        >
                          <Check size={11} className="version-branch-check" />
                          <span>{branch.name}</span>
                          <span className="version-branch-tag">
                            {t('version.branchRemoteTag')}
                          </span>
                        </button>
                      ))}
                  </div>
                ) : null}
                <button
                  type="button"
                  className="version-branch-new"
                  onClick={() => {
                    setBranchOpen(false);
                    setModal({ kind: 'branch-create', name: '' });
                  }}
                >
                  <Plus size={12} />
                  {t('version.branchCreate')}
                </button>
                <div className="version-branch-note">{t('version.branchNote')}</div>
              </>
            )}
          </div>
        ) : null}

        {backupOpen ? (
          <div
            className={`version-popover${mode === 'current' ? ' below-commit' : ''}`}
          >
            <div className="version-popover-head">
              <b>{t('version.backupTitle')}</b>
              <span>{workspaceName}</span>
            </div>
            <div className="version-popover-row">
              <span>{t('version.backupLocation')}</span>
              <code>{remote?.remoteUrl ?? remote?.remote ?? t('version.noRemote')}</code>
            </div>
            <div className="version-popover-row">
              <span>{t('version.lastBackup')}</span>
              <b>{backupTime}</b>
            </div>
            <div className="version-popover-row">
              <span>{t('version.notBackedUp')}</span>
              <b className={remote?.ahead ? 'warn' : ''}>
                {t('version.snapshotsCount', { count: remote?.ahead ?? 0 })}
              </b>
            </div>
            {!remote?.configured ? (
              <>
                <div className="version-popover-warn">{t('version.setRemoteDesc')}</div>
                <div className="version-popover-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setBackupOpen(false);
                      setModal({ kind: 'remote', url: '' });
                    }}
                  >
                    {t('version.setRemoteTitle')}
                  </button>
                </div>
              </>
            ) : remote.behind ? (
              <>
                <div className="version-popover-row">
                  <span>{t('version.remoteAhead')}</span>
                  <b className="warn">
                    {t('version.snapshotsCount', { count: remote.behind })}
                  </b>
                </div>
                <div className="version-popover-warn">{t('version.behindWarning')}</div>
                <div className="version-popover-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setBackupOpen(false);
                      void checkUpdates();
                    }}
                  >
                    {t('version.getUpdatesFirst')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setBackupOpen(false)}
                  >
                    {t('version.later')}
                  </button>
                </div>
              </>
            ) : (
              <div className="version-popover-actions">
                {remote?.ahead ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void pushBackup()}
                    disabled={busy}
                  >
                    <Upload size={12} />
                    {t('version.backupNow')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={remote?.ahead ? 'btn btn-ghost' : 'btn btn-primary'}
                  onClick={() => {
                    setBackupOpen(false);
                    void checkUpdates();
                  }}
                >
                  <Download size={12} />
                  {t('version.update')}
                </button>
              </div>
            )}
            <div className="version-popover-foot">
              <span>{t('version.backupScope')}</span>
              <button
                type="button"
                onClick={() => {
                  setBackupOpen(false);
                  setModal({ kind: 'remote', url: remote?.remoteUrl ?? '' });
                }}
              >
                {t('version.changeRemote')}
              </button>
            </div>
          </div>
        ) : null}
      </section>

      <Modal
        open={Boolean(restoreModal)}
        onClose={() => setModal(null)}
        title={
          restoreModal
            ? t('version.restorePreviewTitle', {
                name: restoreModal.preview.snapshot.subject,
              })
            : ''
        }
        subtitle={t('version.restoreConfirmDesc')}
        width={560}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
              {t('common.cancel')}
            </button>
            {restoreModal?.preview.findings.length ? (
              <button
                type="button"
                className="btn btn-ghost version-danger"
                disabled={busy}
                onClick={() => void doRestore(restoreModal.preview, true)}
              >
                {t('version.restoreAnyway')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() =>
                  restoreModal ? void doRestore(restoreModal.preview, false) : undefined
                }
              >
                {t('version.restore')}
              </button>
            )}
          </>
        }
      >
        {restoreModal ? (
          <>
            <div className="version-restore-card">
              <div className="version-restore-card-head">
                <History size={12} />
                {t('version.restorePreviewFrom', {
                  time: dateTimeLabel(
                    restoreModal.preview.snapshot.timestamp,
                    languageTag,
                  ),
                })}
              </div>
              {restoreModal.preview.entities.slice(0, 6).map((entity) => (
                <div className="version-restore-row" key={entity.id}>
                  <span className={`version-kind ${entity.kind}`}>
                    {t(KIND_KEY[entity.kind] ?? 'version.kindMod')}
                  </span>
                  <span className="version-restore-name">{entity.name}</span>
                  <span className="version-restore-hint">
                    {entityContext(entity, t)}
                  </span>
                </div>
              ))}
              {restoreModal.preview.entities.length > 6 ? (
                <div className="version-restore-more">
                  +{restoreModal.preview.entities.length - 6}
                </div>
              ) : null}
            </div>
            {restoreModal.preview.findings.length ? (
              <div className="version-restore-warn">
                <div className="version-restore-warn-head">
                  <AlertTriangle size={14} />
                  {t('version.restoreSensitiveTitle', {
                    count: restoreModal.preview.findings.length,
                  })}
                </div>
                <p>
                  {restoreModal.preview.findings
                    .slice(0, 2)
                    .map((finding) =>
                      [finding.name, finding.field].filter(Boolean).join(' · '),
                    )
                    .join('；')}
                </p>
                <p>{t('version.restoreSensitiveBody')}</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => fixFinding(restoreModal.preview.findings[0])}
                >
                  {t('version.fixSensitive', {
                    count: restoreModal.preview.findings.length,
                  })}
                </button>
              </div>
            ) : null}
            <div className="version-modal-note">{t('version.restoreSafeNote')}</div>
          </>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(fileRestore)}
        onClose={() => setFileRestore(null)}
        title={
          fileRestore
            ? t('version.restoreFileTitle', { name: fileRestore.entity.name })
            : ''
        }
        subtitle={t('version.restoreFileDesc')}
        width={480}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setFileRestore(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                if (fileRestore) {
                  void restoreFile(fileRestore.entity, fileRestore.targetPath);
                }
              }}
            >
              {t('version.restoreFile')}
            </button>
          </>
        }
      >
        {fileRestore ? (
          <>
            <div className="version-restore-card">
              <div className="version-restore-card-head">
                <History size={12} />
                {t('version.restoreFileHint')}
              </div>
              <div className="version-restore-row">
                <span className="version-restore-name version-mono">
                  {fileRestore.targetPath}
                </span>
              </div>
            </div>
            {!(
              fileRestore.entity.path === fileRestore.targetPath ||
              fileRestore.entity.path?.endsWith('/' + fileRestore.targetPath)
            ) ? (
              <p className="version-modal-note">{t('version.restoreFilePathHint')}</p>
            ) : null}
            <p className="version-modal-note">{t('version.restoreAutoSave')}</p>
          </>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(sensitiveModal)}
        onClose={() => setModal(null)}
        title={
          sensitiveModal
            ? sensitiveModal.mode === 'restore'
              ? t('version.restoreSensitiveTitle', {
                  count: sensitiveModal.findings.length,
                })
              : sensitiveModal.mode === 'switch'
                ? t('version.switchSensitiveTitle', {
                    count: sensitiveModal.findings.length,
                  })
                : t('version.saveBlockedTitle', { count: sensitiveModal.findings.length })
            : ''
        }
        subtitle={
          sensitiveModal?.mode === 'restore'
            ? t('version.restoreSensitiveBody')
            : sensitiveModal?.mode === 'switch'
              ? t('version.switchSensitiveBody')
              : t('version.saveBlockedDesc')
        }
        width={460}
        footer={
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => fixFinding(sensitiveModal?.findings[0])}
            >
              {sensitiveModal?.findings[0]?.requestId
                ? t('version.openRequest')
                : t('version.goSettings')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                const after = sensitiveModal?.after;
                setModal(null);
                after?.();
              }}
            >
              {sensitiveModal?.mode === 'restore'
                ? t('version.restoreAnyway')
                : sensitiveModal?.mode === 'switch'
                  ? t('version.switchAnyway')
                  : t('version.saveAnyway')}
            </button>
          </>
        }
      >
        {sensitiveModal?.findings.map((finding) => (
          <button
            type="button"
            className="version-finding"
            key={finding.id}
            onClick={() => fixFinding(finding)}
          >
            <span className="version-finding-mark">!</span>
            <div className="version-finding-main">
              <b>
                {finding.name} · {finding.field}
              </b>
              <span>{findingReason(finding, t)}</span>
            </div>
          </button>
        ))}
      </Modal>

      <Modal
        open={Boolean(updateModal)}
        onClose={() => setModal(null)}
        title={t('version.updateTitle')}
        subtitle={
          updateModal
            ? t('version.updateDesc', { count: updateModal.preview.available })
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
        {updateModal ? (
          <>
                        {updateModal.preview.entities.map((entity) => (
              <div className="version-update-entity" key={entity.id}>
                <span className={`version-kind ${entity.kind}`}>
                  {t(KIND_KEY[entity.kind] ?? 'version.kindMod')}
                </span>
                {entity.method ? <MethodBadge method={entity.method} size="xs" /> : null}
                <span>{entity.name}</span>
              </div>
            ))}
            {updateModal.preview.conflicts.map((conflict) => (
              <div className="version-conflict" key={conflict.id}>
                <div className="version-conflict-head">
                  <AlertTriangle size={13} />
                  <b>{conflict.name}</b>
                  <span>
                    {[conflict.workspace, conflict.container].filter(Boolean).join(' · ')}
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
                      className={`version-choice${
                        updateModal.choices[conflict.id] === choice ? ' on' : ''
                      }`}
                      onClick={() =>
                        setModal({
                          ...updateModal,
                          choices: { ...updateModal.choices, [conflict.id]: choice },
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
        open={Boolean(branchModal)}
        onClose={() => setModal(null)}
        title={
          branchModal
            ? t(
                branchModal.branch.remote
                  ? 'version.branchTrackTitle'
                  : 'version.branchSwitchTitle',
                { branch: branchModal.branch.name },
              )
            : ''
        }
        subtitle={t('version.branchSwitchDesc')}
        width={460}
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
                if (branchModal) void switchBranch(branchModal.branch.name);
              }}
            >
              {busy ? <Spinner size={11} /> : null}
              {t('version.branchSwitchAction')}
            </button>
          </>
        }
      >
        {branchModal ? (
          <>
            <div className="version-branch-target">
              <GitBranch size={14} />
              <span>{branchLabel}</span>
              <ChevronRight size={12} />
              <b>{branchModal.branch.name}</b>
            </div>
            <div className="version-modal-note">
              {branchModal.branch.remote
                ? t('version.branchTrackNote', { branch: branchModal.branch.name })
                : t('version.branchLocalNote')}
            </div>
            {findings.length ? (
              <div className="version-restore-warn">
                <div className="version-restore-warn-head">
                  <AlertTriangle size={13} />
                  {t('version.branchSensitiveTitle', { count: findings.length })}
                </div>
                <p>{t('version.branchSensitiveBody')}</p>
              </div>
            ) : null}
            <div className="version-modal-note">{t('version.branchIgnoredNote')}</div>
          </>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(branchCreateModal)}
        onClose={() => setModal(null)}
        title={t('version.branchCreateTitle')}
        subtitle={t('version.branchCreateDesc', { branch: branchLabel })}
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !branchCreateModal?.name.trim()}
              onClick={() => {
                const name = branchCreateModal?.name.trim();
                if (name) void switchBranch(name, false, true);
              }}
            >
              {busy ? <Spinner size={11} /> : null}
              {t('version.branchCreateAction')}
            </button>
          </>
        }
      >
        <input
          className="version-remote-input"
          value={branchCreateModal?.name ?? ''}
          placeholder={t('version.branchNamePlaceholder')}
          spellCheck={false}
          autoFocus
          onChange={(event) =>
            setModal({ kind: 'branch-create', name: event.target.value })
          }
          onKeyDown={(event) => {
            if (event.key === 'Enter' && branchCreateModal?.name.trim() && !busy) {
              event.preventDefault();
              void switchBranch(branchCreateModal.name.trim(), false, true);
            }
          }}
        />
        <div className="version-modal-note">{t('version.branchCreateNote')}</div>
      </Modal>

      <Modal
        open={Boolean(remoteModal)}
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
              disabled={busy || !remoteModal?.url.trim()}
              onClick={() => {
                if (remoteModal) void saveRemote(remoteModal.url);
              }}
            >
              {t('version.saveRemote')}
            </button>
          </>
        }
      >
        <input
          className="version-remote-input"
          value={remoteModal?.url ?? ''}
          placeholder={t('version.remoteUrlPlaceholder')}
          spellCheck={false}
          onChange={(event) => setModal({ kind: 'remote', url: event.target.value })}
        />
      </Modal>
    </div>
  );
}