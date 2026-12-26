import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { useExitPresence } from '../../hooks/useExitPresence';

/** Mirrors `.dropdown-menu { max-height: 340px }` in ui.css. */
const MENU_MAX_HEIGHT = 340;

export interface DropdownItem {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface DropdownProps {
  trigger: (args: { open: boolean; toggle: () => void }) => ReactNode;
  items: DropdownItem[];
  align?: 'left' | 'right';
  width?: number;
  className?: string;
}

export function Dropdown({
  trigger,
  items,
  align = 'left',
  width = 190,
  className = '',
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  /** Which side of the anchor the menu ended up on; drives the entrance
   *  direction (`data-placement`) and the transform origin. */
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom');
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { mounted, closing } = useExitPresence(open);

  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const update = () => {
      const rect = anchorRef.current!.getBoundingClientRect();
      // While the portal has not mounted yet the real height is unknown; cap the
      // estimate at the menu's max-height so a long list (many environments)
      // cannot push the flip above the anchor and clamp it to the window top.
      const menuHeight =
        menuRef.current?.offsetHeight ?? Math.min(items.length * 34 + 12, MENU_MAX_HEIGHT);
      let top = rect.bottom + 6;
      let flipped = false;
      if (top + menuHeight > window.innerHeight - 10) {
        top = Math.max(10, rect.top - menuHeight - 6);
        flipped = true;
      }
      setPlacement(flipped ? 'top' : 'bottom');
      let left = align === 'right' ? rect.right - width : rect.left;
      left = Math.min(Math.max(8, left), window.innerWidth - width - 8);
      setPos({ top, left });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
    // `mounted` flips one commit after `open`: re-measure then, otherwise the
    // menu keeps the estimate-based position until the next scroll or resize.
  }, [open, mounted, align, width, items.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const menu = menuRef.current;
      if (!menu) return;
      const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      if (!buttons.length) return;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === 'ArrowDown'
          ? (current + 1) % buttons.length
          : (current - 1 + buttons.length) % buttons.length;
      buttons[next].focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    const timer = window.setTimeout(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])');
      (first ?? menuRef.current)?.focus();
    }, 20);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.clearTimeout(timer);
    };
  }, [open]);

  return (
    <>
      <div ref={anchorRef} className={`dropdown-anchor ${className}`}>
        {trigger({ open, toggle })}
      </div>
      {mounted
        ? createPortal(
            <div
              ref={menuRef}
              className={`dropdown-menu ${closing ? 'is-closing' : ''}`}
              data-placement={placement}
              style={{ top: pos.top, left: pos.left, width }}
              role="menu"
              tabIndex={-1}
            >
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={`dropdown-item ${item.danger ? 'danger' : ''} ${item.selected ? 'selected' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                >
                  {item.icon ? <span className="dropdown-icon" style={{ color: item.selected ? 'var(--accent-2)' : undefined }}>{item.icon}</span> : null}
                  <span className="dropdown-label">{item.label}</span>
                  {item.hint ? <span className="dropdown-hint">{item.hint}</span> : null}
                  {item.selected ? <Check size={13} className="dropdown-check" /> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}