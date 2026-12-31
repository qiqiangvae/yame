import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Ambient } from './components/shell/Ambient';
import { CustomBackground } from './components/shell/CustomBackground';
import { StatusBar } from './components/shell/StatusBar';
import { WorkspaceRail } from './components/sidebar/WorkspaceRail';
import { Sidebar } from './components/sidebar/Sidebar';
import { TabBar } from './components/request/TabBar';
import { RequestPanel } from './components/request/RequestPanel';
import { CurlPasteDialog } from './components/request/CurlPasteDialog';
import { FlowPanel } from './components/flow/FlowPanel';
import { BatchRunDock } from './components/flow/BatchRunDock';
import { ResponsePanel } from './components/response/ResponsePanel';
import { CommandPalette } from './components/palette/CommandPalette';
import { TestRunView } from './components/testmode/TestRunView';
import { SystemSettings } from './components/settings/SystemSettings';
import { WorkspaceSettings } from './components/settings/WorkspaceSettings';
import { VersionPanel } from './components/version/VersionPanel';
import { ChangelogPanel } from './components/update/ChangelogPanel';
import { HelpPanel } from './components/help/HelpPanel';
import { ComparePanel } from './components/compare/ComparePanel';
import { ConfirmDialog, Spinner, ToastStack } from './components/ui';
import { useApp } from './store';
import { api } from './api';
import { applyTheme, watchSystemTheme } from './lib/theme';
import { motionAllowed } from './lib/motion';
import type { AppMode } from './lib/testMode';
import { findFlow, walkRequests } from './lib/tree';
import { responseViewModeOf } from './lib/responseViewMode';
import { nextTabIndex } from './lib/tabNav';
import { useT } from './i18n';
import { CodeXml, SquareCheck } from 'lucide-react';

/**
 * Split fraction below which releasing the splitter folds the response panel
 * into its bar instead of persisting a tiny `--split`. Mirrors the "drag to
 * < 120px" acceptance rule: 0.30 request-space floor on a ~600px stack puts a
 * release at ≤ 0.31 in the fold zone. Values under 0.33 are never persisted.
 */
const FOLD_THRESHOLD = 0.33;

const hasIpc = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const inTauri = hasIpc && !(window as unknown as { __YAME_BROWSER_MOCK__?: boolean }).__YAME_BROWSER_MOCK__;

/**
 * Whole-window switch between debug and test. The veil fades in over the
 * outgoing view, the mode flips at its peak, and the panels slide in from the
 * side the user is heading to; reduced motion skips the whole sequence.
 */
const SWITCH_TOTAL_MS = 570;
const SWITCH_SWAP_MS = 175;

function ModeSwitchVeil({ mode }: { mode: AppMode }) {
  const t = useT();
  return (
    <div className="mode-veil" aria-hidden="true">
      <div className="mode-veil-mark">
        <span className="mode-veil-glyph">
          {mode === 'test' ? <SquareCheck size={25} /> : <CodeXml size={25} />}
        </span>
        <span className="mode-veil-label">
          {t(mode === 'test' ? 'testMode.nameTest' : 'testMode.nameDebug')}
        </span>
      </div>
    </div>
  );
}

function PaneSplitter({
  disabled = false,
  onCollapse,
}: {
  /** The response panel is a 41px bar: there is no geometry to drag. */
  disabled?: boolean;
  /** Dragging the response pane below the fold threshold snaps it shut. */
  onCollapse?: () => void;
}) {
  const t = useT();
  const split = useApp((state) => state.config.ui.split);
  const patchConfig = useApp((state) => state.patchConfig);
  const [dragging, setDragging] = useState(false);
  const handleRef = useRef<HTMLDivElement>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // Idle/low-geometry guard: never arm a drag whose `rect` would go stale
    // the moment the panel folds or expands mid-gesture.
    if (disabled) return;
    event.preventDefault();
    const panes = handleRef.current?.parentElement;
    if (!panes) return;
    const rect = panes.getBoundingClientRect();
    setDragging(true);
    // The fold transition on `flex-basis` must not fight the live drag: each
    // pointer move would restart a 300ms eased catch-up and read as lag.
    panes.classList.add('is-splitting');
    // Update the CSS variable directly while dragging so the whole shell is
    // not re-rendered on every pointer move; persist once on release.
    let latest = split;
    const onMove = (moveEvent: PointerEvent) => {
      const fraction = (moveEvent.clientY - rect.top) / rect.height;
      latest = Math.min(0.7, Math.max(0.3, Number(fraction.toFixed(3))));
      panes.style.setProperty('--split', String(latest));
    };
    const onUp = () => {
      setDragging(false);
      panes.classList.remove('is-splitting');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      // Dragging the response pane shut is the fold gesture. The live drag
      // already painted the collapsed geometry, so this only commits the
      // intent — `--split` keeps the user's last usable value, never a fold.
      if (latest <= FOLD_THRESHOLD) {
        panes.style.removeProperty('--split');
        onCollapse?.();
        return;
      }
      if (latest !== split) patchConfig({ ui: { split: latest } });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      ref={handleRef}
      className={`split-handle ${dragging ? 'dragging' : ''} ${disabled ? 'disabled' : ''}`}
      onPointerDown={onPointerDown}
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('app.splitterAria')}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : undefined}
      onDoubleClick={() => {
        if (disabled) return;
        patchConfig({ ui: { split: 0.46 } });
      }}
    />
  );
}

export default function App() {
  const t = useT();
  const ready = useApp((state) => state.ready);
  const bootError = useApp((state) => state.bootError);
  const boot = useApp((state) => state.boot);
  // App is the shell: keep its subscriptions narrow so per-keystroke edits and
  // splitter drags do not re-render every panel.
  const hasData = useApp((state) => Boolean(state.data));
  const activeFlow = useApp((state) =>
    state.data && state.activeTabId ? findFlow(state.data.tree, state.activeTabId) : null,
  );
  const background = useApp((state) => state.config.theme.background);
  const backgroundImage = useApp((state) => state.config.theme.backgroundImage);
  const backgroundScrim = useApp((state) => state.config.theme.backgroundScrim);
  const backgroundBlur = useApp((state) => state.config.theme.backgroundBlur);
  const themeMode = useApp((state) => state.config.theme.mode);
  const sidebarWidth = useApp((state) => state.config.ui.sidebarWidth);
  const sidebarCollapsed = useApp((state) => state.config.ui.sidebarCollapsed);
  const split = useApp((state) => state.config.ui.split);
  const activeTabId = useApp((state) => state.activeTabId);
  // The response panel decides its own height from its status plus the tab's
  // fold intent. Read the two primitives here (never the whole map) so a fold
  // in one tab does not re-render the shell's tree for every other tab.
  const responseStatus = useApp((state) =>
    state.activeTabId ? state.responses[state.activeTabId]?.status : undefined,
  );
  const responseFolded = useApp((state) =>
    Boolean(state.activeTabId && state.responseCollapsed[state.activeTabId]),
  );
  const responseGranted = useApp((state) =>
    Boolean(state.activeTabId && state.responseGranted[state.activeTabId]),
  );
  const booted = useRef(false);

  // The transition is driven by class names on the grid, not by per-frame
  // React state: the veil runs its own 0.44s fade, the panels slide in when
  // the mode actually flips, and the classes are cleared after both.
  const storeMode = useApp((state) => state.mode);
  const [switchPhase, setSwitchPhase] = useState<'veil' | 'enter' | null>(null);
  const lastMode = useRef<AppMode>(storeMode);

  useEffect(() => {
    if (storeMode === lastMode.current) return;
    lastMode.current = storeMode;
    if (!motionAllowed()) {
      setSwitchPhase(null);
      return;
    }
    const timers: number[] = [];
    setSwitchPhase('veil');
    timers.push(
      window.setTimeout(() => setSwitchPhase('enter'), SWITCH_SWAP_MS),
      window.setTimeout(() => setSwitchPhase(null), SWITCH_TOTAL_MS),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [storeMode]);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    void boot();
  }, [boot]);

  useEffect(() => {
    if (themeMode !== 'system') return;
    return watchSystemTheme(() => applyTheme(useApp.getState().config.theme));
  }, [themeMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const state = useApp.getState();
      const active = state.activeTabId;

      if (event.ctrlKey && !event.metaKey && event.key === 'Tab') {
        event.preventDefault();
        const index = nextTabIndex(
          active ? state.tabs.indexOf(active) : -1,
          state.tabs.length,
          event.shiftKey ? -1 : 1,
        );
        if (index >= 0) state.setActiveTab(state.tabs[index]!);
      } else if (mod && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        const target = state.tabs[Number(event.key) - 1];
        if (target) state.setActiveTab(target);
      } else if (mod && event.shiftKey && key === 't') {
        event.preventDefault();
        state.reopenClosedTab();
      } else if (mod && key === 'k') {
        event.preventDefault();
        if (state.overlays.palette) state.closePalette();
        else state.openPalette();
      } else if (mod && event.key === 'Enter') {
        event.preventDefault();
        if (active) {
          if (state.historyTabs[active]) void state.resendHistory(active);
          else if (state.data && findFlow(state.data.tree, active)) void state.runFlow(active);
          else void state.sendRequest(active);
        }
      } else if (mod && key === 's') {
        event.preventDefault();
        if (active) void state.saveRequestNow(active);
      } else if (mod && key === 't') {
        event.preventDefault();
        void state.newRequest();
      } else if (mod && key === 'w') {
        event.preventDefault();
        if (active) state.closeTab(active);
      } else if (mod && key === 'b') {
        event.preventDefault();
        state.toggleSidebar();
      } else if (mod && event.shiftKey && key === 'l') {
        event.preventDefault();
        state.toggleTheme();
      } else if (mod && event.shiftKey && key === 'n') {
        event.preventDefault();
        state.setNewWorkspaceOpen(true);
      } else if (event.key === 'Escape') {
        state.closePalette();
        state.closeSettings();
        state.closeWorkspaceSettings();
        state.closeHelp();
        state.setNewWorkspaceOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!ready || !hasIpc) return;
    let cancelled = false;
    (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const flags = await invoke<{
          state?: string | null;
          autosend?: string | null;
          theme?: string | null;
          request?: string | null;
          layout?: string | null;
          export?: string | null;
          sidebar?: string | null;
          settingsSection?: string | null;
          workspaceSection?: string | null;
          helpSection?: string | null;
        }>('dev_flags');
        if (cancelled) return;
        const state = useApp.getState();
        if (flags.export) {
          const data = state.data;
          const scrubbed = data
            ? {
                ...data,
                environments: data.environments.map((environment) => ({
                  ...environment,
                  variables: environment.variables.map((variable) =>
                    variable.secret ? { ...variable, value: 'dev-secret' } : variable,
                  ),
                })),
              }
            : null;
          const fixture = {
            root: state.root,
            config: state.config,
            workspaces: state.workspaces,
            activeWorkspace: scrubbed,
            platform: state.platform,
            gitAvailable: state.gitAvailable,
          };
          api
            .writeDevExport(JSON.stringify(fixture, null, 2))
            .catch((error) => console.warn('[yame] fixture export failed', error));
        }
        if (flags.layout) {
          const existing = document.getElementById('yame-layout-debug');
          const pre = existing ?? document.createElement('pre');
          pre.id = 'yame-layout-debug';
          pre.style.cssText =
            'position:fixed;right:8px;bottom:8px;z-index:99999;margin:0;padding:8px;border-radius:8px;background:rgba(0,0,0,.82);color:#9effc7;font:10px/1.5 ui-monospace,monospace;white-space:pre;pointer-events:none;';
          if (!existing) document.body.append(pre);
          const measure = () => {
            const box = (selector: string) => {
              const element = document.querySelector(selector);
              if (!element) return 'none';
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return `${Math.round(rect.top)}..${Math.round(rect.bottom)} h${Math.round(rect.height)} o${style.opacity} v${style.visibility} z${style.zIndex} ov${style.overflow}`;
            };
            const snapshot = useApp.getState();
            const treeSummary = (snapshot.data?.tree ?? [])
              .map((node) => `${node.name}:${node.type === 'folder' ? node.children.length : 0}`)
              .join(', ');
            pre.textContent = [
              `viewport ${window.innerWidth}x${window.innerHeight}`,
              `main   ${box('.workspace-main')}`,
              `tabbar ${box('.tabbar')}`,
              `panes  ${box('.panes')}`,
              `req    ${box('.pane-request')}`,
              `res    ${box('.pane-response')}`,
              `status ${box('.statusbar')}`,
              `root   ${box('#root')}`,
              `rows   ${document.querySelectorAll('.tree-row').length} requests ${document.querySelectorAll('.tree-row.request').length} children ${document.querySelectorAll('.tree-children').length}`,
              `tree   ${treeSummary || 'none'}`,
              `scroll ${box('.tree-scroll')}`,
            ].join('\n');
          };
          measure();
          window.setInterval(measure, 800);
        }
        if (flags.theme === 'light' || flags.theme === 'dark') {
          state.setTheme({ mode: flags.theme });
        }
        if (flags.sidebar === 'history') {
          state.setSidebarMode('history');
        }
        const requests = state.data ? walkRequests(state.data.tree).map((item) => item.request) : [];
        const wanted = flags.request?.trim().toLowerCase();
        const target =
          (wanted
            ? requests.find(
                (request) =>
                  request.name.toLowerCase() === wanted || request.id === flags.request,
              )
            : null) ??
          requests.find((request) => request.name.toLowerCase().includes(wanted ?? '')) ??
          requests[0];
        if (target) state.openRequest(target.id);
        if (flags.autosend && target) {
          window.setTimeout(() => {
            void useApp.getState().sendRequest(target.id);
          }, 700);
        }
        window.setTimeout(() => {
          if (cancelled) return;
          const current = useApp.getState();
          if (flags.state === 'settings')
            current.openSettings(
              (flags.settingsSection as typeof current.overlays.settingsSection) ?? 'general',
            );
          else if (flags.state === 'settings-git') current.openWorkspaceSettings('git');
          else if (flags.state === 'workspace-settings')
            current.openWorkspaceSettings(
              (flags.workspaceSection as typeof current.overlays.workspaceSettingsSection) ??
                'general',
            );
          else if (flags.state === 'workspace-git')
            current.openWorkspaceSettings('git');
          else if (flags.state === 'version') current.openVersionPanel('changes');
          else if (flags.state === 'version-history') current.openVersionPanel('history');
          else if (flags.state === 'version-sensitive') current.openVersionPanel('changes');
          else if (flags.state === 'version-detail') current.openVersionPanel('history');
          else if (flags.state === 'palette') current.openPalette();
          else if (flags.state === 'help')
            current.openHelp(
              (flags.helpSection as Parameters<typeof current.openHelp>[0]) ?? 'quickstart',
            );
        }, 420);
      } catch {
        // Dev flags are optional.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready]);

  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    let closing = false;
    (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const current = getCurrentWindow();
        unlisten = await current.onCloseRequested(async (event) => {
          if (closing) return;
          event.preventDefault();
          closing = true;
          try {
            await useApp.getState().flushSaves();
            await api.patchConfig(useApp.getState().config);
          } catch (error) {
            console.warn('[yame] close flush failed', error);
          }
          await current.close();
        });
      } catch (error) {
        console.warn('[yame] window close hook unavailable', error);
      }
    })();
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen('yame://data-changed', () => {
          void useApp.getState().applyExternalChange();
        });
      } catch (error) {
        console.warn('[yame] data change listener unavailable', error);
      }
    })();
    return () => unlisten?.();
  }, []);

  // The Yame menu (settings, check for updates, view changelog) is Rust's; the
  // front end only reacts to what it emits.
  useEffect(() => {
    if (!inTauri) return;
    const unlisteners: (() => void)[] = [];
    let cancelled = false;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const bind = async (event: string, run: () => void) => {
          const off = await listen(event, run);
          if (cancelled) off();
          else unlisteners.push(off);
        };
        await bind('yame://menu/settings', () => useApp.getState().openSettings());
        // "Check for updates…" installs what is already downloaded; otherwise
        // it checks again.
        await bind('yame://menu/check-update', () => {
          const state = useApp.getState();
          if (state.update.phase === 'downloaded') void state.installUpdate();
          else void state.checkUpdate(true);
        });
        await bind('yame://menu/view-changelog', () => {
          void useApp.getState().openChangelog();
        });
        await bind('yame://menu/help', () => useApp.getState().openHelp());
      } catch (error) {
        console.warn('[yame] menu listener unavailable', error);
      }
    })();
    return () => {
      cancelled = true;
      unlisteners.forEach((off) => off());
    };
  }, []);

  if (!ready) {
    return (
      <div className="app-loading">
        <div className="mark">Y</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Spinner size={14} />
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('app.loading')}</span>
        </div>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="app-error">
        <div className="mark">!</div>
        <h1>{t('app.bootErrorTitle')}</h1>
        <p>{bootError}</p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            useApp.setState({ ready: false, bootError: null });
            booted.current = true;
            void useApp.getState().boot();
          }}
        >
          {t('app.retry')}
        </button>
      </div>
    );
  }

  const gridStyle = { '--sidebar-width': `${sidebarWidth}px` } as CSSProperties;
  const panesStyle = { '--split': split } as CSSProperties;
  const responseFolding =
    responseViewModeOf({
      tabId: activeTabId,
      status: responseStatus,
      collapsed: responseFolded,
      granted: responseGranted,
    }) === 'bar';

  return (
    <div className="app">
      {background === 'ambient' ? (
        <Ambient />
      ) : background === 'image' ? (
        <CustomBackground
          rel={backgroundImage}
          scrim={backgroundScrim}
          blur={backgroundBlur}
        />
      ) : (
        <div
          className="desktop-backdrop"
          style={
            { '--bg-scrim': (backgroundScrim / 100).toFixed(2) } as CSSProperties
          }
          aria-hidden="true"
        />
      )}
      <div
        className={`app-grid ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${
          switchPhase === 'veil' ? 'is-swapping' : ''
        } ${switchPhase === 'enter' ? (storeMode === 'test' ? 'enter-right' : 'enter-left') : ''}`}
        data-mode={storeMode}
        style={gridStyle}
      >
        <WorkspaceRail />
        <Sidebar />
        <main className="workspace-main">
          {storeMode === 'test' && hasData ? (
            <TestRunView />
          ) : (
            <>
              <TabBar />
              {hasData ? (
                activeFlow ? (
                  <FlowPanel flow={activeFlow} />
                ) : (
              <div
                className={`panes ${responseFolding ? 'is-response-folded' : ''}`}
                data-response={responseStatus ?? 'idle'}
                data-response-view={responseFolding ? 'bar' : responseStatus ?? 'idle'}
                style={panesStyle}
              >
                <div className="pane-request" data-find-scope="request">
                  <RequestPanel />
                </div>
                <PaneSplitter
                  disabled={responseFolding}
                  onCollapse={
                    activeTabId
                      ? () => useApp.getState().setResponseCollapsed(activeTabId, true)
                      : undefined
                  }
                />
                <div className="pane-response" data-find-scope="response">
                  <ResponsePanel />
                </div>
              </div>
            )
              ) : (
                <div className="workspace-empty">
                  <h2>{t('app.noWorkspace')}</h2>
                  <p>{t('app.noWorkspaceHint')}</p>
                </div>
              )}
            </>
          )}
          <StatusBar />
        </main>
      </div>
      {switchPhase === 'veil' ? <ModeSwitchVeil mode={storeMode} /> : null}
      <CommandPalette />
      <SystemSettings />
      <WorkspaceSettings />
      <VersionPanel />
      <ChangelogPanel />
      <HelpPanel />
      <ComparePanel />
      <ToastStack />
      <BatchRunDock />
      <ConfirmDialog />
      <CurlPasteDialog />
    </div>
  );
}