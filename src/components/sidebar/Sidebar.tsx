import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { motion } from 'motion/react';
import {
  Braces,
  ChevronDown,
  CircleOff,
  Droplet,
  History,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { findRequest } from '../../lib/tree';
import { useApp } from '../../store';
import type { Environment } from '../../types';
import {
  Dropdown,
  IconButton,
  SearchField,
  type DropdownItem,
  type DropdownSection,
} from '../ui';
import { Tree } from './Tree';
import { HistoryList } from './HistoryList';
import { TempVariablesModal } from '../temp/TempVariables';
import { workspaceColor, workspaceInitial } from './workspacePalette';
import {
  ENV_GROUP_ALL,
  groupEnvironments,
  matchEnvironment,
} from '../../lib/environmentGroups';
import { motionAllowed, motionSec } from '../../lib/motion';
import { useT } from '../../i18n';

const DEFAULT_SIDEBAR_WIDTH = 260;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 420;
const NO_ENVIRONMENTS: never[] = [];
const EASE_OUT = [0.2, 0.8, 0.2, 1] as const;

/**
 * The underline slides between the two view tabs. With reduced motion it is a
 * plain element, so the bar lands on the new tab in the same frame instead of
 * waiting out a projection.
 */
function SidebarTabUnderline({ layoutId }: { layoutId: string }) {
  if (!motionAllowed()) return <span className="sidebar-tab-underline" />;
  return (
    <motion.span
      layoutId={layoutId}
      className="sidebar-tab-underline"
      transition={{ duration: motionSec(0.22), ease: EASE_OUT }}
    />
  );
}

function SidebarFooter() {
  const t = useT();
  const environments = useApp((state) => state.data?.environments ?? NO_ENVIRONMENTS);
  const activeEnvironmentId = useApp(
    (state) => state.data?.workspace.activeEnvironmentId ?? null,
  );
  const hasWorkspace = useApp((state) => state.data !== null);
  const setActiveEnvironment = useApp((state) => state.setActiveEnvironment);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const openVersionPanel = useApp((state) => state.openVersionPanel);
  const versionChanges = useApp((state) => state.versionChanges);
  const tempVariables = useApp((state) => state.tempVariables);
  const [envQuery, setEnvQuery] = useState('');
  const [tempModalOpen, setTempModalOpen] = useState(false);

  const activeEnvironment =
    environments.find((env) => env.id === activeEnvironmentId) ?? null;

  if (!hasWorkspace) {
    return (
      <footer className="sidebar-foot">
        <button
          type="button"
          className="env-chip"
          disabled
          aria-label={t('sidebar.noEnvironmentAvailable')}
          title={t('sidebar.noWorkspaceOpen')}
        >
          <Droplet size={14} className="env-chip-icon" aria-hidden="true" />
          <b>{t('sidebar.noEnvironment')}</b>
          <span className="env-dot" aria-hidden="true" />
          <ChevronDown size={12} className="env-chev" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="git-chip"
          disabled
          aria-label={t('version.title')}
          title={t('sidebar.noWorkspaceOpen')}
        >
          <History size={12} aria-hidden="true" />
          <b>{t('version.title')}</b>
          <span className="git-sep" aria-hidden="true">
            ·
          </span>
          <span className="git-state muted">
            <span className="git-dot" aria-hidden="true" />
            {t('sidebar.noWorkspaceShort')}
          </span>
        </button>
      </footer>
    );
  }

  const envItem = (environment: Environment, index: number): DropdownItem => ({
    id: environment.id,
    label: environment.name,
    hint: t('common.vars', { count: environment.variables.length }),
    selected: environment.id === activeEnvironment?.id,
    icon: <span className="ws-dot" data-color={workspaceColor(index)} />,
    onSelect: () => void setActiveEnvironment(environment.id),
  });

  const query = envQuery.trim().toLowerCase();
  const envSections: DropdownSection[] = query
    ? [
        {
          key: '__results',
          label: '',
          items: environments
            .filter((environment) => matchEnvironment(environment, query).hit)
            .map((environment) => envItem(environment, environments.indexOf(environment))),
        },
      ]
    : groupEnvironments(environments, {
        all: '',
        other: t('wsettings.env.groupOther'),
      })
        .filter((group) => group.key !== ENV_GROUP_ALL)
        .map((group) => ({
          key: group.key || '__other',
          label: group.label,
          items: group.items.map((environment) => envItem(environment, environments.indexOf(environment))),
        }));

  const envFooter: DropdownItem[] = [
    {
      id: '__temp',
      label: t('tempVars.title'),
      hint: tempVariables.length
        ? `${tempVariables.length} · ${t('tempVars.menuHint')}`
        : t('tempVars.menuHint'),
      icon: <Braces size={13} />,
      onSelect: () => setTempModalOpen(true),
    },
    {
      id: '__none',
      label: t('sidebar.noEnvironment'),
      selected: !activeEnvironment,
      icon: <CircleOff size={13} />,
      onSelect: () => void setActiveEnvironment(null),
    },
    {
      id: '__manage',
      label: t('sidebar.manageEnvironments'),
      icon: <SlidersHorizontal size={13} />,
      onSelect: () => openWorkspaceSettings('environments'),
    },
  ];

  const envLabel = activeEnvironment?.name ?? t('sidebar.noEnvironment');
  const envVariableCount = activeEnvironment?.variables.length ?? 0;

  const versionCount = versionChanges.reduce(
    (total, entity) => total + 1 + entity.cascade.length,
    0,
  );

  return (
    <footer className="sidebar-foot">
      <Dropdown
        className="env-chip-anchor"
        width="trigger"
        align="left"
        items={[]}
        sections={envSections}
        footerItems={envFooter}
        search={{
          value: envQuery,
          onChange: setEnvQuery,
          placeholder: t('sidebar.envSearch'),
          label: t('sidebar.envSearch'),
        }}
        emptyState={
          query
            ? t('sidebar.envNoMatch', { query: envQuery.trim() })
            : t('sidebar.noEnvironments')
        }
        trigger={({ open, toggle }) => (
          <button
            type="button"
            className="env-chip"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={t('sidebar.switchEnvironmentActive', { name: envLabel })}
            title={t('sidebar.switchEnvironment')}
            onClick={toggle}
          >
            <Droplet size={14} className="env-chip-icon" aria-hidden="true" />
            <b>{envLabel}</b>
            {activeEnvironment ? (
              <span className="env-vars">
                {t('common.vars', { count: envVariableCount })}
              </span>
            ) : null}
            <span
              className={`env-dot ${activeEnvironment ? 'on' : ''}`}
              aria-hidden="true"
            />
            <ChevronDown size={12} className="env-chev" aria-hidden="true" />
          </button>
        )}
      />

      <button
        type="button"
        className="git-chip"
        onClick={() => openVersionPanel('changes')}
        aria-label={t('version.title')}
        title={t('version.title')}
      >
        <History size={12} aria-hidden="true" />
        <b>{t('version.title')}</b>
        <span className="git-sep" aria-hidden="true">
          ·
        </span>
        <span
          className={`git-state ${versionCount ? 'warn' : 'ok'}`}
          title={
            versionCount
              ? t('version.statusChanges', { count: versionCount })
              : t('version.statusClean')
          }
        >
          <span className="git-dot" aria-hidden="true" />
          <span className="git-state-text">
            {versionCount
              ? t('version.statusChanges', { count: versionCount })
              : t('version.statusClean')}
          </span>
        </span>
      </button>
      <TempVariablesModal open={tempModalOpen} onClose={() => setTempModalOpen(false)} />
    </footer>
  );
}

function SidebarResizer() {
  const t = useT();
  const sidebarWidth = useApp((state) => state.config.ui.sidebarWidth);
  const patchConfig = useApp((state) => state.patchConfig);
  const [dragging, setDragging] = useState(false);

  const clampWidth = (width: number) =>
    Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));

  const setWidth = (width: number) => {
    patchConfig({ ui: { sidebarWidth: clampWidth(width) } });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const grid = event.currentTarget.closest('.app-grid') as HTMLElement | null;
    setDragging(true);
    document.body.classList.add('sidebar-resizing');

    // Resize via the CSS variable; the store is updated once on release so
    // every pointer move does not re-render the shell.
    let latest = sidebarWidth;
    const onMove = (moveEvent: PointerEvent) => {
      latest = clampWidth(startWidth + moveEvent.clientX - startX);
      grid?.style.setProperty('--sidebar-width', `${latest}px`);
    };
    const onUp = () => {
      setDragging(false);
      document.body.classList.remove('sidebar-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (latest !== sidebarWidth) patchConfig({ ui: { sidebarWidth: latest } });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      setWidth(sidebarWidth + (event.key === 'ArrowLeft' ? -8 : 8));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setWidth(DEFAULT_SIDEBAR_WIDTH);
    }
  };

  return (
    <div
      className={`sidebar-resizer ${dragging ? 'dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidebar.resize')}
      aria-valuemin={MIN_SIDEBAR_WIDTH}
      aria-valuemax={MAX_SIDEBAR_WIDTH}
      aria-valuenow={sidebarWidth}
      tabIndex={0}
      title={t('sidebar.resizeHint')}
      onPointerDown={onPointerDown}
      onDoubleClick={() => setWidth(DEFAULT_SIDEBAR_WIDTH)}
      onKeyDown={onKeyDown}
    />
  );
}

export function Sidebar() {
  const t = useT();
  const workspaces = useApp((state) => state.workspaces);
  const activeId = useApp((state) => state.data?.workspace.id ?? null);
  const workspaceNameRaw = useApp((state) => state.data?.workspace.name ?? '');
  const historyCount = useApp((state) => state.data?.history.length ?? 0);
  const hasWorkspace = useApp((state) => state.data !== null);
  const searchQuery = useApp((state) => state.searchQuery);
  const setSearchQuery = useApp((state) => state.setSearchQuery);
  const historyOnlyCurrent = useApp((state) => state.historyOnlyCurrent);
  const setHistoryOnlyCurrent = useApp((state) => state.setHistoryOnlyCurrent);
  // Same rule as HistoryList: the scope only applies while a request tab is
  // active, so the chip and the rows can never disagree.
  const historyScopeRequest = useApp((state) =>
    state.historyOnlyCurrent && state.data
      ? findRequest(state.data.tree, state.activeTabId)
      : null,
  );
  const storedSidebarMode = useApp((state) => state.sidebarMode);
  const setSidebarMode = useApp((state) => state.setSidebarMode);
  // Test mode has one list to show: the case tree. History stays off screen
  // (and keeps its remembered tab for when the user goes back to debug).
  const testMode = useApp((state) => state.mode === 'test');
  const sidebarMode = testMode ? 'requests' : storedSidebarMode;
  const historyScoped = sidebarMode === 'history' && historyScopeRequest !== null;
  const switchWorkspace = useApp((state) => state.switchWorkspace);
  const setNewWorkspaceOpen = useApp((state) => state.setNewWorkspaceOpen);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const sidebarCollapsed = useApp((state) => state.config.ui.sidebarCollapsed);
  const requestNewFolder = useApp((state) => state.requestNewFolder);
  const clearHistory = useApp((state) => state.clearHistory);
  const askConfirm = useApp((state) => state.askConfirm);

  const [clearingHistory, setClearingHistory] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const activeIndex = workspaces.findIndex((workspace) => workspace.id === activeId);
  const color = workspaceColor(Math.max(0, activeIndex));
  const workspaceName = workspaceNameRaw || t('sidebar.noWorkspace');
  const showNewFolder =
    sidebarMode === 'requests' && !testMode && searchQuery.trim().length === 0;

  const clearHistoryWithConfirm = async () => {
    if (!historyCount || clearingHistory) return;
    const ok = await askConfirm({
      title: t('history.clearTitle'),
      message: t('history.clearMessage', { count: historyCount }),
      confirmLabel: t('history.clearConfirm'),
      danger: true,
    });
    if (!ok) return;
    setClearingHistory(true);
    try {
      await clearHistory();
    } finally {
      setClearingHistory(false);
    }
  };

  const workspaceItems: DropdownItem[] = workspaces.map((workspace, index) => ({
    id: workspace.id,
    label: workspace.name,
    selected: workspace.id === activeId,
    icon: <span className="ws-dot" data-color={workspaceColor(index)} />,
    onSelect: () => {
      if (workspace.id !== activeId) void switchWorkspace(workspace.id);
    },
  }));
  workspaceItems.push({
    id: '__new-workspace',
    label: t('rail.newWorkspace'),
    icon: <Plus size={14} />,
    onSelect: () => setNewWorkspaceOpen(true),
  });

  return (
    <aside
      className="sidebar"
      id="app-sidebar"
      aria-label={t('sidebar.aria')}
      inert={sidebarCollapsed || undefined}
    >
      <div className="sidebar-clip">
        <div className="sidebar-inner">
          <header className="sidebar-head">
            <Dropdown
              className="sidebar-ws-switcher"
              width={252}
              align="left"
              items={workspaceItems}
              trigger={({ open, toggle }) => (
                <button
                  type="button"
                  className="sidebar-ws-trigger"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  aria-label={t('sidebar.switchWorkspaceCurrent', { name: workspaceName })}
                  title={t('sidebar.switchWorkspace')}
                  onClick={toggle}
                >
                  <span
                    className="sidebar-ws-mark"
                    data-color={color}
                    aria-hidden="true"
                  >
                    {workspaceInitial(workspaceName, 'Y')}
                  </span>
                  <span className="sidebar-ws-name">
                    <b>{workspaceName}</b>
                    {hasWorkspace ? null : <span>{t('sidebar.noWorkspaceOpen')}</span>}
                  </span>
                  <ChevronDown size={12} className="sidebar-ws-chevron" aria-hidden="true" />
                </button>
              )}
            />
            <IconButton
              className="sidebar-settings-btn"
              label={t('sidebar.workspaceSettings')}
              title={t('sidebar.workspaceSettings')}
              icon={<Settings2 size={15} />}
              disabled={!hasWorkspace}
              onClick={() => openWorkspaceSettings()}
            />
          </header>

          <div className={`sidebar-body${historyScoped ? ' is-history-scoped' : ''}`}>
            <div className="sidebar-chrome">
              <SearchField
                className="sidebar-search"
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder={t(testMode ? 'testMode.search' : 'sidebar.search')}
                inputRef={searchRef}
                clearLabel={t('sidebar.clearSearch')}
                onClear={() => {
                  setSearchQuery('');
                  searchRef.current?.focus();
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (searchQuery) setSearchQuery('');
                  else event.currentTarget.blur();
                }}
              />

              <div className="sidebar-tabs-row">
                <div className="sidebar-tabs" role="group" aria-label={t('sidebar.view')}>
                  <button
                    type="button"
                    className={sidebarMode === 'requests' ? 'on' : ''}
                    aria-pressed={sidebarMode === 'requests'}
                    onClick={() => setSidebarMode('requests')}
                  >
                    <span>{t('sidebar.requests')}</span>
                    {sidebarMode === 'requests' ? (
                      <SidebarTabUnderline layoutId="sidebar-tab-underline" />
                    ) : null}
                  </button>
                  {testMode ? null : (
                    <button
                      type="button"
                      className={sidebarMode === 'history' ? 'on' : ''}
                      aria-pressed={sidebarMode === 'history'}
                      onClick={() => setSidebarMode('history')}
                    >
                      <span>{t('sidebar.history')}</span>
                      {sidebarMode === 'history' ? (
                        <SidebarTabUnderline layoutId="sidebar-tab-underline" />
                      ) : null}
                    </button>
                  )}
                </div>
                {sidebarMode === 'requests' ? (
                  showNewFolder ? (
                    <IconButton
                      className="sidebar-new-folder"
                      label={t('tree.empty.newFolder')}
                      title={t('tree.empty.newFolder')}
                      icon={<Plus size={13} />}
                      disabled={!hasWorkspace}
                      onClick={requestNewFolder}
                    />
                  ) : null
                ) : (
                  <IconButton
                    className="sidebar-clear-history"
                    label={t('history.clear')}
                    title={t('history.clear')}
                    icon={<Trash2 size={13} />}
                    disabled={!historyCount || clearingHistory}
                    onClick={() => void clearHistoryWithConfirm()}
                  />
                )}
              </div>

              {historyScoped && historyScopeRequest ? (
                <div className="history-scope-bar">
                  <History size={12} className="history-scope-icon" aria-hidden="true" />
                  <span className="history-scope-text">
                    {t('history.onlyCurrent', { name: historyScopeRequest.name })}
                  </span>
                  <button
                    type="button"
                    className="history-scope-clear"
                    title={t('history.showAll')}
                    aria-label={t('history.showAll')}
                    onClick={() => setHistoryOnlyCurrent(false)}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </div>

            <div className="sidebar-content">
              {sidebarMode === 'requests' ? <Tree /> : <HistoryList />}
            </div>
          </div>

          <SidebarFooter />
        </div>
      </div>
      <SidebarResizer />
    </aside>
  );
}