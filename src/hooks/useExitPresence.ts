import { useEffect, useRef, useState } from 'react';
import { EXIT_MS, motionMs } from '../lib/motion';

export interface ExitPresence {
  /** Render the element while true. */
  mounted: boolean;
  /** True while the exit animation runs; add an `is-closing` class. */
  closing: boolean;
}

/**
 * Keeps an overlay in the tree for the length of its exit animation.
 *
 * Usage:
 * ```tsx
 * const { mounted, closing } = useExitPresence(open);
 * if (!mounted) return null;
 * return <div className={`panel ${closing ? 'is-closing' : ''}`} />;
 * ```
 * Pair it with CSS like
 * `.panel.is-closing { animation: panel-out var(--dur-exit) var(--ease-in) forwards; pointer-events: none; }`.
 *
 * With reduced motion the exit is skipped and the element unmounts in the same
 * commit as `open` turning false.
 */
export function useExitPresence(open: boolean, exitMs: number = EXIT_MS): ExitPresence {
  const duration = motionMs(exitMs);
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (duration <= 0) {
      setMounted(false);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setMounted(false);
      setClosing(false);
    }, duration);
    return () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [open, duration, mounted]);

  // Reduced motion must not wait a frame for the effect above.
  if (duration <= 0) return { mounted: open, closing: false };
  return { mounted, closing };
}
