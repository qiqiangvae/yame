import type { Accent, ThemeConfig, ThemeMode } from '../types';
import { REDUCED_MOTION_QUERY, prefersReducedMotion } from './motion';

export const ACCENTS: Record<
  Accent,
  { name: string; one: string; two: string; label: string }
> = {
  aurora: { name: 'Aurora', one: '#8b7bff', two: '#5fd8ff', label: 'Violet → Ice' },
  mint: { name: 'Mint', one: '#3fcda6', two: '#8be9ff', label: 'Mint → Sky' },
  sunset: { name: 'Sunset', one: '#ff9b6b', two: '#ff6bcb', label: 'Peach → Rose' },
  rose: { name: 'Rose', one: '#ff8fa3', two: '#c084fc', label: 'Rose → Lilac' },
  ocean: { name: 'Ocean', one: '#4facfe', two: '#2fe0d0', label: 'Blue → Teal' },
};

export const THEME_MODES: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function resolvedMode(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** OS-level "reduce motion"; mirrors the CSS media query. */
export function systemReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Length of the colour-only fallback crossfade (see base.css). */
const THEME_SWITCH_MS = 180;
const THEME_SWITCH_CLASS = 'theme-switching';

/** `mode|accent` of the last applied theme; glass/background tweaks reuse it. */
let lastThemeKey: string | null = null;
let appliedTheme: ThemeConfig | null = null;
let motionWatchInstalled = false;

function syncMotion(theme: ThemeConfig): void {
  // The OS preference wins: CSS already drops to instant motion through
  // `@media (prefers-reduced-motion: reduce)`, so keep `data-motion` (which
  // JS reads) in agreement. `theme.motion` itself is left alone, so turning
  // the OS setting back off restores the user's choice.
  const allow = theme.motion && !systemReducedMotion();
  document.documentElement.dataset.motion = allow ? 'full' : 'reduced';
}

/** Keeps `data-motion` in sync with the OS when it changes mid-session. */
function watchMotionPreference(): void {
  if (motionWatchInstalled) return;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  motionWatchInstalled = true;
  window.matchMedia(REDUCED_MOTION_QUERY).addEventListener('change', () => {
    if (appliedTheme) syncMotion(appliedTheme);
  });
}

function applyThemeVars(theme: ThemeConfig): void {
  const root = document.documentElement;
  const mode = resolvedMode(theme.mode);
  const accent = ACCENTS[theme.accent] ?? ACCENTS.aurora;
  const strength = Math.min(100, Math.max(0, theme.glass)) / 100;
  // Ambient mode keeps the original, more opaque cards so the aurora doesn't
  // overpower the interface. Desktop and image backgrounds need thinner
  // panels so the backdrop actually reads through the glass.
  const thin = theme.background !== 'ambient';

  appliedTheme = theme;
  watchMotionPreference();

  root.dataset.theme = mode;
  root.dataset.accent = theme.accent;
  syncMotion(theme);
  root.dataset.aurora = theme.aurora ? 'on' : 'off';
  root.dataset.background = theme.background ?? 'ambient';
  root.style.colorScheme = mode;

  root.style.setProperty('--accent-1', accent.one);
  root.style.setProperty('--accent-2', accent.two);
  root.style.setProperty('--accent-soft', hexToRgba(accent.one, mode === 'dark' ? 0.16 : 0.12));
  root.style.setProperty('--accent-faint', hexToRgba(accent.one, mode === 'dark' ? 0.09 : 0.07));
  root.style.setProperty('--accent-glow', hexToRgba(accent.one, 0.35));
  root.style.setProperty('--accent-2-soft', hexToRgba(accent.two, mode === 'dark' ? 0.14 : 0.1));
  root.style.setProperty('--accent-wash', hexToRgba(accent.one, mode === 'dark' ? 0.34 : 0.22));
  root.style.setProperty('--accent-2-wash', hexToRgba(accent.two, mode === 'dark' ? 0.16 : 0.12));
  // Accent fills are light in both themes, so their text stays dark.
  root.style.setProperty('--accent-contrast', '#0a0a14');

  // Inline styles override the base.css prefers-reduced-transparency fallback,
  // so honor the preference here too.
  const reduceTransparency =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
  root.style.setProperty('--glass-blur', reduceTransparency ? '0px' : `${(10 + strength * 30).toFixed(1)}px`);
  root.style.setProperty('--glass-sat', `${(reduceTransparency ? 1 : 1.08 + strength * 0.5).toFixed(2)}`);
  root.style.setProperty('--glass-blur-soft', reduceTransparency ? '0px' : `${(6 + strength * 20).toFixed(1)}px`);

  if (mode === 'dark') {
    root.style.setProperty('--glass-bg', `rgba(20, 20, 35, ${(0.4 + strength * 0.24).toFixed(3)})`);
    root.style.setProperty('--glass-bg-strong', `rgba(26, 26, 46, ${(0.55 + strength * 0.24).toFixed(3)})`);
    root.style.setProperty('--glass-highlight', 'rgba(255, 255, 255, 0.12)');
    root.style.setProperty(
      '--card-bg-top',
      `rgba(25, 25, 43, ${(thin ? 0.58 - strength * 0.18 : 0.86 - strength * 0.2).toFixed(3)})`,
    );
    root.style.setProperty(
      '--card-bg-bottom',
      `rgba(11, 11, 21, ${(thin ? 0.66 - strength * 0.16 : 0.9 - strength * 0.18).toFixed(3)})`,
    );
    root.style.setProperty('--field-bg', 'rgba(3, 3, 10, 0.3)');
    root.style.setProperty('--field-bg-strong', 'rgba(3, 3, 10, 0.45)');
  } else {
    root.style.setProperty('--glass-bg', `rgba(255, 255, 255, ${(0.52 + strength * 0.3).toFixed(3)})`);
    root.style.setProperty('--glass-bg-strong', `rgba(255, 255, 255, ${(0.68 + strength * 0.26).toFixed(3)})`);
    root.style.setProperty('--glass-highlight', 'rgba(255, 255, 255, 0.9)');
    root.style.setProperty(
      '--card-bg-top',
      `rgba(255, 255, 255, ${(thin ? 0.76 - strength * 0.16 : 0.96 - strength * 0.12).toFixed(3)})`,
    );
    root.style.setProperty(
      '--card-bg-bottom',
      `rgba(255, 255, 255, ${(thin ? 0.72 - strength * 0.14 : 0.9 - strength * 0.14).toFixed(3)})`,
    );
    root.style.setProperty('--field-bg', 'rgba(255, 255, 255, 0.62)');
    root.style.setProperty('--field-bg-strong', 'rgba(255, 255, 255, 0.78)');
  }
}

/**
 * Writes the theme to `<html>`. A mode or accent change repaints the whole
 * window, so it goes through a view transition (or, where that's missing, a
 * short colour-only crossfade) instead of hard-cutting; glass/background
 * tweaks — which fire on every slider tick — are applied straight away.
 */
export function applyTheme(theme: ThemeConfig): void {
  const key = `${resolvedMode(theme.mode)}|${theme.accent}`;
  const animate = lastThemeKey !== null && lastThemeKey !== key;
  lastThemeKey = key;

  if (!animate || prefersReducedMotion()) {
    applyThemeVars(theme);
    return;
  }

  const startViewTransition = (
    document as Document & { startViewTransition?: (callback: () => void) => unknown }
  ).startViewTransition;
  if (typeof startViewTransition === 'function') {
    startViewTransition.call(document, () => applyThemeVars(theme));
    return;
  }

  const root = document.documentElement;
  root.classList.add(THEME_SWITCH_CLASS);
  applyThemeVars(theme);
  window.setTimeout(() => root.classList.remove(THEME_SWITCH_CLASS), THEME_SWITCH_MS);
}

/** Watches the system preferences the theme depends on. */
export function watchSystemTheme(callback: () => void): () => void {
  const color = window.matchMedia('(prefers-color-scheme: dark)');
  const motion = window.matchMedia(REDUCED_MOTION_QUERY);
  const transparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
  color.addEventListener('change', callback);
  motion.addEventListener('change', callback);
  transparency.addEventListener('change', callback);
  return () => {
    color.removeEventListener('change', callback);
    motion.removeEventListener('change', callback);
    transparency.removeEventListener('change', callback);
  };
}

/** Watches the OS "reduce motion" preference on its own. */
export function watchSystemMotion(callback: () => void): () => void {
  const motion = window.matchMedia(REDUCED_MOTION_QUERY);
  motion.addEventListener('change', callback);
  return () => motion.removeEventListener('change', callback);
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  return resolvedMode(mode) === 'dark' ? 'light' : 'dark';
}