import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import { motionSec, prefersReducedMotion } from '../../lib/motion';
import type { ToastItem } from '../../types';

const ICONS = {
  success: CheckCircle2,
  error: AlertTriangle,
  info: Info,
};

const EASE_OUT = [0.2, 0.8, 0.2, 1] as const;
const EASE_IN = [0.4, 0, 1, 1] as const;

/** Mirrors the dismissal timer in store.ts `toast()`; keep them in sync. */
function toastLifetime(toast: ToastItem): number {
  if (toast.action) return 8000;
  return toast.kind === 'error' ? 5000 : 3200;
}

export function ToastStack() {
  const t = useT();
  const toasts = useApp((state) => state.toasts);
  const dismiss = useApp((state) => state.dismissToast);
  const reduced = prefersReducedMotion();

  return createPortal(
    <div className="toast-stack" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const Icon = ICONS[toast.kind];
          return (
            <motion.div
              key={toast.id}
              className={`toast ${toast.kind}`}
              initial={reduced ? false : { opacity: 0, y: 10, scale: 0.97 }}
              animate={{
                opacity: 1,
                y: 0,
                scale: 1,
                transition: { duration: motionSec(0.22), ease: EASE_OUT },
              }}
              exit={{
                opacity: 0,
                y: 6,
                scale: 0.98,
                transition: { duration: motionSec(0.14), ease: EASE_IN },
              }}
              // Enter/exit carry their own timing; this covers the layout reflow.
              layout={!reduced}
              transition={{ duration: motionSec(0.22), ease: EASE_OUT }}
            >
              <Icon size={15} className="toast-icon" />
              <span className="toast-message">{toast.message}</span>
              {toast.action ? (
                <button
                  type="button"
                  className="toast-action"
                  onClick={() => {
                    toast.action?.onClick();
                    dismiss(toast.id);
                  }}
                >
                  {toast.action.label}
                </button>
              ) : null}
              <button
                type="button"
                className="toast-close"
                aria-label={t('toast.dismiss')}
                onClick={() => dismiss(toast.id)}
              >
                <X size={12} />
              </button>
              <span
                className="toast-progress"
                aria-hidden="true"
                style={{
                  animationDuration: `${toastLifetime(toast)}ms`,
                  animationPlayState: toast.paused ? 'paused' : 'running',
                }}
              />
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>,
    document.body,
  );
}
