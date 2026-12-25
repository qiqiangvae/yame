import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  FolderOpen,
  Globe2,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SunMoon,
  Workflow,
} from 'lucide-react';
import { useApp } from '../../store';
import { fuzzyFilter } from '../../lib/fuzzy';
import { walkFlows, walkRequests } from '../../lib/tree';
import { Kbd } from '../ui/Kbd';
import { MethodBadge } from '../ui/MethodBadge';
import { t, useT, type MessageKey } from '../../i18n';

const WORKSPACE_COLORS = ['violet', 'mint', 'amber', 'ocean', 'rose'];

interface PaletteRow {
  key: string;
  label: string;
  sub?: string;
  method?: string;
  icon?: ReactNode;
  keys?: string[];
  workspaceColor?: string;
  workspaceInitial?: string;
  activeLabel?: string;
  run: () => void | Promise<void>;
}

interface IndexedPaletteRow extends PaletteRow {
  index: number;
}

interface PaletteGroup {
  id: string;
  label: string;
  rows: IndexedPaletteRow[];
}

interface PaletteAction {
  id: string;
  labelKey: MessageKey;
  keywordsKey: MessageKey;
  icon: ReactNode;
  keys?: string[];
  run: () => void | Promise<void>;
}

async function revealDataFolder(): Promise<void> {
  const state = useApp.getState();
  if (!state.root) {
    state.toast('info', t('palette.dataFolderUnavailable'));
    return;
  }
  try {
    const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
    await revealItemInDir(state.root);
  } catch (error) {
    state.toast('error', t('palette.revealFailed', { error: String(error) }));
  }
}

const ACTIONS: PaletteAction[] = [
  {
    id: 'new-request',
    labelKey: 'palette.action.newRequest',
    keywordsKey: 'palette.keywords.newRequest',
    icon: <Plus size={15} />,
    keys: ['⌘', 'T'],
    run: () => {
      const state = useApp.getState();
      if (!state.data) {
        state.toast('info', t('palette.openWorkspaceFirst'));
        return;
      }
      void state.newRequest();
    },
  },
  {
    id: 'new-workspace',
    labelKey: 'palette.action.newWorkspace',
    keywordsKey: 'palette.keywords.newWorkspace',
    icon: <Layers size={15} />,
    keys: ['⇧', '⌘', 'N'],
    run: () => useApp.getState().setNewWorkspaceOpen(true),
  },
  {
    id: 'send-request',
    labelKey: 'palette.action.sendRequest',
    keywordsKey: 'palette.keywords.sendRequest',
    icon: <Send size={15} />,
    keys: ['⌘', '↵'],
    run: () => {
      const state = useApp.getState();
      if (!state.activeTabId) {
        state.toast('info', t('palette.noRequestOpen'));
        return;
      }
      if (state.historyTabs[state.activeTabId]) {
        void state.resendHistory(state.activeTabId);
      } else {
        void state.sendRequest(state.activeTabId);
      }
    },
  },
  {
    id: 'save-request',
    labelKey: 'palette.action.saveRequest',
    keywordsKey: 'palette.keywords.saveRequest',
    icon: <Save size={15} />,
    keys: ['⌘', 'S'],
    run: () => {
      const state = useApp.getState();
      if (!state.activeTabId) {
        state.toast('info', t('palette.noRequestOpen'));
        return;
      }
      void state.saveRequestNow(state.activeTabId);
    },
  },
  {
    id: 'toggle-appearance',
    labelKey: 'palette.action.toggleAppearance',
    keywordsKey: 'palette.keywords.toggleAppearance',
    icon: <SunMoon size={15} />,
    keys: ['⇧', '⌘', 'L'],
    run: () => useApp.getState().toggleTheme(),
  },
  {
    id: 'open-settings',
    labelKey: 'palette.action.openSettings',
    keywordsKey: 'palette.keywords.openSettings',
    icon: <Settings size={15} />,
    keys: ['⌘', ','],
    run: () => useApp.getState().openSettings('appearance'),
  },
  {
    id: 'open-workspace-settings',
    labelKey: 'palette.action.openWorkspaceSettings',
    keywordsKey: 'palette.keywords.openWorkspaceSettings',
    icon: <SlidersHorizontal size={15} />,
    run: () => useApp.getState().openWorkspaceSettings(),
  },
  {
    id: 'reveal-data-folder',
    labelKey: 'palette.action.revealDataFolder',
    keywordsKey: 'palette.keywords.revealDataFolder',
    icon: <FolderOpen size={15} />,
    run: () => {
      void revealDataFolder();
    },
  },
  {
    id: 'refresh-git',
    labelKey: 'palette.action.refreshGit',
    keywordsKey: 'palette.keywords.refreshGit',
    icon: <RefreshCw size={15} />,
    run: () => {
      void useApp.getState().refreshGit();
    },
  },
];

function rowId(index: number): string {
  return `palette-option-${index}`;
}

export function CommandPalette() {
  const t = useT();
  const open = useApp((state) => state.overlays.palette);
  const data = useApp((state) => state.data);
  const workspaces = useApp((state) => state.workspaces);

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const requestEntries = useMemo(
    () => (open && data ? walkRequests(data.tree) : []),
    [data, open],
  );
  const flowEntries = useMemo(
    () => (open && data ? walkFlows(data.tree) : []),
    [data, open],
  );
  const activeWorkspaceId = data?.workspace.id ?? null;
  const activeEnvironmentId = data?.workspace.activeEnvironmentId ?? null;

  const groups = useMemo<PaletteGroup[]>(() => {
    // The palette stays mounted while closed; skip indexing and fuzzy
    // matching entirely then.
    if (!open) return [];
    const actionRows: PaletteRow[] = fuzzyFilter(
      ACTIONS,
      query,
      (action) => `${t(action.labelKey)} ${t(action.keywordsKey)}`,
      ACTIONS.length,
    ).map((action) => ({
      key: `action-${action.id}`,
      label: t(action.labelKey),
      icon: action.icon,
      keys: action.keys,
      run: action.run,
    }));

    const requestRows: PaletteRow[] = fuzzyFilter(
      requestEntries,
      query,
      ({ request, path }) =>
        `${request.name} ${request.method} ${request.url} ${path.join(' ')}`,
      50,
    ).map(({ request, path }) => ({
      key: `request-${request.id}`,
      label: request.name,
      sub: path.length ? path.join(' / ') : undefined,
      method: request.method,
      run: () => useApp.getState().openRequest(request.id),
    }));

    const flowRows: PaletteRow[] = fuzzyFilter(
      flowEntries,
      query,
      ({ flow, path }) => `${flow.name} ${path.join(' ')}`,
      50,
    ).map(({ flow, path }) => ({
      key: `flow-${flow.id}`,
      label: flow.name,
      sub: path.length ? path.join(' / ') : undefined,
      icon: <Workflow size={15} />,
      run: () => useApp.getState().openRequest(flow.id),
    }));

    const workspaceRows: PaletteRow[] = fuzzyFilter(
      workspaces,
      query,
      (workspace) => workspace.name,
      workspaces.length || 1,
    ).map((workspace) => {
      const colorIndex = workspaces.findIndex((item) => item.id === workspace.id);
      return {
        key: `workspace-${workspace.id}`,
        label: workspace.name,
        workspaceColor: WORKSPACE_COLORS[(colorIndex < 0 ? 0 : colorIndex) % WORKSPACE_COLORS.length],
        workspaceInitial: workspace.name.trim().slice(0, 1).toUpperCase() || '?',
        activeLabel: workspace.id === activeWorkspaceId ? t('palette.current') : undefined,
        run: () => {
          void useApp.getState().switchWorkspace(workspace.id);
        },
      };
    });

    const environments = data?.environments ?? [];
    const environmentRows: PaletteRow[] = fuzzyFilter(
      environments,
      query,
      (environment) => environment.name,
      environments.length || 1,
    ).map((environment) => ({
      key: `environment-${environment.id}`,
      label: environment.name,
      icon: <Globe2 size={15} />,
      activeLabel: environment.id === activeEnvironmentId ? t('palette.active') : undefined,
      run: () => {
        void useApp.getState().setActiveEnvironment(environment.id);
      },
    }));

    let cursor = 0;
    return [
      { id: 'actions', label: t('palette.actions'), rows: actionRows },
      { id: 'requests', label: t('palette.requests'), rows: requestRows },
      { id: 'flows', label: t('palette.flows'), rows: flowRows },
      { id: 'workspaces', label: t('palette.workspaces'), rows: workspaceRows },
      { id: 'environments', label: t('palette.environments'), rows: environmentRows },
    ]
      .filter((group) => group.rows.length > 0)
      .map((group) => ({
        ...group,
        rows: group.rows.map((row) => ({ ...row, index: cursor++ })),
      }));
  }, [
    activeEnvironmentId,
    activeWorkspaceId,
    data,
    flowEntries,
    open,
    query,
    requestEntries,
    workspaces,
    t,
  ]);

  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const activeIndex = rows.length ? Math.min(selected, rows.length - 1) : -1;

  // Reset search and lock background scrolling when the palette opens.
  useEffect(() => {
    if (!open) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setSelected(0);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => inputRef.current?.focus());

    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [open]);

  // Keep the highlighted row inside the scrollable results area.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    );
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, query, rows.length]);

  if (!open) return null;

  const close = () => useApp.getState().closePalette();

  const execute = (row: PaletteRow) => {
    useApp.getState().closePalette();
    void row.run();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!rows.length) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = activeIndex < 0
        ? 0
        : (activeIndex + delta + rows.length) % rows.length;
      setSelected(next);
      return;
    }

    if (event.key === 'Enter') {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      const row = activeIndex >= 0 ? rows[activeIndex] : undefined;
      if (row) execute(row);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  const activeRow = activeIndex >= 0 ? rows[activeIndex] : undefined;

  return createPortal(
    <div
      className="palette-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="palette-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.aria')}
        onKeyDown={onKeyDown}
      >
        <div className="palette-search">
          <Search size={17} className="palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="palette-input"
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="palette-listbox"
            aria-autocomplete="list"
            aria-activedescendant={activeRow ? rowId(activeRow.index) : undefined}
            aria-label={t('palette.searchAria')}
            placeholder={t('palette.search')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
            }}
            spellCheck={false}
            autoComplete="off"
          />
          <span className="palette-esc" aria-hidden="true">esc</span>
        </div>

        <div className="palette-body" ref={listRef}>
          <div id="palette-listbox" role="listbox" aria-label={t('palette.results')}>
            {rows.length === 0 ? (
              <div className="palette-empty" role="status">
                <span className="palette-empty-icon" aria-hidden="true">
                  <Search size={20} />
                </span>
                <p>{t('palette.empty', { query })}</p>
                <span>{t('palette.emptyHint')}</span>
              </div>
            ) : (
              groups.map((group) => (
                <div
                  className="palette-group"
                  role="group"
                  aria-labelledby={`palette-group-${group.id}`}
                  key={group.id}
                >
                  <div className="palette-group-label" id={`palette-group-${group.id}`}>
                    <span>{group.label}</span>
                    <span className="palette-group-line" aria-hidden="true" />
                  </div>
                  {group.rows.map((row) => {
                    const selected = row.index === activeIndex;
                    return (
                      <button
                        key={row.key}
                        id={rowId(row.index)}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={-1}
                        data-index={row.index}
                        className="palette-row"
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => {
                          if (!selected) setSelected(row.index);
                        }}
                        onClick={() => execute(row)}
                      >
                        {row.method ? (
                          <MethodBadge method={row.method} size="sm" />
                        ) : row.workspaceColor ? (
                          <span
                            className="palette-ws-mark"
                            data-color={row.workspaceColor}
                            aria-hidden="true"
                          >
                            {row.workspaceInitial}
                          </span>
                        ) : (
                          <span className="palette-row-icon" aria-hidden="true">
                            {row.icon}
                          </span>
                        )}
                        <span className="palette-row-label">{row.label}</span>
                        {row.sub ? <span className="palette-row-sub">{row.sub}</span> : null}
                        {row.keys ? (
                          <span className="palette-keys" aria-hidden="true">
                            {row.keys.map((key, keyIndex) => (
                              <Kbd key={`${key}-${keyIndex}`}>{key}</Kbd>
                            ))}
                          </span>
                        ) : row.activeLabel ? (
                          <span className="palette-row-trail">
                            <span className="palette-tail">{row.activeLabel}</span>
                          </span>
                        ) : selected ? (
                          <span className="palette-row-trail">
                            <span className="palette-tail" aria-hidden="true">↵</span>
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>

        <footer className="palette-foot">
          <span className="palette-hint">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {t('palette.navigate')}
          </span>
          <span className="palette-hint">
            <Kbd>↵</Kbd>
            {t('palette.open')}
          </span>
          <span className="palette-hint">
            <Kbd>esc</Kbd>
            {t('palette.close')}
          </span>
          <span className="palette-brand">
            <Sparkles size={12} aria-hidden="true" />
            YAME
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}