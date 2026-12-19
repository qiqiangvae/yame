import { useEffect, useRef, useState } from 'react';
import {
  ArrowRightLeft,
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
import { IconButton, Modal } from '../ui';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './ContextMenu';
import { workspaceColor, workspaceInitial } from './workspacePalette';
import { useT } from '../../i18n';

interface NameDialogProps {
  open: boolean;
  inputId: string;
  title: string;
  subtitle?: string;
  initialValue: string;
  confirmLabel: string;
  hint: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}

function WorkspaceNameDialog({
  open,
  inputId,
  title,
  subtitle,
  initialValue,
  confirmLabel,
  hint,
  onCancel,
  onSubmit,
}: NameDialogProps) {
  const t = useT();
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    // The shared Modal focuses its panel 20ms after opening; focus the input
    // slightly later so typing goes straight into the name field.
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, initialValue]);

  const submit = () => {
    const name = value.trim();
    if (!name) return;
    onSubmit(name);
  };

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      subtitle={subtitle}
      width={420}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!value.trim()}
            onClick={submit}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <label className="sidebar-field-label" htmlFor={inputId}>
        {t('dialog.name')}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        className="text-input"
        value={value}
        placeholder={t('dialog.workspaceNamePlaceholder')}
        spellCheck={false}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit();
          }
        }}
      />
      <p className="sidebar-field-hint">{hint}</p>
    </Modal>
  );
}

export function WorkspaceRail() {
  const t = useT();
  const workspaces = useApp((state) => state.workspaces);
  const activeId = useApp((state) => state.data?.workspace.id ?? null);
  const mode = useApp((state) => state.config.theme.mode);
  const switchWorkspace = useApp((state) => state.switchWorkspace);
  const createWorkspace = useApp((state) => state.createWorkspace);
  const renameWorkspace = useApp((state) => state.renameWorkspace);
  const deleteWorkspace = useApp((state) => state.deleteWorkspace);
  const toggleTheme = useApp((state) => state.toggleTheme);
  const sidebarCollapsed = useApp((state) => state.config.ui.sidebarCollapsed);
  const toggleSidebar = useApp((state) => state.toggleSidebar);
  const openSettings = useApp((state) => state.openSettings);
  const askConfirm = useApp((state) => state.askConfirm);
  const newWorkspaceOpen = useApp((state) => state.overlays.newWorkspace);
  const setNewWorkspaceOpen = useApp((state) => state.setNewWorkspaceOpen);

  const [renaming, setRenaming] = useState<WorkspaceMeta | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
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

  return (
    <>
      <aside className="rail" aria-label={t('rail.aria')}>
        <div
          className="rail-drag-space"
          data-tauri-drag-region=""
          aria-hidden="true"
        />
        <div className="rail-workspaces" role="group" aria-label={t('rail.list')}>
          {workspaces.map((workspace, index) => {
            const active = workspace.id === activeId;
            return (
              <button
                key={workspace.id}
                type="button"
                className={`rail-ws ${active ? 'active' : ''}`}
                data-color={workspaceColor(index)}
                aria-current={active ? 'page' : undefined}
                aria-label={t('rail.workspaceAria', { name: workspace.name })}
                title={`${workspace.name}${active ? ` · ${t('rail.current')}` : ''}`}
                onClick={() => {
                  if (!active) void switchWorkspace(workspace.id);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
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

      <WorkspaceNameDialog
        open={newWorkspaceOpen}
        inputId="new-workspace-name"
        title={t('ws.new.title')}
        subtitle={t('ws.new.subtitle')}
        initialValue=""
        confirmLabel={t('ws.new.confirm')}
        hint={t('ws.new.hint')}
        onCancel={() => setNewWorkspaceOpen(false)}
        onSubmit={(name) => {
          setNewWorkspaceOpen(false);
          void createWorkspace(name);
        }}
      />

      <WorkspaceNameDialog
        open={renaming !== null}
        inputId="rename-workspace-name"
        title={t('ws.rename.title')}
        subtitle={renaming ? t('ws.rename.subtitle', { name: renaming.name }) : undefined}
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