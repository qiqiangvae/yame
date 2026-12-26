import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { motion } from 'motion/react';
import {
  ChevronDown,
  CircleOff,
  Droplet,
  History,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../../store';
import { Dropdown, IconButton, type DropdownItem } from '../ui';
import { Tree } from './Tree';
import { HistoryList } from './HistoryList';
import { workspaceColor, workspaceInitial } from './workspacePalette';
import { motionAllowed, motionSec } from '../../lib/motion';
import { useT } from '../../i18n';

const DEFAULT_SIDEBAR_WIDTH = 286;
const MIN_SIDEBAR_WIDTH = 240;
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

  const environmentItems: DropdownItem[] = [];
  if (environments.length) {
    for (const [index, environment] of environments.entries()) {
      environmentItems.push({
        id: environment.id,
        label: environment.name,
        hint: t('common.vars', { count: environment.variables.length }),
        selected: environment.id === activeEnvironment?.id,
        icon: <span className="ws-dot" data-color={workspaceColor(index)} />,
        onSelect: () => void setActiveEnvironment(environment.id),
      });
    }
    environmentItems.push({
      id: '__none',
      label: t('sidebar.noEnvironment'),
      selected: !activeEnvironment,
      icon: <CircleOff size={13} />,
      onSelect: () => void setActiveEnvironment(null),
    });
  } else {
    environmentItems.push({
      id: '__empty',
      label: t('sidebar.noEnvironments'),
      disabled: true,
      onSelect: () => undefined,
    });
  }
  environmentItems.push({
    id: '__manage',
    label: t('sidebar.manageEnvironments'),
    icon: <SlidersHorizontal size={13} />,
    onSelect: () => openWorkspaceSettings('environments'),
  });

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
        width={232}
        align="left"
        items={environmentItems}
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
        <span className={`git-state ${versionCount ? 'warn' : 'ok'}`}>
          <span className="git-dot" aria-hidden="true" />
          {versionCount
            ? t('version.statusChanges', { count: versionCount })
            : t('version.statusClean')}
        </span>
      </button>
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
  const sidebarMode = useApp((state) => state.sidebarMode);
  const setSidebarMode = useApp((state) => state.setSidebarMode);
  const switchWorkspace = useApp((state) => state.switchWorkspace);
  const setNewWorkspaceOpen = useApp((state) => state.setNewWorkspaceOpen);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const sidebarCollapsed = useApp((state) => state.config.ui.sidebarCollapsed);
  const requestNewCollection = useApp((state) => state.requestNewCollection);
  const clearHistory = useApp((state) => state.clearHistory);
  const askConfirm = useApp((state) => state.askConfirm);

  const [clearingHistory, setClearingHistory] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const activeIndex = workspaces.findIndex((workspace) => workspace.id === activeId);
  const color = workspaceColor(Math.max(0, activeIndex));
  const workspaceName = workspaceNameRaw || t('sidebar.noWorkspace');
  const showNewCollection =
    sidebarMode === 'collections' && searchQuery.trim().length === 0;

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

          <div className="sidebar-search">
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              value={searchQuery}
              placeholder={t('sidebar.search')}
              aria-label={t('sidebar.search')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                if (searchQuery) setSearchQuery('');
                else event.currentTarget.blur();
              }}
            />
            {searchQuery ? (
              <IconButton
                size="sm"
                className="sidebar-search-clear"
                label={t('sidebar.clearSearch')}
                title={t('sidebar.clearSearch')}
                icon={<X size={12} />}
                onClick={() => {
                  setSearchQuery('');
                  searchRef.current?.focus();
                }}
              />
            ) : null}
          </div>

          <div className="sidebar-tabs-row">
            <div className="sidebar-tabs" role="group" aria-label={t('sidebar.view')}>
              <button
                type="button"
                className={sidebarMode === 'collections' ? 'on' : ''}
                aria-pressed={sidebarMode === 'collections'}
                onClick={() => setSidebarMode('collections')}
              >
                <span>{t('sidebar.collections')}</span>
                {sidebarMode === 'collections' ? (
                  <SidebarTabUnderline layoutId="sidebar-tab-underline" />
                ) : null}
              </button>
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
            </div>
            {sidebarMode === 'collections' ? (
              showNewCollection ? (
                <IconButton
                  className="sidebar-new-collection"
                  label={t('tree.empty.newCollection')}
                  title={t('tree.empty.newCollection')}
                  icon={<Plus size={13} />}
                  disabled={!hasWorkspace}
                  onClick={requestNewCollection}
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

          <div className="sidebar-content">
            {sidebarMode === 'collections' ? <Tree /> : <HistoryList />}
          </div>

          <SidebarFooter />
        </div>
      </div>
      <SidebarResizer />
    </aside>
  );
}