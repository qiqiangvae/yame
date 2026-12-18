import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  ChevronRight,
  Command,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Info,
  Lock,
  Palette,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useApp } from '../../store';
import { ACCENTS } from '../../lib/theme';
import type { Accent, SettingsSection, ThemeMode } from '../../types';
import { Kbd, Switch } from '../ui';
import { formatDate, plural, revealPath, shortHash, useOverlayFocus } from './shared';

const NAV_ITEMS: {
  id: SettingsSection;
  label: string;
  icon: typeof SlidersHorizontal;
  keywords: string;
}[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal, keywords: 'startup data folder git storage' },
  { id: 'appearance', label: 'Appearance', icon: Palette, keywords: 'theme accent glass aurora motion' },
  { id: 'requests', label: 'Requests', icon: Send, keywords: 'timeout redirects tls certificates network' },
  { id: 'git', label: 'Git', icon: GitBranch, keywords: 'version control commit branch repository' },
  { id: 'shortcuts', label: 'Shortcuts', icon: Command, keywords: 'keyboard keys hotkeys command' },
  { id: 'about', label: 'About', icon: BookOpen, keywords: 'version tauri react data privacy' },
];

const THEME_CARDS: { id: ThemeMode; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
];

const SHORTCUT_GROUPS: {
  title: string;
  items: { label: string; description: string; keys: string[] }[];
}[] = [
  {
    title: 'General',
    items: [
      { label: 'Command palette', description: 'Jump to any request, workspace or action', keys: ['⌘', 'K'] },
      { label: 'Open settings', description: 'Show this settings window', keys: ['⌘', ','] },
      { label: 'New workspace', description: 'Create a fresh local workspace', keys: ['⌘', '⇧', 'N'] },
      { label: 'Close overlay', description: 'Dismiss settings, palette or dialogs', keys: ['Esc'] },
    ],
  },
  {
    title: 'Requests',
    items: [
      { label: 'Send request', description: 'Send the active request', keys: ['⌘', '↵'] },
      { label: 'Save request', description: 'Persist the active request immediately', keys: ['⌘', 'S'] },
    ],
  },
  {
    title: 'Tabs',
    items: [
      { label: 'New request', description: 'Create a request in the last collection', keys: ['⌘', 'T'] },
      { label: 'Close tab', description: 'Close the active request tab', keys: ['⌘', 'W'] },
    ],
  },
  {
    title: 'Appearance',
    items: [
      { label: 'Toggle appearance', description: 'Switch between light and dark', keys: ['⌘', '⇧', 'L'] },
    ],
  },
];

function sectionMatches(section: (typeof NAV_ITEMS)[number], query: string): boolean {
  const haystack = `${section.label} ${section.keywords}`.toLowerCase();
  return haystack.includes(query);
}

export function SystemSettings() {
  const open = useApp((state) => state.overlays.settings);
  const section = useApp((state) => state.overlays.settingsSection);
  const setSection = useApp((state) => state.setSettingsSection);
  const closeSettings = useApp((state) => state.closeSettings);
  const themeMode = useApp((state) => state.config.theme.mode);
  const [query, setQuery] = useState('');

  const panelRef = useOverlayFocus(open, closeSettings);

  const navigation = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? NAV_ITEMS.filter((item) => sectionMatches(item, q)) : NAV_ITEMS;
  }, [query]);

  if (!open) return null;

  const onSearch = (value: string) => {
    setQuery(value);
    const q = value.trim().toLowerCase();
    if (!q) return;
    const current = NAV_ITEMS.find((item) => item.id === section);
    if (current && sectionMatches(current, q)) return;
    const first = NAV_ITEMS.find((item) => sectionMatches(item, q));
    if (first) setSection(first.id);
  };

  const footerLabel =
    themeMode === 'system'
      ? 'Follows system appearance'
      : themeMode === 'dark'
        ? 'Dark appearance'
        : 'Light appearance';

  return createPortal(
    <div
      className="settings-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeSettings();
      }}
    >
      <div
        ref={panelRef}
        className="settings-window"
        role="dialog"
        aria-modal="true"
        aria-label="Yame settings"
        tabIndex={-1}
      >
        <div className="settings-traffic" aria-hidden="true">
          <i className="red" />
          <i className="yellow" />
          <i className="green" />
        </div>
        <div className="settings-window-title">Yame Settings</div>
        <button
          type="button"
          className="settings-close"
          aria-label="Close settings"
          title="Close settings"
          onClick={closeSettings}
        >
          <X size={14} />
        </button>

        <aside className="settings-sidebar">
          <div className="settings-search">
            <Search size={13} />
            <input
              value={query}
              onChange={(event) => onSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  const first = navigation[0];
                  if (first) setSection(first.id);
                }
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              data-autofocus
              spellCheck={false}
            />
            <Kbd>⌘,</Kbd>
          </div>
          <nav className="settings-nav" aria-label="Settings sections">
            {navigation.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={section === item.id ? 'on' : ''}
                  aria-current={section === item.id ? 'page' : undefined}
                  onClick={() => setSection(item.id)}
                >
                  <Icon size={14} />
                  <span>{item.label}</span>
                </button>
              );
            })}
            {!navigation.length ? (
              <p className="settings-nav-empty">No settings found.</p>
            ) : null}
          </nav>
          <div className="settings-version">
            Yame 0.1.0
            <br />
            Tauri 2 · macOS
          </div>
        </aside>

        <section className="settings-content">
          <div className="settings-scroll" key={section}>
            {section === 'general' ? <GeneralSection /> : null}
            {section === 'appearance' ? <AppearanceSection /> : null}
            {section === 'requests' ? <RequestsSection /> : null}
            {section === 'git' ? <GitSection /> : null}
            {section === 'shortcuts' ? <ShortcutsSection /> : null}
            {section === 'about' ? <AboutSection /> : null}
          </div>
          <footer className="settings-footer">
            <span className="settings-footer-ok">
              <Check size={11} />
              Changes saved automatically
            </span>
            <span className="settings-footer-tail">{footerLabel}</span>
          </footer>
        </section>
      </div>
    </div>,
    document.body,
  );
}

function AppearanceSection() {
  const config = useApp((state) => state.config);
  const patchConfig = useApp((state) => state.patchConfig);
  const setTheme = useApp((state) => state.setTheme);
  const glass = Math.min(100, Math.max(0, config.theme.glass));
  const accents = Object.keys(ACCENTS) as Accent[];

  return (
    <div className="settings-section-view">
      <h1>Appearance</h1>
      <p className="settings-sub">Make Yame feel at home. Follows your Mac by default.</p>

      <section className="settings-section">
        <h2>Theme</h2>
        <div className="settings-theme-cards">
          {THEME_CARDS.map((card) => {
            const selected = config.theme.mode === card.id;
            return (
              <button
                key={card.id}
                type="button"
                className={`settings-theme-card ${selected ? 'sel' : ''}`}
                aria-pressed={selected}
                onClick={() => setTheme({ mode: card.id })}
              >
                <span className={`settings-thumb ${card.id}`} aria-hidden="true">
                  <i className="side" />
                  <i className="url" />
                  <i className="l1" />
                  <i className="l2" />
                  <i className="glow" />
                </span>
                <span className="settings-theme-caption">
                  {selected ? <Check size={11} /> : null}
                  {card.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-section">
        <h2>Accent</h2>
        <div className="settings-accents">
          {accents.map((id) => {
            const accent = ACCENTS[id];
            const selected = config.theme.accent === id;
            return (
              <button
                key={id}
                type="button"
                className={`settings-accent ${selected ? 'sel' : ''}`}
                aria-pressed={selected}
                onClick={() => setTheme({ accent: id })}
                title={accent.label}
              >
                <i
                  style={{
                    background: `linear-gradient(145deg, rgba(255,255,255,.5), rgba(255,255,255,0) 46%), linear-gradient(145deg, ${accent.one}, ${accent.two})`,
                  }}
                />
                <span>{accent.name}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-section">
        <h2>Glass intensity</h2>
        <div className="settings-slider-row">
          <input
            className="settings-range"
            type="range"
            min={0}
            max={100}
            value={glass}
            aria-label="Glass intensity"
            onChange={(event) => setTheme({ glass: Number(event.target.value) })}
            style={{
              background: `linear-gradient(90deg, var(--accent-1) 0%, var(--accent-2) ${glass}%, var(--line-strong) ${glass}%, var(--line-strong) 100%)`,
            }}
          />
          <span className="settings-slider-value">{glass}%</span>
        </div>
        <div className="settings-slider-labels">
          <span>Subtle</span>
          <span>Liquid</span>
        </div>
      </section>

      <section className="settings-section">
        <h2>Interface</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Aurora background</b>
              <span>Slow colour movement behind your workspace.</span>
            </div>
            <Switch
              checked={config.theme.aurora}
              onChange={(aurora) => patchConfig({ theme: { aurora } })}
              label="Aurora background"
            />
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Reduce motion</b>
              <span>Disable drifting gradients and spring transitions.</span>
            </div>
            <Switch
              checked={!config.theme.motion}
              onChange={(reduced) => patchConfig({ theme: { motion: !reduced } })}
              label="Reduce motion"
            />
          </div>
        </div>
      </section>
    </div>
  );
}

function GeneralSection() {
  const root = useApp((state) => state.root);
  const data = useApp((state) => state.data);
  const gitStatus = useApp((state) => state.gitStatus);
  const gitAvailable = useApp((state) => state.gitAvailable);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);

  const available = gitStatus?.available ?? gitAvailable;
  const branch = gitStatus?.branch ?? '—';
  const stateText = gitStatus
    ? !gitStatus.initialized
      ? 'Repository not initialized'
      : gitStatus.clean
        ? 'Working tree clean'
        : `${gitStatus.changes.length} ${plural(gitStatus.changes.length, 'change')}`
    : 'Checking repository…';
  const lastCommit = gitStatus?.lastCommit;

  return (
    <div className="settings-section-view">
      <h1>General</h1>
      <p className="settings-sub">Startup, storage and repository health.</p>

      <section className="settings-section">
        <h2>Start up</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Reopen last workspace</b>
              <span>Yame always restores your last workspace, tabs and panel layout on launch.</span>
            </div>
            <div className="settings-row-control">
              <span className="pill success">
                <Check size={10} />
                Always on
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>Data folder</h2>
        <div className="settings-path-card">
          <FolderOpen size={14} />
          <code className="settings-path" title={root || '~/.yame'}>
            {root || '~/.yame'}
          </code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, 'data folder')}
          >
            Reveal in Finder
          </button>
        </div>
        <p className="settings-hint">
          Workspaces, environments and history live here as plain YAML files.
        </p>
      </section>

      <section className="settings-section">
        <h2>Git repository</h2>
        <div className="settings-status-grid">
          <div className="settings-stat">
            <span>Branch</span>
            <b>{available ? branch : 'Unavailable'}</b>
          </div>
          <div className="settings-stat">
            <span>Status</span>
            <b>{available ? stateText : 'Git is not available'}</b>
          </div>
        </div>
        <div className="settings-subcard">
          <div className="settings-subcard-text">
            <b>Version control</b>
            <span>
              {lastCommit
                ? `Last commit ${shortHash(lastCommit.hash)} · ${lastCommit.subject}`
                : 'No commits yet. Every change is a file on disk.'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!data}
            onClick={() => openWorkspaceSettings('git')}
          >
            Version control
            <ChevronRight size={12} />
          </button>
        </div>
      </section>
    </div>
  );
}

function RequestsSection() {
  const config = useApp((state) => state.config);
  const patchConfig = useApp((state) => state.patchConfig);
  const [timeoutValue, setTimeoutValue] = useState(
    String(Math.round(config.request.timeoutMs / 1000)),
  );
  const [redirectValue, setRedirectValue] = useState(String(config.request.maxRedirects));

  const commitTimeout = () => {
    const parsed = Number(timeoutValue);
    const seconds = Number.isFinite(parsed)
      ? Math.min(300, Math.max(1, Math.round(parsed)))
      : Math.round(config.request.timeoutMs / 1000);
    setTimeoutValue(String(seconds));
    patchConfig({ request: { timeoutMs: seconds * 1000 } });
  };

  const commitRedirects = () => {
    const parsed = Number(redirectValue);
    const count = Number.isFinite(parsed)
      ? Math.min(50, Math.max(1, Math.round(parsed)))
      : config.request.maxRedirects;
    setRedirectValue(String(count));
    patchConfig({ request: { maxRedirects: count } });
  };

  return (
    <div className="settings-section-view">
      <h1>Requests</h1>
      <p className="settings-sub">Defaults applied to every request you send.</p>

      <section className="settings-section">
        <h2>Network</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Timeout</b>
              <span>How long Yame waits for a response before giving up. 1–300 seconds.</span>
            </div>
            <div className="settings-row-control">
              <input
                className="settings-input settings-input-number"
                type="number"
                min={1}
                max={300}
                value={timeoutValue}
                aria-label="Request timeout in seconds"
                onChange={(event) => {
                  const value = event.target.value;
                  setTimeoutValue(value);
                  const parsed = Number(value);
                  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 300) {
                    patchConfig({ request: { timeoutMs: Math.round(parsed) * 1000 } });
                  }
                }}
                onBlur={commitTimeout}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
              />
              <span className="settings-input-suffix">seconds</span>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-text">
              <b>Follow redirects</b>
              <span>Automatically follow 3xx responses to their final destination.</span>
            </div>
            <Switch
              checked={config.request.followRedirects}
              onChange={(followRedirects) => patchConfig({ request: { followRedirects } })}
              label="Follow redirects"
            />
          </div>

          <div className="settings-row">
            <div className="settings-row-text">
              <b>Max redirects</b>
              <span>Stop following after this many hops. 1–50.</span>
            </div>
            <div className="settings-row-control">
              <input
                className="settings-input settings-input-number"
                type="number"
                min={1}
                max={50}
                value={redirectValue}
                disabled={!config.request.followRedirects}
                aria-label="Maximum redirects"
                onChange={(event) => {
                  const value = event.target.value;
                  setRedirectValue(value);
                  const parsed = Number(value);
                  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
                    patchConfig({ request: { maxRedirects: Math.round(parsed) } });
                  }
                }}
                onBlur={commitRedirects}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
              />
              <span className="settings-input-suffix">hops</span>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-text">
              <b>Verify TLS certificates</b>
              <span>Reject untrusted certificates. Leave this on unless you are testing locally.</span>
            </div>
            <Switch
              checked={config.request.verifyTls}
              onChange={(verifyTls) => patchConfig({ request: { verifyTls } })}
              label="Verify TLS certificates"
            />
          </div>
        </div>
        {!config.request.verifyTls ? (
          <div className="settings-warning">
            <Info size={13} />
            <div>
              <b>TLS verification is off</b>
              <span>
                Only use this for local servers with self-signed certificates. Requests could be
                intercepted.
              </span>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function GitSection() {
  const root = useApp((state) => state.root);
  const gitStatus = useApp((state) => state.gitStatus);
  const gitAvailable = useApp((state) => state.gitAvailable);
  const autoCommit = useApp((state) => state.config.git.autoCommit);
  const patchConfig = useApp((state) => state.patchConfig);
  const refreshGit = useApp((state) => state.refreshGit);

  const available = gitStatus?.available ?? gitAvailable;
  const lastCommit = gitStatus?.lastCommit;

  return (
    <div className="settings-section-view">
      <h1>Git</h1>
      <p className="settings-sub">Local version history for your Yame data.</p>

      <section className="settings-section">
        <h2>Automation</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Auto-commit</b>
              <span>Commit changes automatically a couple of seconds after you save.</span>
            </div>
            <Switch
              checked={autoCommit}
              onChange={(value) => patchConfig({ git: { autoCommit: value } })}
              label="Auto-commit changes"
            />
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2>Repository</h2>
          <div className="settings-inline-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void refreshGit()}>
              <RefreshCw size={12} />
              Refresh
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void revealPath(root, 'data folder')}
            >
              <FolderOpen size={12} />
              Reveal data folder
            </button>
          </div>
        </div>

        {!available ? (
          <div className="settings-notice">
            <Info size={14} />
            <div>
              <b>Git is not available</b>
              <span>Install Git to track changes. Your data still saves to disk normally.</span>
            </div>
          </div>
        ) : gitStatus && !gitStatus.initialized ? (
          <div className="settings-notice">
            <GitBranch size={14} />
            <div>
              <b>Repository not initialized</b>
              <span>Yame prepares a local repository the next time it writes data.</span>
            </div>
          </div>
        ) : null}

        <div className="settings-status-grid">
          <div className="settings-stat">
            <span>Branch</span>
            <b>{available ? (gitStatus?.branch ?? '—') : '—'}</b>
          </div>
          <div className="settings-stat">
            <span>Status</span>
            <b>
              {available
                ? gitStatus
                  ? gitStatus.clean
                    ? 'Clean'
                    : `${gitStatus.changes.length} ${plural(gitStatus.changes.length, 'change')}`
                  : 'Checking…'
                : 'Unavailable'}
            </b>
          </div>
          <div className="settings-stat">
            <span>Ahead / behind</span>
            <b>
              {gitStatus ? `${gitStatus.ahead} / ${gitStatus.behind}` : '—'}
            </b>
          </div>
          <div className="settings-stat">
            <span>Last commit</span>
            <b title={lastCommit?.subject}>
              {lastCommit ? shortHash(lastCommit.hash) : 'No commits yet'}
            </b>
          </div>
        </div>

        {lastCommit ? (
          <div className="settings-subcard">
            <div className="settings-subcard-text">
              <b>{lastCommit.subject}</b>
              <span>
                {lastCommit.author} · {formatDate(lastCommit.date)}
              </span>
            </div>
            <GitCommitHorizontal size={15} />
          </div>
        ) : null}

        <div className="settings-notice subtle">
          <Lock size={13} />
          <span>
            Secret values are excluded from Git through <code>.gitignore</code>.
          </span>
        </div>
      </section>
    </div>
  );
}

function ShortcutsSection() {
  return (
    <div className="settings-section-view">
      <h1>Shortcuts</h1>
      <p className="settings-sub">Every action is reachable from the keyboard.</p>

      {SHORTCUT_GROUPS.map((group) => (
        <section className="settings-section" key={group.title}>
          <h2>{group.title}</h2>
          <div className="settings-shortcuts">
            {group.items.map((item) => (
              <div className="settings-shortcut-row" key={item.label}>
                <div className="settings-row-text">
                  <b>{item.label}</b>
                  <span>{item.description}</span>
                </div>
                <span className="settings-keys" aria-label={item.keys.join(' ')}>
                  {item.keys.map((key) => (
                    <Kbd key={`${item.label}-${key}`}>{key}</Kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function AboutSection() {
  const root = useApp((state) => state.root);
  const platform = useApp((state) => state.platform);
  const platformLabel = platform ? (platform.toLowerCase() === 'macos' ? 'macOS' : platform) : 'macOS';

  return (
    <div className="settings-section-view">
      <h1>About</h1>
      <p className="settings-sub">A calm, local-first home for your API work.</p>

      <div className="settings-about-card">
        <div className="settings-about-mark">Y</div>
        <div className="settings-about-text">
          <b>Yame</b>
          <span>Version 0.1.0 · REST workspace</span>
        </div>
        <Sparkles size={16} />
      </div>

      <section className="settings-section">
        <h2>Details</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Version</b>
              <span>Yame desktop</span>
            </div>
            <code className="settings-mono">0.1.0</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Desktop runtime</b>
              <span>Native window, local IPC</span>
            </div>
            <code className="settings-mono">Tauri 2</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Interface</b>
              <span>React with Zustand state</span>
            </div>
            <code className="settings-mono">React 19</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Backend</b>
              <span>Rust over local IPC</span>
            </div>
            <code className="settings-mono">Rust</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Platform</b>
              <span>Desktop build</span>
            </div>
            <code className="settings-mono">{platformLabel}</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>Homepage</b>
              <span>Project page placeholder · no external link</span>
            </div>
            <span className="pill">Offline</span>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>Data location</h2>
        <div className="settings-path-card">
          <FolderOpen size={14} />
          <code className="settings-path" title={root || '~/.yame'}>
            {root || '~/.yame'}
          </code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, 'data folder')}
          >
            Reveal in Finder
          </button>
        </div>
        <div className="settings-lock-note">
          <Lock size={13} />
          <span>All data stays on this Mac. No account, no cloud.</span>
        </div>
      </section>
    </div>
  );
}

