import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Draw a hairline above this item. */
  separator?: boolean;
  /** Render the item as a checkbox; undefined means a plain action item. */
  checked?: boolean;
  /** Keep the menu open after selecting, for toggling several items in a row. */
  keepOpen?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

const VIEWPORT_PAD = 8;

/**
 * Shared, pointer-positioned glass context menu used by the workspace rail and
 * the collection tree. Rendered in a portal so it is never clipped.
 */
export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  if (!menu) return null;
  return <ContextMenuPanel menu={menu} onClose={onClose} />;
}

function ContextMenuPanel({ menu, onClose }: { menu: ContextMenuState } & ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [pos, setPos] = useState({ top: menu.y, left: menu.x });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.min(
      Math.max(VIEWPORT_PAD, menu.x),
      Math.max(VIEWPORT_PAD, window.innerWidth - rect.width - VIEWPORT_PAD),
    );
    const top = Math.min(
      Math.max(VIEWPORT_PAD, menu.y),
      Math.max(VIEWPORT_PAD, window.innerHeight - rect.height - VIEWPORT_PAD),
    );
    setPos({ top, left });
  }, [menu]);

  useEffect(() => {
    const focusTimer = window.setTimeout(() => {
      ref.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    }, 20);

    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      closeRef.current();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key === 'Tab') {
        closeRef.current();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const buttons = Array.from(
        ref.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [],
      );
      if (!buttons.length) return;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === 'ArrowDown'
          ? (current + 1) % buttons.length
          : (current - 1 + buttons.length) % buttons.length;
      buttons[next].focus();
    };
    const close = () => closeRef.current();

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  return createPortal(
    <div
      ref={ref}
      className="dropdown-menu context-menu"
      style={{ top: pos.top, left: pos.left }}
      role="menu"
      tabIndex={-1}
      onContextMenu={(event) => event.preventDefault()}
    >
      {menu.items.map((item) => (
        <Fragment key={item.id}>
          {item.separator ? <div className="context-sep" role="separator" /> : null}
          <button
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            disabled={item.disabled}
            className={`dropdown-item ${item.danger ? 'danger' : ''}`}
            onClick={() => {
              if (!item.keepOpen) closeRef.current();
              item.onSelect();
            }}
          >
            {item.checked === undefined ? (
              item.icon ? <span className="dropdown-icon">{item.icon}</span> : null
            ) : (
              <span className="dropdown-icon">
                {item.checked ? <Check size={13} className="dropdown-check" /> : null}
              </span>
            )}
            <span className="dropdown-label">{item.label}</span>
            {item.hint ? <span className="dropdown-hint">{item.hint}</span> : null}
          </button>
        </Fragment>
      ))}
    </div>,
    document.body,
  );
}