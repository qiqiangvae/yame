import { useEffect, useState, type DragEvent } from 'react';
import {
  ArrowDownToLine,
  ArrowRightLeft,
  Check,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Settings,
  Sun,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../store';
import type { WorkspaceMeta } from '../../types';
import { IconButton, NameDialog } from '../ui';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './ContextMenu';
import { workspaceColor, workspaceInitial } from './workspacePalette';
import { useT } from '../../i18n';

export function WorkspaceRail() {
  const t = useT();
  const workspaces = useApp((state) => state.workspaces);
  const activeId = useApp((state) => state.data?.workspace.id ?? null);
  const hiddenIds = useApp((state) => state.config.ui.hiddenWorkspaceIds);
  const mode = useApp((state) => state.config.theme.mode);
  const switchWorkspace = useApp((state) => state.switchWorkspace);
  const createWorkspace = useApp((state) => state.createWorkspace);
  const renameWorkspace = useApp((state) => state.renameWorkspace);
  const deleteWorkspace = useApp((state) => state.deleteWorkspace);
  const moveWorkspace = useApp((state) => state.moveWorkspace);
  const toggleTheme = useApp((state) => state.toggleTheme);
  const sidebarCollapsed = useApp((state) => state.config.ui.sidebarCollapsed);
  const toggleSidebar = useApp((state) => state.toggleSidebar);
  const update = useApp((state) => state.update);
  const downloadUpdate = useApp((state) => state.downloadUpdate);
  const installUpdate = useApp((state) => state.installUpdate);
  const openSettings = useApp((state) => state.openSettings);
  const askConfirm = useApp((state) => state.askConfirm);
  const newWorkspaceOpen = useApp((state) => state.overlays.newWorkspace);
  const setNewWorkspaceOpen = useApp((state) => state.setNewWorkspaceOpen);

  const [renaming, setRenaming] = useState<WorkspaceMeta | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    position: 'before' | 'after';
  } | null>(null);
  const [systemDark, setSystemDark] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    if (mode !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [mode]);

  const isDark = mode === 'dark' || (mode === 'system' && systemDark);

  const confirmDelete = async (workspace: WorkspaceMeta) => {
    if (workspaces.length <= 1) return;
    const ok = await askConfirm({
      title: t('ws.delete.title', { name: workspace.name }),
      message: t('ws.delete.message'),
      confirmLabel: t('ws.delete.confirm'),
      danger: true,
    });
    if (ok) await deleteWorkspace(workspace.id);
  };

  const openWorkspaceMenu = (workspace: WorkspaceMeta, x: number, y: number) => {
    const items: ContextMenuItem[] = [];
    if (workspace.id !== activeId) {
      items.push({
        id: 'switch',
        label: t('rail.switchTo'),
        icon: <ArrowRightLeft size={14} />,
        onSelect: () => void switchWorkspace(workspace.id),
      });
    }
    items.push({
      id: 'rename',
      label: t('rail.rename'),
      icon: <Pencil size={14} />,
      onSelect: () => setRenaming(workspace),
    });
    items.push({
      id: 'delete',
      label: t('rail.delete'),
      icon: <Trash2 size={14} />,
      hint: workspaces.length <= 1 ? t('rail.lastWorkspace') : undefined,
      danger: true,
      disabled: workspaces.length <= 1,
      separator: true,
      onSelect: () => void confirmDelete(workspace),
    });
    setMenu({ x, y, items });
  };

  /**
   * Workspace visibility list. Items rebuild from the store after each toggle
   * so the menu can stay open while several projects are switched on or off.
   */
  const visibilityItems = (x: number, y: number): ContextMenuItem[] => {
    const state = useApp.getState();
    const currentHidden = state.config.ui.hiddenWorkspaceIds;
    const currentId = state.data?.workspace.id ?? null;
    return state.workspaces.map((workspace) => {
      const isActive = workspace.id === currentId;
      return {
        id: `visibility-${workspace.id}`,
        label: workspace.name,
        checked: isActive || !currentHidden.includes(workspace.id),
        hint: isActive ? t('rail.current') : undefined,
        disabled: isActive,
        keepOpen: true,
        onSelect: () => {
          const store = useApp.getState();
          const hidden = store.config.ui.hiddenWorkspaceIds;
          store.patchConfig({
            ui: {
              hiddenWorkspaceIds: hidden.includes(workspace.id)
                ? hidden.filter((id) => id !== workspace.id)
                : [...hidden, workspace.id],
            },
          });
          setMenu({ x, y, items: visibilityItems(x, y) });
        },
      };
    });
  };

  const openVisibilityMenu = (x: number, y: number) => {
    setMenu({ x, y, items: visibilityItems(x, y) });
  };

  const startDrag = (event: DragEvent<HTMLButtonElement>, workspace: WorkspaceMeta) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', workspace.id);
    setMenu(null);
    setDraggingId(workspace.id);
  };

  const endDrag = () => {
    setDraggingId(null);
    setDropTarget(null);
  };

  const dragOver = (event: DragEvent<HTMLButtonElement>, workspace: WorkspaceMeta) => {
    if (!draggingId || draggingId === workspace.id) {
      setDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      (event.clientY - rect.top) / rect.height < 0.5 ? 'before' : 'after';
    setDropTarget((current) =>
      current?.id === workspace.id && current.position === position
        ? current
        : { id: workspace.id, position },
    );
  };

  const drop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const target = dropTarget;
    const dragged = draggingId;
    endDrag();
    if (!target || !dragged) return;
    // Hidden workspaces keep their slots, so the index counts the full list.
    const rest = workspaces.filter((workspace) => workspace.id !== dragged);
    const targetIndex = rest.findIndex((workspace) => workspace.id === target.id);
    if (targetIndex < 0) return;
    void moveWorkspace(dragged, targetIndex + (target.position === 'after' ? 1 : 0));
  };

  return (
    <>
      <aside
        className="rail"
        aria-label={t('rail.aria')}
        onContextMenu={(event) => {
          event.preventDefault();
          openVisibilityMenu(event.clientX, event.clientY);
        }}
      >
        <div
          className="rail-drag-space"
          data-tauri-drag-region=""
          aria-hidden="true"
        />
        <div className="rail-workspaces" role="group" aria-label={t('rail.list')}>
          {workspaces.map((workspace, index) => {
            const active = workspace.id === activeId;
            if (!active && hiddenIds.includes(workspace.id)) return null;
            return (
              <button
                key={workspace.id}
                type="button"
                className={`rail-ws ${active ? 'active' : ''} ${
                  draggingId === workspace.id ? 'is-dragging' : ''
                } ${
                  dropTarget?.id === workspace.id ? `is-drop-${dropTarget.position}` : ''
                }`}
                data-color={workspaceColor(index)}
                draggable
                aria-current={active ? 'page' : undefined}
                aria-label={t('rail.workspaceAria', { name: workspace.name })}
                title={`${workspace.name}${active ? ` · ${t('rail.current')}` : ''}`}
                onDragStart={(event) => startDrag(event, workspace)}
                onDragEnd={endDrag}
                onDragOver={(event) => dragOver(event, workspace)}
                onDrop={drop}
                onClick={() => {
                  if (!active) void switchWorkspace(workspace.id);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  openWorkspaceMenu(workspace, event.clientX, event.clientY);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
                    return;
                  }
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openWorkspaceMenu(workspace, rect.right - 4, rect.bottom + 4);
                }}
              >
                {workspaceInitial(workspace.name)}
              </button>
            );
          })}
          <button
            type="button"
            className="rail-ws rail-ws-add"
            aria-label={t('rail.newWorkspace')}
            title={t('rail.newWorkspace')}
            onClick={() => setNewWorkspaceOpen(true)}
          >
            <Plus size={16} />
          </button>
        </div>
        <div className="rail-divider" aria-hidden="true" />
        <div className="rail-spacer" data-tauri-drag-region="" aria-hidden="true" />
        <div className="rail-actions">
          {update.phase === 'available' ||
          update.phase === 'downloading' ||
          update.phase === 'downloaded' ? (
            <IconButton
              className={`rail-btn rail-update ${update.phase === 'downloaded' ? 'ready' : ''}`}
              label={t(
                update.phase === 'downloaded'
                  ? 'rail.updateReady'
                  : update.phase === 'downloading'
                    ? 'rail.updateDownloading'
                    : 'rail.updateAvailable',
                { version: update.info?.latestVersion ?? '' },
              )}
              icon={
                update.phase === 'downloading' ? (
                  <Loader2 className="rail-update-spin" size={16} />
                ) : update.phase === 'downloaded' ? (
                  <Check size={16} />
                ) : (
                  <ArrowDownToLine size={16} />
                )
              }
              onClick={() => {
                if (update.phase === 'downloaded') void installUpdate();
                else if (update.phase === 'available') void downloadUpdate();
              }}
            />
          ) : null}
          <IconButton
            className="rail-btn"
            label={t(sidebarCollapsed ? 'rail.expandSidebar' : 'rail.collapseSidebar')}
            title={t(sidebarCollapsed ? 'rail.expandSidebar' : 'rail.collapseSidebar')}
            icon={
              sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />
            }
            aria-expanded={!sidebarCollapsed}
            aria-controls="app-sidebar"
            active={sidebarCollapsed}
            onClick={toggleSidebar}
          />
          <IconButton
            className="rail-btn"
            label={t('rail.toggleAppearance')}
            title={t('rail.toggleAppearance')}
            icon={isDark ? <Sun size={16} /> : <Moon size={16} />}
            onClick={toggleTheme}
          />
          <IconButton
            className="rail-btn"
            label={t('rail.settings')}
            title={t('rail.settings')}
            icon={<Settings size={16} />}
            onClick={() => openSettings('appearance')}
          />
          <div className="rail-avatar" role="img" aria-label={t('rail.profile')} title="Yame">
            Y
          </div>
        </div>
      </aside>

      <ContextMenu menu={menu} onClose={() => setMenu(null)} />

      <NameDialog
        open={newWorkspaceOpen}
        inputId="new-workspace-name"
        title={t('ws.new.title')}
        subtitle={t('ws.new.subtitle')}
        placeholder={t('dialog.workspaceNamePlaceholder')}
        initialValue=""
        confirmLabel={t('ws.new.confirm')}
        hint={t('ws.new.hint')}
        onCancel={() => setNewWorkspaceOpen(false)}
        onSubmit={(name) => {
          setNewWorkspaceOpen(false);
          void createWorkspace(name);
        }}
      />

      <NameDialog
        open={renaming !== null}
        inputId="rename-workspace-name"
        title={t('ws.rename.title')}
        subtitle={renaming ? t('ws.rename.subtitle', { name: renaming.name }) : undefined}
        placeholder={t('dialog.workspaceNamePlaceholder')}
        initialValue={renaming?.name ?? ''}
        confirmLabel={t('ws.rename.confirm')}
        hint={t('ws.rename.hint')}
        onCancel={() => setRenaming(null)}
        onSubmit={(name) => {
          const target = renaming;
          setRenaming(null);
          if (target) void renameWorkspace(target.id, name);
        }}
      />
    </>
  );
}