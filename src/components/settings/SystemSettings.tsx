import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronRight,
  Command,
  Copy,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Image as ImageIcon,
  Info,
  Lock,
  Palette,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { useApp } from '../../store';
import { api } from '../../api';
import { ACCENTS } from '../../lib/theme';
import { loadBackgroundUrl, releaseBackgroundUrl } from '../../lib/background';
import { pickFile } from '../request/filePicker';
import type {
  Accent,
  AgentStatus,
  BackgroundMode,
  SettingsSection,
  ThemeMode,
} from '../../types';
import { Kbd, Switch } from '../ui';
import { LANGUAGES, resolveLocale, useT, type MessageKey } from '../../i18n';
import type { LanguagePreference } from '../../types';
import { formatDate, revealPath, shortHash, useOverlayFocus } from './shared';

const NAV_ITEMS: {
  id: SettingsSection;
  labelKey: MessageKey;
  icon: typeof SlidersHorizontal;
  keywordsKey: MessageKey;
}[] = [
  { id: 'general', labelKey: 'settings.nav.general', icon: SlidersHorizontal, keywordsKey: 'settings.keywords.general' },
  { id: 'appearance', labelKey: 'settings.nav.appearance', icon: Palette, keywordsKey: 'settings.keywords.appearance' },
  { id: 'requests', labelKey: 'settings.nav.requests', icon: Send, keywordsKey: 'settings.keywords.requests' },
  { id: 'git', labelKey: 'settings.nav.git', icon: GitBranch, keywordsKey: 'settings.keywords.git' },
  { id: 'agent', labelKey: 'settings.nav.agent', icon: Sparkles, keywordsKey: 'settings.keywords.agent' },
  { id: 'shortcuts', labelKey: 'settings.nav.shortcuts', icon: Command, keywordsKey: 'settings.keywords.shortcuts' },
  { id: 'about', labelKey: 'settings.nav.about', icon: BookOpen, keywordsKey: 'settings.keywords.about' },
];

const THEME_CARDS: { id: ThemeMode; labelKey: MessageKey }[] = [
  { id: 'system', labelKey: 'settings.theme.system' },
  { id: 'dark', labelKey: 'settings.theme.dark' },
  { id: 'light', labelKey: 'settings.theme.light' },
];

const SHORTCUT_GROUPS: {
  titleKey: MessageKey;
  items: { labelKey: MessageKey; descKey: MessageKey; keys: string[] }[];
}[] = [
  {
    titleKey: 'settings.shortcuts.general',
    items: [
      { labelKey: 'shortcut.palette', descKey: 'shortcut.paletteDesc', keys: ['⌘', 'K'] },
      { labelKey: 'shortcut.openSettings', descKey: 'shortcut.openSettingsDesc', keys: ['⌘', ','] },
      { labelKey: 'shortcut.newWorkspace', descKey: 'shortcut.newWorkspaceDesc', keys: ['⌘', '⇧', 'N'] },
      { labelKey: 'shortcut.closeOverlay', descKey: 'shortcut.closeOverlayDesc', keys: ['Esc'] },
    ],
  },
  {
    titleKey: 'settings.shortcuts.requests',
    items: [
      { labelKey: 'shortcut.send', descKey: 'shortcut.sendDesc', keys: ['⌘', '↵'] },
      { labelKey: 'shortcut.save', descKey: 'shortcut.saveDesc', keys: ['⌘', 'S'] },
    ],
  },
  {
    titleKey: 'settings.shortcuts.tabs',
    items: [
      { labelKey: 'shortcut.newRequest', descKey: 'shortcut.newRequestDesc', keys: ['⌘', 'T'] },
      { labelKey: 'shortcut.closeTab', descKey: 'shortcut.closeTabDesc', keys: ['⌘', 'W'] },
    ],
  },
  {
    titleKey: 'settings.shortcuts.appearance',
    items: [
      { labelKey: 'shortcut.toggleAppearance', descKey: 'shortcut.toggleAppearanceDesc', keys: ['⌘', '⇧', 'L'] },
    ],
  },
];

function sectionMatches(
  section: (typeof NAV_ITEMS)[number],
  query: string,
  t: ReturnType<typeof useT>,
): boolean {
  const haystack = `${t(section.labelKey)} ${t(section.keywordsKey)}`.toLowerCase();
  return haystack.includes(query);
}

export function SystemSettings() {
  const t = useT();
  const open = useApp((state) => state.overlays.settings);
  const section = useApp((state) => state.overlays.settingsSection);
  const setSection = useApp((state) => state.setSettingsSection);
  const closeSettings = useApp((state) => state.closeSettings);
  const themeMode = useApp((state) => state.config.theme.mode);
  const [query, setQuery] = useState('');

  const panelRef = useOverlayFocus(open, closeSettings);

  const navigation = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? NAV_ITEMS.filter((item) => sectionMatches(item, q, t)) : NAV_ITEMS;
  }, [query, t]);

  if (!open) return null;

  const onSearch = (value: string) => {
    setQuery(value);
    const q = value.trim().toLowerCase();
    if (!q) return;
    const current = NAV_ITEMS.find((item) => item.id === section);
    if (current && sectionMatches(current, q, t)) return;
    const first = NAV_ITEMS.find((item) => sectionMatches(item, q, t));
    if (first) setSection(first.id);
  };

  const footerLabel =
    themeMode === 'system'
      ? t('settings.footerSystem')
      : themeMode === 'dark'
        ? t('settings.footerDark')
        : t('settings.footerLight');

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
        aria-label={t('settings.title')}
        tabIndex={-1}
      >
        <div className="settings-traffic" aria-hidden="true">
          <i className="red" />
          <i className="yellow" />
          <i className="green" />
        </div>
        <div className="settings-window-title">{t('settings.title')}</div>
        <button
          type="button"
          className="settings-close"
          aria-label={t('settings.close')}
          title={t('settings.close')}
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
              placeholder={t('settings.search')}
              aria-label={t('settings.search')}
              data-autofocus
              spellCheck={false}
            />
            <Kbd>⌘,</Kbd>
          </div>
          <nav className="settings-nav" aria-label={t('settings.sections')}>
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
                  <span>{t(item.labelKey)}</span>
                </button>
              );
            })}
            {!navigation.length ? (
              <p className="settings-nav-empty">{t('settings.noResults')}</p>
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
            {section === 'agent' ? <AgentSection /> : null}
            {section === 'shortcuts' ? <ShortcutsSection /> : null}
            {section === 'about' ? <AboutSection /> : null}
          </div>
          <footer className="settings-footer">
            <span className="settings-footer-ok">
              <Check size={11} />
              {t('settings.footerSaved')}
            </span>
            <span className="settings-footer-tail">{footerLabel}</span>
          </footer>
        </section>
      </div>
    </div>,
    document.body,
  );
}

const ACCENT_KEYS: Record<Accent, { name: MessageKey; label: MessageKey }> = {
  aurora: { name: 'accent.aurora', label: 'accent.aurora.label' },
  mint: { name: 'accent.mint', label: 'accent.mint.label' },
  sunset: { name: 'accent.sunset', label: 'accent.sunset.label' },
  rose: { name: 'accent.rose', label: 'accent.rose.label' },
  ocean: { name: 'accent.ocean', label: 'accent.ocean.label' },
};

function AppearanceSection() {
  const t = useT();
  const config = useApp((state) => state.config);
  const patchConfig = useApp((state) => state.patchConfig);
  const setTheme = useApp((state) => state.setTheme);
  const toast = useApp((state) => state.toast);
  const glass = Math.min(100, Math.max(0, config.theme.glass));
  const accents = Object.keys(ACCENTS) as Accent[];
  const background = config.theme.background;
  const ambient = background === 'ambient';
  const imageRel = config.theme.backgroundImage;
  const scrim = Math.min(100, Math.max(0, config.theme.backgroundScrim));
  const blur = Math.min(24, Math.max(0, config.theme.backgroundBlur));
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);

  useEffect(() => {
    setPreview(null);
    setPreviewError(false);
    if (!imageRel) return undefined;
    let cancelled = false;
    loadBackgroundUrl(imageRel).then(
      (url) => {
        if (!cancelled) setPreview(url);
      },
      () => {
        if (!cancelled) setPreviewError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [imageRel]);

  async function chooseImage() {
    try {
      const picked = await pickFile(t('settings.background.choose'), [
        {
          name: t('settings.background.imageFilter'),
          extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'avif'],
        },
      ]);
      if (!picked) return;
      const rel = await api.importBackground(picked.path);
      const previous = useApp.getState().config.theme.backgroundImage;
      setTheme({ background: 'image', backgroundImage: rel });
      if (previous && previous !== rel) {
        releaseBackgroundUrl(previous);
        void api.removeBackground(previous).catch(() => undefined);
      }
    } catch (error) {
      toast('error', t('toast.backgroundImport', { error: String(error) }));
    }
  }

  function removeImage() {
    const previous = useApp.getState().config.theme.backgroundImage;
    setTheme({ background: 'ambient', backgroundImage: null });
    if (previous) {
      releaseBackgroundUrl(previous);
      void api.removeBackground(previous).catch(() => undefined);
    }
  }

  function selectBackground(mode: BackgroundMode) {
    setTheme({ background: mode });
  }

  return (
    <div className="settings-section-view">
      <h1>{t('settings.appearance.title')}</h1>
      <p className="settings-sub">{t('settings.appearance.sub')}</p>

      <section className="settings-section">
        <h2>{t('settings.theme.heading')}</h2>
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
                  {t(card.labelKey)}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.accent.heading')}</h2>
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
                title={t(ACCENT_KEYS[id].label)}
              >
                <i
                  style={{
                    background: `linear-gradient(145deg, rgba(255,255,255,.5), rgba(255,255,255,0) 46%), linear-gradient(145deg, ${accent.one}, ${accent.two})`,
                  }}
                />
                <span>{t(ACCENT_KEYS[id].name)}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.glass.heading')}</h2>
        <div className="settings-slider-row">
          <input
            className="settings-range"
            type="range"
            min={0}
            max={100}
            value={glass}
            aria-label={t('settings.glass.aria')}
            onChange={(event) => setTheme({ glass: Number(event.target.value) })}
            style={{
              background: `linear-gradient(90deg, var(--accent-1) 0%, var(--accent-2) ${glass}%, var(--line-strong) ${glass}%, var(--line-strong) 100%)`,
            }}
          />
          <span className="settings-slider-value">{glass}%</span>
        </div>
        <div className="settings-slider-labels">
          <span>{t('settings.glass.subtle')}</span>
          <span>{t('settings.glass.liquid')}</span>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.interface.heading')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.background')}</b>
              <span>{t('settings.backgroundDesc')}</span>
            </div>
            <div className="settings-row-control">
              <div
                className="segmented"
                role="group"
                aria-label={t('settings.background')}
              >
                <button
                  type="button"
                  className={background === 'ambient' ? 'on' : ''}
                  aria-pressed={background === 'ambient'}
                  onClick={() => selectBackground('ambient')}
                >
                  {t('settings.background.ambient')}
                </button>
                <button
                  type="button"
                  className={background === 'transparent' ? 'on' : ''}
                  aria-pressed={background === 'transparent'}
                  onClick={() => selectBackground('transparent')}
                >
                  {t('settings.background.transparent')}
                </button>
                <button
                  type="button"
                  className={background === 'image' ? 'on' : ''}
                  aria-pressed={background === 'image'}
                  onClick={() => selectBackground('image')}
                >
                  {t('settings.background.image')}
                </button>
              </div>
            </div>
          </div>
          {background === 'transparent' ? (
            <div className="settings-bg-panel">
              <div className="settings-bg-head">
                <div className="settings-row-text">
                  <b>{t('settings.background.desktopDim')}</b>
                  <span>{t('settings.background.desktopDimDesc')}</span>
                </div>
                <span className="settings-slider-value">{scrim}%</span>
              </div>
              <input
                className="settings-range"
                type="range"
                min={0}
                max={80}
                value={scrim}
                aria-label={t('settings.background.desktopDim')}
                onChange={(event) =>
                  setTheme({ backgroundScrim: Number(event.target.value) })
                }
                style={{
                  background: `linear-gradient(90deg, var(--accent-1) 0%, var(--accent-2) ${(scrim / 80) * 100}%, var(--line-strong) ${(scrim / 80) * 100}%, var(--line-strong) 100%)`,
                }}
              />
            </div>
          ) : null}

          {background === 'image' ? (
            <div className="settings-bg-panel">
              {!imageRel ? (
                <div className="settings-bg-file">
                  <span className="settings-bg-icon" aria-hidden="true">
                    <ImageIcon size={15} />
                  </span>
                  <div className="settings-row-text">
                    <b>{t('settings.background.emptyTitle')}</b>
                    <span>{t('settings.background.emptyDesc')}</span>
                  </div>
                  <button
                    type="button"
                    className="btn settings-bg-cta"
                    onClick={() => void chooseImage()}
                  >
                    {t('settings.background.choose')}
                  </button>
                </div>
              ) : previewError ? (
                <>
                  <div className="settings-bg-file">
                    <span className="settings-bg-icon is-error" aria-hidden="true">
                      <AlertTriangle size={15} />
                    </span>
                    <div className="settings-row-text">
                      <b>{t('settings.background.unreadable')}</b>
                      <span className="settings-bg-path">
                        {imageRel} · {t('settings.background.retained')}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => void chooseImage()}
                    >
                      {t('settings.background.retry')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-subtle"
                      onClick={removeImage}
                    >
                      {t('settings.background.remove')}
                    </button>
                  </div>
                  <p className="settings-bg-hint">
                    {t('settings.background.retainedHint')}
                  </p>
                </>
              ) : (
                <>
                  <div className="settings-bg-file">
                    {preview ? (
                      <img
                        className="settings-background-thumb"
                        src={preview}
                        alt=""
                        draggable={false}
                        onError={() => setPreviewError(true)}
                      />
                    ) : (
                      <span className="settings-bg-icon" aria-hidden="true">
                        <ImageIcon size={15} />
                      </span>
                    )}
                    <div className="settings-row-text">
                      <b>{t('settings.background.imageSelected')}</b>
                      <span className="settings-bg-path">{imageRel}</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => void chooseImage()}
                    >
                      {t('settings.background.change')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-subtle"
                      onClick={removeImage}
                    >
                      {t('settings.background.remove')}
                    </button>
                  </div>
                  <div className="settings-slider-row">
                    <span className="settings-slider-label">
                      {t('settings.background.scrim')}
                    </span>
                    <input
                      className="settings-range"
                      type="range"
                      min={0}
                      max={80}
                      value={scrim}
                      aria-label={t('settings.background.scrim')}
                      onChange={(event) =>
                        setTheme({ backgroundScrim: Number(event.target.value) })
                      }
                      style={{
                        background: `linear-gradient(90deg, var(--accent-1) 0%, var(--accent-2) ${(scrim / 80) * 100}%, var(--line-strong) ${(scrim / 80) * 100}%, var(--line-strong) 100%)`,
                      }}
                    />
                    <span className="settings-slider-value">{scrim}%</span>
                  </div>
                  <div className="settings-slider-row">
                    <span className="settings-slider-label">
                      {t('settings.background.blur')}
                    </span>
                    <input
                      className="settings-range"
                      type="range"
                      min={0}
                      max={24}
                      value={blur}
                      aria-label={t('settings.background.blur')}
                      onChange={(event) =>
                        setTheme({ backgroundBlur: Number(event.target.value) })
                      }
                      style={{
                        background: `linear-gradient(90deg, var(--accent-1) 0%, var(--accent-2) ${(blur / 24) * 100}%, var(--line-strong) ${(blur / 24) * 100}%, var(--line-strong) 100%)`,
                      }}
                    />
                    <span className="settings-slider-value">{blur}px</span>
                  </div>
                </>
              )}
            </div>
          ) : null}

          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.aurora')}</b>
              <span>
                {ambient
                  ? t('settings.auroraDesc')
                  : t('settings.auroraDisabled')}
              </span>
            </div>
            <Switch
              checked={config.theme.aurora}
              onChange={(aurora) => patchConfig({ theme: { aurora } })}
              label={t('settings.aurora')}
              disabled={!ambient}
            />
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.reduceMotion')}</b>
              <span>{t('settings.reduceMotionDesc')}</span>
            </div>
            <Switch
              checked={!config.theme.motion}
              onChange={(reduced) => patchConfig({ theme: { motion: !reduced } })}
              label={t('settings.reduceMotion')}
            />
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.appIcon.heading')}</h2>
        <div className="settings-icon-cards">
          {(['ivory', 'celadon'] as const).map((id) => {
            const selected = config.appIcon === id;
            return (
              <button
                key={id}
                type="button"
                className={`settings-icon-card ${selected ? 'sel' : ''}`}
                aria-pressed={selected}
                onClick={() => patchConfig({ appIcon: id })}
              >
                <img src={`/app-icon-${id}.svg`} alt="" draggable={false} />
                <span className="settings-icon-caption">
                  {selected ? <Check size={11} /> : null}
                  {t(`settings.appIcon.${id}`)}
                </span>
              </button>
            );
          })}
        </div>
        <p className="settings-hint">{t('settings.appIcon.hint')}</p>
      </section>
    </div>
  );
}

function GeneralSection() {
  const t = useT();
  const root = useApp((state) => state.root);
  const data = useApp((state) => state.data);
  const openVersionPanel = useApp((state) => state.openVersionPanel);
  const versionChanges = useApp((state) => state.versionChanges);
  const language = useApp((state) => state.config.language);
  const autoDownload = useApp((state) => state.config.updates.autoDownload);
  const patchConfig = useApp((state) => state.patchConfig);
  const update = useApp((state) => state.update);
  const checkUpdate = useApp((state) => state.checkUpdate);
  const downloadUpdate = useApp((state) => state.downloadUpdate);
  const installUpdate = useApp((state) => state.installUpdate);
  const effectiveLocale = resolveLocale(language);
  const updateVersion = update.info?.latestVersion ?? '';
  const updateBusy = update.phase === 'checking' || update.phase === 'downloading';
  const updateStatus =
    update.phase === 'checking'
      ? { label: t('settings.update.checking'), tone: '' }
      : update.phase === 'downloading'
        ? { label: t('settings.update.downloading'), tone: '' }
        : update.phase === 'available'
          ? {
              label: t('settings.update.available', { version: updateVersion }),
              tone: 'warn',
            }
          : update.phase === 'downloaded'
            ? { label: t('settings.update.downloaded'), tone: 'success' }
            : update.phase === 'error'
              ? { label: t('settings.update.failed'), tone: 'danger' }
              : { label: t('settings.update.upToDate'), tone: 'success' };
  const updateAction =
    update.phase === 'downloaded'
      ? { label: t('settings.update.install'), run: () => void installUpdate() }
      : update.phase === 'available'
        ? { label: t('settings.update.download'), run: () => void downloadUpdate() }
        : updateBusy
          ? {
              label:
                update.phase === 'checking'
                  ? t('settings.update.checking')
                  : t('settings.update.downloading'),
              run: () => {},
            }
          : { label: t('settings.update.check'), run: () => void checkUpdate(true) };

  const changeCount = versionChanges.reduce(
    (total, entity) => total + 1 + entity.cascade.length,
    0,
  );

  const languageChoices: { id: LanguagePreference; label: string }[] = [
    { id: 'system', label: t('settings.language.system') },
    { id: 'en', label: LANGUAGES.en.label },
    { id: 'zh', label: LANGUAGES.zh.label },
  ];

  return (
    <div className="settings-section-view">
      <h1>{t('settings.general.title')}</h1>
      <p className="settings-sub">{t('settings.general.sub')}</p>

      <section className="settings-section">
        <h2>{t('settings.language.heading')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.language.label')}</b>
              <span>{t('settings.language.hint')}</span>
            </div>
            <div className="settings-row-control">
              <div
                className="segmented"
                role="group"
                aria-label={t('settings.language.label')}
              >
                {languageChoices.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    className={language === choice.id ? 'on' : ''}
                    aria-pressed={language === choice.id}
                    title={
                      choice.id === 'system'
                        ? t('settings.language.systemHint')
                        : undefined
                    }
                    onClick={() => patchConfig({ language: choice.id })}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
        <p className="settings-hint">
          {t('settings.language.effective', {
            language: LANGUAGES[effectiveLocale].label,
          })}
        </p>
      </section>

      <section className="settings-section">
        <h2>{t('settings.startup.heading')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.reopenLast')}</b>
              <span>{t('settings.reopenLastDesc')}</span>
            </div>
            <div className="settings-row-control">
              <span className="pill success">
                <Check size={10} />
                {t('settings.alwaysOn')}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.update.heading')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.update.autoDownload')}</b>
              <span>{t('settings.update.autoDownloadDesc')}</span>
            </div>
            <div className="settings-row-control">
              <Switch
                checked={autoDownload}
                label={t('settings.update.autoDownload')}
                onChange={(checked) => {
                  patchConfig({ updates: { autoDownload: checked } });
                  if (checked && update.phase === 'available') void downloadUpdate();
                }}
              />
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.update.current')}</b>
              <span>Yame {update.info?.currentVersion ?? '0.1.0'}</span>
            </div>
            <div className="settings-row-control">
              <span className={`pill ${updateStatus.tone}`}>{updateStatus.label}</span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={updateBusy}
                onClick={updateAction.run}
              >
                {updateAction.label}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.dataFolder.heading')}</h2>
        <div className="settings-path-card">
          <FolderOpen size={14} />
          <code className="settings-path" title={root || '~/.yame'}>
            {root || '~/.yame'}
          </code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, t('settings.dataFolder.heading'))}
          >
            {t('settings.revealFinder')}
          </button>
        </div>
        <p className="settings-hint">{t('settings.dataFolderHint')}</p>
      </section>

      <section className="settings-section">
        <h2>{t('version.title')}</h2>
        <div className="settings-subcard">
          <div className="settings-subcard-text">
            <b>{t('version.title')}</b>
            <span>
              {changeCount
                ? t('version.statusChanges', { count: changeCount })
                : t('version.statusClean')}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!data}
            onClick={() => openVersionPanel('changes')}
          >
            {t('version.title')}
            <ChevronRight size={12} />
          </button>
        </div>
      </section>
    </div>
  );
}

function RequestsSection() {
  const t = useT();
  const config = useApp((state) => state.config);
  const patchConfig = useApp((state) => state.patchConfig);
  const [timeoutValue, setTimeoutValue] = useState(
    String(Math.round(config.request.timeoutMs / 1000)),
  );
  const [redirectValue, setRedirectValue] = useState(String(config.request.maxRedirects));
  const [historyValue, setHistoryValue] = useState(String(config.history.limit));

  const commitTimeout = () => {
    const parsed = Number(timeoutValue);
    const seconds = Number.isFinite(parsed)
      ? Math.min(300, Math.max(1, Math.round(parsed)))
      : Math.round(config.request.timeoutMs / 1000);
    setTimeoutValue(String(seconds));
    patchConfig({ request: { timeoutMs: seconds * 1000 } });
  };

  const commitHistoryLimit = () => {
    const parsed = Number(historyValue);
    const count = Number.isFinite(parsed)
      ? Math.min(1000, Math.max(1, Math.round(parsed)))
      : config.history.limit;
    setHistoryValue(String(count));
    patchConfig({ history: { limit: count } });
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
      <h1>{t('settings.requests.title')}</h1>
      <p className="settings-sub">{t('settings.requests.sub')}</p>

      <section className="settings-section">
        <h2>{t('settings.network.heading')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.timeout')}</b>
              <span>{t('settings.timeoutDesc')}</span>
            </div>
            <div className="settings-row-control">
              <input
                className="settings-input settings-input-number"
                type="number"
                min={1}
                max={300}
                value={timeoutValue}
                aria-label={t('settings.timeoutAria')}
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
              <span className="settings-input-suffix">{t('common.seconds')}</span>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.followRedirects')}</b>
              <span>{t('settings.followRedirectsDesc')}</span>
            </div>
            <Switch
              checked={config.request.followRedirects}
              onChange={(followRedirects) => patchConfig({ request: { followRedirects } })}
              label={t('settings.followRedirects')}
            />
          </div>

          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.maxRedirects')}</b>
              <span>{t('settings.maxRedirectsDesc')}</span>
            </div>
            <div className="settings-row-control">
              <input
                className="settings-input settings-input-number"
                type="number"
                min={1}
                max={50}
                value={redirectValue}
                disabled={!config.request.followRedirects}
                aria-label={t('settings.maxRedirectsAria')}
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
              <span className="settings-input-suffix">{t('common.hops')}</span>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.verifyTls')}</b>
              <span>{t('settings.verifyTlsDesc')}</span>
            </div>
            <Switch
              checked={config.request.verifyTls}
              onChange={(verifyTls) => patchConfig({ request: { verifyTls } })}
              label={t('settings.verifyTls')}
            />
          </div>
        </div>
        {!config.request.verifyTls ? (
          <div className="settings-warning">
            <Info size={13} />
            <div>
              <b>{t('settings.tlsOff')}</b>
              <span>{t('settings.tlsOffDesc')}</span>
            </div>
          </div>
        ) : null}
      </section>

      <section className="settings-section">
        <h2>{t('settings.history.heading')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.historyLimit')}</b>
              <span>{t('settings.historyLimitDesc')}</span>
            </div>
            <div className="settings-row-control">
              <input
                className="settings-input settings-input-number"
                type="number"
                min={1}
                max={1000}
                value={historyValue}
                aria-label={t('settings.historyLimitAria')}
                onChange={(event) => {
                  const value = event.target.value;
                  setHistoryValue(value);
                  const parsed = Number(value);
                  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) {
                    patchConfig({ history: { limit: Math.round(parsed) } });
                  }
                }}
                onBlur={commitHistoryLimit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
              />
              <span className="settings-input-suffix">{t('common.entries')}</span>
            </div>
          </div>
        </div>
        <p className="settings-hint">{t('settings.historyLimitHint')}</p>
      </section>
    </div>
  );
}

function GitSection() {
  const t = useT();
  const root = useApp((state) => state.root);
  const data = useApp((state) => state.data);
  const versionChanges = useApp((state) => state.versionChanges);
  const versionSnapshots = useApp((state) => state.versionSnapshots);
  const versionRemote = useApp((state) => state.versionRemote);
  const openVersionPanel = useApp((state) => state.openVersionPanel);

  const changeCount = versionChanges.reduce(
    (total, entity) => total + 1 + entity.cascade.length,
    0,
  );
  const remoteLabel = versionRemote?.configured
    ? versionRemote.upstream ?? versionRemote.remote ?? t('version.setRemoteTitle')
    : t('version.noRemote');

  return (
    <div className="settings-section-view">
      <h1>{t('version.title')}</h1>
      <p className="settings-sub">{t('version.saveNote')}</p>

      <section className="settings-section">
        <h2>{t('version.title')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>
                {changeCount
                  ? t('version.statusChanges', { count: changeCount })
                  : t('version.statusClean')}
              </b>
              <span>{t('version.saveNote')}</span>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!data}
              onClick={() => openVersionPanel('changes')}
            >
              {t('version.title')}
            </button>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('version.tabHistory')}</b>
              <span>
                {versionSnapshots.length
                  ? t('version.snapshotsCount', { count: versionSnapshots.length })
                  : t('version.historyEmpty')}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!data}
              onClick={() => openVersionPanel('history')}
            >
              {t('version.tabHistory')}
            </button>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('version.setRemoteTitle')}</h2>
        <div className="settings-subcard">
          <div className="settings-subcard-text">
            <b>{remoteLabel}</b>
            <span>{t('version.setRemoteDesc')}</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!data}
            onClick={() => openVersionPanel('changes')}
          >
            {t('version.title')}
          </button>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.dataFolder.heading')}</h2>
        <div className="settings-path-card">
          <FolderOpen size={14} />
          <code className="settings-path" title={root || '~/.yame'}>
            {root || '~/.yame'}
          </code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, t('settings.dataFolder.heading'))}
          >
            {t('settings.revealFinder')}
          </button>
        </div>
      </section>

      <div className="settings-notice subtle">
        <Lock size={13} />
        <span>{t('version.sensitiveCallout')}</span>
      </div>
    </div>
  );
}

const DEFAULT_SKILLS_DIR = '~/agents/skills';

function validSkillDir(dir: string): boolean {
  return dir === '~' || dir.startsWith('~/') || dir.startsWith('/');
}

function AgentSection() {
  const t = useT();
  const config = useApp((state) => state.config);
  const patchConfig = useApp((state) => state.patchConfig);
  const toast = useApp((state) => state.toast);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [skillDir, setSkillDir] = useState(config.agent.skillsDir);
  const [busy, setBusy] = useState(false);

  const refresh = async (dir: string) => {
    try {
      setStatus(await api.agentStatus(dir));
    } catch (error) {
      toast('error', t('toast.agentFailed', { error: String(error) }));
    }
  };

  useEffect(() => {
    setSkillDir(config.agent.skillsDir);
    void refresh(config.agent.skillsDir);
  }, [config.agent.skillsDir]);

  const commitDir = () => {
    const dir = skillDir.trim();
    if (!validSkillDir(dir)) {
      toast('error', t('settings.agent.invalidDir'));
      setSkillDir(config.agent.skillsDir);
      return;
    }
    setSkillDir(dir);
    if (dir !== config.agent.skillsDir) patchConfig({ agent: { skillsDir: dir } });
  };

  const resetDir = () => {
    setSkillDir(DEFAULT_SKILLS_DIR);
    if (config.agent.skillsDir !== DEFAULT_SKILLS_DIR) {
      patchConfig({ agent: { skillsDir: DEFAULT_SKILLS_DIR } });
    }
  };

  const run = async (
    action: () => Promise<unknown>,
    success: MessageKey,
    dir: string,
  ) => {
    setBusy(true);
    try {
      await action();
      toast('success', t(success));
      await refresh(dir);
    } catch (error) {
      toast('error', t('toast.agentFailed', { error: String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const installSkill = () => {
    const dir = skillDir.trim();
    if (!validSkillDir(dir)) {
      toast('error', t('settings.agent.invalidDir'));
      return;
    }
    if (dir !== config.agent.skillsDir) patchConfig({ agent: { skillsDir: dir } });
    void run(() => api.installSkill(dir), 'toast.agentSkillInstalled', dir);
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      toast('error', t('shared.clipboardUnavailable'));
    }
  };

  const cli = status?.cli;
  const skill = status?.skill;
  const cliPath = cli?.path ?? '~/.local/bin/yame-cli';
  const cliPill = cli?.installed
    ? t('settings.agent.installed')
    : t('settings.agent.notInstalled');
  const skillPill = !skill?.installed
    ? t('settings.agent.notInstalled')
    : skill.upToDate
      ? t('settings.agent.installed')
      : t('settings.agent.updateAvailable');
  const cliAction = cli?.installed
    ? t('settings.agent.reinstall')
    : t('settings.agent.install');
  const skillAction = !skill?.installed
    ? t('settings.agent.install')
    : skill.upToDate
      ? t('settings.agent.reinstall')
      : t('settings.agent.update');

  return (
    <div className="settings-section-view">
      <h1>{t('settings.agent.title')}</h1>
      <p className="settings-sub">{t('settings.agent.sub')}</p>

      <section className="settings-section">
        <h2>{t('settings.agent.cli')}</h2>
        <div className="settings-agent-card">
          <div className="settings-agent-head">
            <span className="settings-agent-icon">
              <Terminal size={16} />
            </span>
            <div className="settings-agent-text">
              <div className="settings-agent-title">
                <b>{t('settings.agent.cli')}</b>
                <span className={`settings-agent-pill${cli?.installed ? ' ok' : ''}`}>
                  {cliPill}
                </span>
                {cli?.installed ? (
                  <span className="settings-agent-version">{cli.version}</span>
                ) : null}
              </div>
              <p>
                {cli?.installed
                  ? t('settings.agent.cliInstalled')
                  : t('settings.agent.cliMissing')}
              </p>
              <div className="settings-agent-path">
                <code>{cliPath}</code>
                <button
                  type="button"
                  className="settings-icon-btn"
                  aria-label={t('settings.agent.copyPath')}
                  onClick={() => void copy(cliPath)}
                >
                  <Copy size={12} />
                </button>
              </div>
            </div>
          </div>
          <div className="settings-agent-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api.installCli(),
                  'toast.agentCliInstalled',
                  config.agent.skillsDir,
                )
              }
            >
              {cliAction}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!cli?.installed}
              onClick={() => void revealPath(cli?.target ?? '', t('settings.agent.cli'))}
            >
              {t('settings.agent.reveal')}
            </button>
            <span className="settings-agent-spacer" />
            {cli?.installed ? (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => api.uninstallCli(),
                    'toast.agentCliRemoved',
                    config.agent.skillsDir,
                  )
                }
              >
                {t('settings.agent.uninstall')}
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.agent.skill')}</h2>
        <div className="settings-agent-card">
          <div className="settings-agent-head">
            <span className="settings-agent-icon">
              <Sparkles size={16} />
            </span>
            <div className="settings-agent-text">
              <div className="settings-agent-title">
                <b>{t('settings.agent.skill')}</b>
                <span
                  className={`settings-agent-pill${skill?.installed ? (skill.upToDate ? ' ok' : ' warn') : ''}`}
                >
                  {skillPill}
                </span>
              </div>
              <p>
                {!skill?.installed
                  ? t('settings.agent.skillMissing')
                  : skill.upToDate
                    ? t('settings.agent.skillInstalled')
                    : t('settings.agent.skillUpdate')}
              </p>
              <div className="settings-agent-path">
                <input
                  className="settings-agent-input"
                  value={skillDir}
                  spellCheck={false}
                  aria-label={t('settings.agent.skillDir')}
                  onChange={(event) => setSkillDir(event.target.value)}
                  onBlur={commitDir}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-ghost settings-agent-default"
                  onClick={resetDir}
                >
                  {t('settings.agent.skillDefault')}
                </button>
                <button
                  type="button"
                  className="settings-icon-btn"
                  aria-label={t('settings.agent.copyPath')}
                  onClick={() => void copy(skillDir)}
                >
                  <Copy size={12} />
                </button>
              </div>
            </div>
          </div>
          <div className="settings-agent-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={installSkill}
            >
              {skillAction}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!skill?.installed}
              onClick={() => void revealPath(skill?.path ?? '', t('settings.agent.skill'))}
            >
              {t('settings.agent.reveal')}
            </button>
            <span className="settings-agent-spacer" />
            {skill?.installed ? (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => api.uninstallSkill(config.agent.skillsDir),
                    'toast.agentSkillRemoved',
                    config.agent.skillsDir,
                  )
                }
              >
                {t('settings.agent.uninstall')}
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <div className="settings-agent-hint">
        <Info size={12} />
        <span>{t('settings.agent.pathHint')}</span>
        <button
          type="button"
          className="settings-icon-btn"
          aria-label={t('settings.agent.copyCommand')}
          onClick={() => void copy('export PATH="$HOME/.local/bin:$PATH"')}
        >
          <Copy size={12} />
        </button>
      </div>
      <p className="settings-hint">{t('settings.agent.footer')}</p>
    </div>
  );
}

function ShortcutsSection() {
  const t = useT();
  return (
    <div className="settings-section-view">
      <h1>{t('settings.shortcuts.title')}</h1>
      <p className="settings-sub">{t('settings.shortcuts.sub')}</p>

      {SHORTCUT_GROUPS.map((group) => (
        <section className="settings-section" key={group.titleKey}>
          <h2>{t(group.titleKey)}</h2>
          <div className="settings-shortcuts">
            {group.items.map((item) => (
              <div className="settings-shortcut-row" key={item.labelKey}>
                <div className="settings-row-text">
                  <b>{t(item.labelKey)}</b>
                  <span>{t(item.descKey)}</span>
                </div>
                <span className="settings-keys" aria-label={item.keys.join(' ')}>
                  {item.keys.map((key) => (
                    <Kbd key={`${item.labelKey}-${key}`}>{key}</Kbd>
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
  const t = useT();
  const root = useApp((state) => state.root);
  const platform = useApp((state) => state.platform);
  const platformLabel = platform ? (platform.toLowerCase() === 'macos' ? 'macOS' : platform) : 'macOS';

  return (
    <div className="settings-section-view">
      <h1>{t('settings.about.title')}</h1>
      <p className="settings-sub">{t('settings.about.sub')}</p>

      <div className="settings-about-card">
        <div className="settings-about-mark">Y</div>
        <div className="settings-about-text">
          <b>Yame</b>
          <span>
            {t('settings.about.version')} 0.1.0 · {t('settings.about.restWorkspace')}
          </span>
        </div>
        <Sparkles size={16} />
      </div>

      <section className="settings-section">
        <h2>{t('settings.about.details')}</h2>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.about.version')}</b>
              <span>{t('settings.about.desktopVersion')}</span>
            </div>
            <code className="settings-mono">0.1.0</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.about.runtime')}</b>
              <span>{t('settings.about.nativeWindow')}</span>
            </div>
            <code className="settings-mono">Tauri 2</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.about.interface')}</b>
              <span>{t('settings.about.react')}</span>
            </div>
            <code className="settings-mono">React 19</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.about.backend')}</b>
              <span>{t('settings.about.rustDesc')}</span>
            </div>
            <code className="settings-mono">Rust</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.about.platform')}</b>
              <span>{t('settings.about.desktopBuild')}</span>
            </div>
            <code className="settings-mono">{platformLabel}</code>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <b>{t('settings.about.homepage')}</b>
              <span>{t('settings.about.homepageDesc')}</span>
            </div>
            <span className="pill">{t('settings.about.offline')}</span>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t('settings.about.dataLocation')}</h2>
        <div className="settings-path-card">
          <FolderOpen size={14} />
          <code className="settings-path" title={root || '~/.yame'}>
            {root || '~/.yame'}
          </code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void revealPath(root, t('settings.dataFolder.heading'))}
          >
            {t('settings.revealFinder')}
          </button>
        </div>
        <div className="settings-lock-note">
          <Lock size={13} />
          <span>{t('settings.about.privacy')}</span>
        </div>
      </section>
    </div>
  );
}

