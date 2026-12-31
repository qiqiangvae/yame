import { useEffect, useRef } from 'react';
import { useApp } from '../../store';
import { getLanguageTag, t } from '../../i18n';

/**
 * Focus management + dismissal for the custom settings overlays.
 * Escape is ignored while a confirm dialog is on top so the confirm can
 * handle it first.
 */
export function useOverlayFocus(open: boolean, onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const target = panel.querySelector<HTMLElement>('[data-autofocus]');
      (target ?? panel).focus();
    }, 30);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('.modal-backdrop')) return;
        if (document.querySelector('.help-overlay')) return;
        // The colour picker is a popover over this sheet and closes on the
        // same key; it must take this Escape, not the sheet behind it. An
        // element still animating out no longer counts.
        if (document.querySelector('.ws-color-panel:not(.is-closing)')) return;
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      // A confirm dialog or the help sheet owns focus while it is open.
      if (document.querySelector('.modal-backdrop')) return;
      if (document.querySelector('.help-overlay')) return;
      if (document.querySelector('.ws-color-panel:not(.is-closing)')) return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = [
        ...panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((node) => node.offsetWidth > 0 || node.offsetHeight > 0);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open]);

  return panelRef;
}

export async function revealPath(path: string, label = 'folder'): Promise<void> {
  if (!path) {
    useApp.getState().toast('error', t('shared.noPath', { label }));
    return;
  }
  try {
    const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
    await revealItemInDir(path);
  } catch (error) {
    useApp.getState().toast('error', t('shared.revealFailed', { label, error: String(error) }));
  }
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(getLanguageTag(), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? one : many;
}