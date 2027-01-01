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
  BookOpen,
  Cookie,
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
import { api } from '../../api';
import { useApp } from '../../store';
import { fuzzyFilter } from '../../lib/fuzzy';
import { walkFlows, walkRequests } from '../../lib/tree';
import { Kbd } from '../ui/Kbd';
import { MethodBadge } from '../ui/MethodBadge';
import { AnimatePresence, motion } from 'motion/react';
import { panelTransition, scrimTransition } from '../../lib/motion';
import { t, useLocale, useT, type MessageKey } from '../../i18n';
import { helpDocsFor } from '../../lib/helpContent';
import { searchHelp } from '../../lib/helpDocs';

interface PaletteRow {
  key: string;
  label: string;
  sub?: string;
  method?: string;
  icon?: ReactNode;
  keys?: string[];
  activeLabel?: string;
  run: () => void | Promise<void>;
}

type PaletteCategoryId =
  | 'requests'
  | 'flows'
  | 'actions'
  | 'environments'
  | 'help';

interface PaletteCategory {
  id: PaletteCategoryId;
  label: string;
  rows: PaletteRow[];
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
    run: () => useApp.getState().openSettings(),
  },
  {
    id: 'open-workspace-settings',
    labelKey: 'palette.action.openWorkspaceSettings',
    keywordsKey: 'palette.keywords.openWorkspaceSettings',
    icon: <SlidersHorizontal size={15} />,
    run: () => useApp.getState().openWorkspaceSettings(),
  },
  {
    id: 'open-cookie-jar',
    labelKey: 'palette.action.openCookieJar',
    keywordsKey: 'palette.keywords.openCookieJar',
    icon: <Cookie size={15} />,
    run: () => useApp.getState().openWorkspaceSettings('cookies'),
  },
  {
    id: 'clear-cookie-jar',
    labelKey: 'palette.action.clearCookieJar',
    keywordsKey: 'palette.keywords.clearCookieJar',
    icon: <Cookie size={15} />,
    run: async () => {
      const state = useApp.getState();
      if (!state.data) {
        state.toast('info', t('palette.openWorkspaceFirst'));
        return;
      }
      const workspaceId = state.data.workspace.id;
      try {
        const cookies = await api.listCookies(workspaceId);
        if (!cookies.length) {
          state.toast('info', t('cookieJar.alreadyEmpty'));
          return;
        }
        const ok = await state.askConfirm({
          title: t('cookieJar.clearAll'),
          message: t('cookieJar.clearConfirm', { count: cookies.length }),
          confirmLabel: t('cookieJar.clearAll'),
          danger: true,
        });
        if (!ok) return;
        await api.clearCookies(workspaceId, null);
        state.toast('success', t('cookieJar.cleared', { count: cookies.length }));
      } catch (error) {
        state.toast('error', String(error));
      }
    },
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
  const locale = useLocale();
  const open = useApp((state) => state.overlays.palette);
  const liveData = useApp((state) => (state.overlays.palette ? state.data : null));
  // The exiting panel keeps its rows instead of flashing empty: hold the last
  // data the palette actually opened with.
  const lastData = useRef(liveData);
  if (liveData) lastData.current = liveData;
  const data = liveData ?? lastData.current;

  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<PaletteCategoryId>('requests');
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
  const activeEnvironmentId = data?.workspace.activeEnvironmentId ?? null;

  const categories = useMemo<PaletteCategory[]>(() => {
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

    // Help topics only show up once a query is typed, so an empty palette
    // keeps its requests / flows / actions order.
    const helpRows: PaletteRow[] = query.trim()
      ? searchHelp(query, helpDocsFor(locale)).map((hit, index) => ({
          key: `help-${hit.section}-${index}`,
          label: hit.title,
          sub: hit.sub || undefined,
          icon: <BookOpen size={15} />,
          run: () => useApp.getState().openHelp(hit.section),
        }))
      : [];

    const all: Array<PaletteCategory & { hasData: boolean }> = [
      { id: 'requests', label: t('palette.requests'), rows: requestRows, hasData: requestEntries.length > 0 },
      { id: 'flows', label: t('palette.flows'), rows: flowRows, hasData: flowEntries.length > 0 },
      { id: 'actions', label: t('palette.actions'), rows: actionRows, hasData: ACTIONS.length > 0 },
      { id: 'environments', label: t('palette.environments'), rows: environmentRows, hasData: environments.length > 0 },
      { id: 'help', label: t('palette.help'), rows: helpRows, hasData: helpRows.length > 0 },
    ];
    return all
      .filter((category) => category.hasData)
      .map(({ id, label, rows }) => ({ id, label, rows }));
  }, [
    activeEnvironmentId,
    data,
    flowEntries,
    locale,
    open,
    query,
    requestEntries,
    t,
  ]);

  const activeCategory = categories.find((category) => category.id === tab) ?? categories[0];
  const activeCategoryId = activeCategory?.id;
  const rows = activeCategory?.rows ?? [];
  const activeIndex = rows.length ? Math.min(selected, rows.length - 1) : -1;
  const hasOtherMatches = categories.some(
    (category) => category.id !== activeCategoryId && category.rows.length > 0,
  );

  // Reset search and lock background scrolling when the palette opens.
  useEffect(() => {
    if (!open) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setTab('requests');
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

  const close = () => useApp.getState().closePalette();

  const execute = (row: PaletteRow) => {
    useApp.getState().closePalette();
    void row.run();
  };

  const switchTab = (next: PaletteCategoryId) => {
    setTab(next);
    setSelected(0);
    listRef.current?.scrollTo({ top: 0 });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === 'Tab') {
      if (!categories.length) return;
      event.preventDefault();
      const current = categories.findIndex((category) => category.id === activeCategoryId);
      const delta = event.shiftKey ? -1 : 1;
      const nextIndex = current < 0
        ? (delta > 0 ? 0 : categories.length - 1)
        : (current + delta + categories.length) % categories.length;
      const next = categories[nextIndex];
      if (next && next.id !== activeCategoryId) switchTab(next.id);
      return;
    }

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
    // The palette is a spring, not a keyframe: closing and hitting ⌘K again
    // reverses it from wherever it is instead of finishing the exit first.
    <AnimatePresence>
      {open ? (
        <motion.div
          key="palette-layer"
          className="palette-layer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={scrimTransition()}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
      <motion.div
        key="palette-panel"
        className="palette-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.aria')}
        initial={{ opacity: 0, y: -6, scale: 0.995 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.995 }}
        transition={panelTransition()}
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
            aria-activedescendant={activeRow ? rowId(activeIndex) : undefined}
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

        <div
          className="palette-tabs"
          role="tablist"
          aria-label={t('palette.categories')}
        >
          {categories.map((category) => {
            const isActive = category.id === activeCategoryId;
            return (
              <button
                key={category.id}
                id={`palette-tab-${category.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls="palette-listbox"
                tabIndex={-1}
                data-empty={category.rows.length === 0}
                className="palette-tab"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!isActive) switchTab(category.id);
                }}
              >
                <span>{category.label}</span>
                <span className="palette-tab-count count-quiet">{category.rows.length}</span>
              </button>
            );
          })}
          <span className="palette-tab-hint" aria-hidden="true">
            <Kbd>⇧</Kbd>
            <Kbd>Tab</Kbd>
            {t('palette.switchCategory')}
          </span>
        </div>

        <div className="palette-body" ref={listRef}>
          <div
            id="palette-listbox"
            role="listbox"
            aria-label={activeCategory?.label ?? t('palette.results')}
          >
            {rows.length === 0 ? (
              <div className="palette-empty" role="status">
                <span className="palette-empty-icon" aria-hidden="true">
                  <Search size={20} />
                </span>
                <p>{t('palette.empty', { query })}</p>
                {hasOtherMatches ? <span>{t('palette.emptyTabHint')}</span> : null}
              </div>
            ) : (
              rows.map((row, index) => {
                const selected = index === activeIndex;
                return (
                  <button
                    key={row.key}
                    id={rowId(index)}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    data-index={index}
                    className="palette-row"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => {
                      if (!selected) setSelected(index);
                    }}
                    onClick={() => execute(row)}
                  >
                    {row.method ? (
                      <MethodBadge method={row.method} size="sm" />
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
              })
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
            <Kbd>⇧</Kbd>
            <Kbd>Tab</Kbd>
            {t('palette.switchCategory')}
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
        </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}