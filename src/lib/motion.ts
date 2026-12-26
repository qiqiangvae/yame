/**
 * Motion helpers shared by every animated surface.
 *
 * The app has two sources of truth for "should this animate":
 *  - the theme toggle (`theme.motion`), reflected on `<html data-motion="reduced">`
 *  - the OS setting (`prefers-reduced-motion: reduce`), which the CSS media
 *    queries already honour on their own
 *
 * CSS handles both with `[data-motion='reduced']` + `@media
 * (prefers-reduced-motion: reduce)` blocks. JS needs the same answer for
 * timers (exit animations, motion/react durations), so read it from here
 * instead of touching `dataset` or `matchMedia` directly.
 */

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Exit animation length; matches `--dur-exit`. */
export const EXIT_MS = 140;

/** Panel entrance length; matches `--dur-slow`. */
export const ENTER_MS = 300;

/** Small overlay entrance length; matches `--dur-base`. */
export const ENTER_SMALL_MS = 220;

/** True when the user (in-app or OS) asked for reduced motion. */
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  }
  return false;
}

/** True when animation is allowed. */
export function motionAllowed(): boolean {
  return !prefersReducedMotion();
}

/**
 * Collapses a duration to zero when motion is reduced, so timers and
 * motion/react `transition.duration` values can be passed through blindly:
 * `duration: motionSec(0.18)`.
 */
export function motionMs(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}

/** Seconds flavour of {@link motionMs}, for motion/react. */
export function motionSec(seconds: number): number {
  return prefersReducedMotion() ? 0 : seconds;
}
