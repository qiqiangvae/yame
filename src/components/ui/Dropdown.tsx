import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useExitPresence } from '../../hooks/useExitPresence';

/** Mirrors `.dropdown-menu { max-height: 340px }` in ui.css. */
const MENU_MAX_HEIGHT = 340;
/** Row metrics, mirrored from ui.css — only used to place the menu before it mounts. */
const ITEM_HEIGHT = 30;
const GROUP_HEAD_HEIGHT = 22;
const GROUP_NAV_HEIGHT = 24;
const SEARCH_HEIGHT = 38;
const MENU_CHROME = 12;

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

export interface DropdownSection {
  key: string;
  /** Empty string renders the rows without a header (used for search results). */
  label: string;
  items: DropdownItem[];
}

interface DropdownProps {
  trigger: (args: { open: boolean; toggle: () => void }) => ReactNode;
  items: DropdownItem[];
  /** Grouped rows. Takes precedence over `items`. */
  sections?: DropdownSection[];
  /** Renders a search box above the rows. */
  search?: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    label: string;
  };
  /** Pinned below a separator, outside the scroll area. */
  footerItems?: DropdownItem[];
  /** Shows a "current group · i/n" row that opens a jump list. Needs `sections`. */
  groupNav?: boolean;
  align?: 'left' | 'right';
  width?: number | 'trigger';
  className?: string;
  emptyState?: ReactNode;
}

export function Dropdown({
  trigger,
  items,
  sections,
  search,
  footerItems,
  groupNav,
  align = 'left',
  width = 190,
  className = '',
  emptyState,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  /** Which side of the anchor the menu ended up on; drives the entrance
   *  direction (`data-placement`) and the transform origin. */
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom');
  const [menuWidth, setMenuWidth] = useState(typeof width === 'number' ? width : 190);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { mounted, closing } = useExitPresence(open);

  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set());
  const [navOpen, setNavOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);

  const footer = footerItems ?? [];

  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);

  /** Before mount we only know the structure, so approximate the height — capped,
   *  because an overlong estimate flips the menu above the anchor and then clamps
   *  it to the window top. */
  const estimateHeight = useCallback(() => {
    let height = MENU_CHROME;
    if (groupNav) height += GROUP_NAV_HEIGHT;
    if (search) height += SEARCH_HEIGHT;
    if (sections) {
      for (const section of sections) {
        if (section.label) height += GROUP_HEAD_HEIGHT;
        height += section.items.length * ITEM_HEIGHT;
      }
    } else {
      height += items.length * ITEM_HEIGHT;
    }
    if (footer.length) height += footer.length * ITEM_HEIGHT + 11;
    return Math.min(height, MENU_MAX_HEIGHT);
  }, [footer.length, groupNav, items.length, search, sections]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const update = () => {
      const rect = anchorRef.current!.getBoundingClientRect();
      const menuHeight = menuRef.current?.offsetHeight ?? estimateHeight();
      const resolvedWidth =
        width === 'trigger' ? rect.width : menuRef.current?.offsetWidth ?? width;
      setMenuWidth(resolvedWidth);
      let top = rect.bottom + 6;
      let flipped = false;
      if (top + menuHeight > window.innerHeight - 10) {
        top = Math.max(10, rect.top - menuHeight - 6);
        flipped = true;
      }
      setPlacement(flipped ? 'top' : 'bottom');
      let left = align === 'right' ? rect.right - resolvedWidth : rect.left;
      left = Math.min(Math.max(8, left), window.innerWidth - resolvedWidth - 8);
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
  }, [open, mounted, align, width, estimateHeight]);

  /** The scroll area reports which group sits at the top, for the nav row. */
  const syncActiveGroup = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || !sections) return;
    const heads = [...scroller.querySelectorAll<HTMLElement>('[data-group-head]')];
    if (!heads.length) {
      setActiveGroup(sections[0]?.key ?? null);
      return;
    }
    const top = scroller.scrollTop;
    let current = heads[0].dataset.groupHead ?? null;
    for (const head of heads) {
      if (head.offsetTop - scroller.offsetTop <= top + 1) current = head.dataset.groupHead ?? current;
      else break;
    }
    setActiveGroup(current);
  }, [sections]);

  const jumpToGroup = useCallback(
    (key: string) => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const head = scroller.querySelector<HTMLElement>(`[data-group-head="${key}"]`);
      if (!head) return;
      setNavOpen(false);
      scroller.scrollTo({
        top: Math.max(0, head.offsetTop - scroller.offsetTop - (groupNav ? GROUP_NAV_HEIGHT : 0)),
        behavior: 'smooth',
      });
      setActiveGroup(key);
    },
    [groupNav],
  );

  useEffect(() => {
    if (!open) {
      setNavOpen(false);
      setClosedGroups(new Set());
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        // The group jump list is its own layer: Esc closes it first.
        if (navOpen) {
          setNavOpen(false);
          return;
        }
        setOpen(false);
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        const buttons = focusable();
        if (!buttons.length) return;
        event.preventDefault();
        buttons[event.key === 'Home' ? 0 : buttons.length - 1].focus();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const buttons = focusable();
      if (!buttons.length) return;
      event.preventDefault();
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      // From the search box, Down enters the first row and Up the last one.
      const next =
        current === -1
          ? event.key === 'ArrowDown'
            ? 0
            : buttons.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1) % buttons.length
            : (current - 1 + buttons.length) % buttons.length;
      buttons[next].focus();
    };
    /** Group headers and the nav row are buttons but not menu rows, so they stay
     *  out of arrow-key traversal. */
    const focusable = () =>
      [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [])].filter(
        (button) => !button.disabled,
      );
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    const timer = window.setTimeout(() => {
      if (searchRef.current) {
        searchRef.current.focus();
        return;
      }
      const first = menuRef.current?.querySelector<HTMLButtonElement>('[role^="menuitem"]');
      (first ?? menuRef.current)?.focus();
    }, 20);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.clearTimeout(timer);
    };
  }, [open, navOpen]);

  useEffect(() => {
    syncActiveGroup();
  }, [syncActiveGroup, mounted]);

  const renderItem = (item: DropdownItem) => (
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
      {item.icon ? (
        <span
          className="dropdown-icon"
          style={{ color: item.selected ? 'var(--accent-2)' : undefined }}
        >
          {item.icon}
        </span>
      ) : null}
      <span className="dropdown-label">{item.label}</span>
      {item.hint ? <span className="dropdown-hint">{item.hint}</span> : null}
      {item.selected ? <Check size={13} className="dropdown-check" /> : null}
    </button>
  );

  const hasRows = sections ? sections.some((section) => section.items.length > 0) : items.length > 0;
  const activeSection = sections?.find((section) => section.key === activeGroup) ?? sections?.[0];
  const activeIndex = sections ? Math.max(0, sections.indexOf(activeSection!)) : 0;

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
              style={{ top: pos.top, left: pos.left, width: menuWidth }}
              role="menu"
              tabIndex={-1}
            >
              {groupNav && sections ? (
                <div className="dd-nav">
                  <button
                    type="button"
                    className="dd-nav-cur"
                    aria-haspopup="listbox"
                    aria-expanded={navOpen}
                    onClick={() => setNavOpen((value) => !value)}
                  >
                    <span className="dd-nav-name">{activeSection?.label || '—'}</span>
                    <span className="dd-nav-pos">
                      {activeIndex + 1}/{sections.length}
                    </span>
                    <span className="dd-nav-total">{activeSection?.items.length ?? 0} 个</span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </button>
                  {navOpen ? (
                    <div className="dd-nav-pop" role="listbox" aria-label="跳转到分组">
                      {sections.map((section, index) => (
                        <button
                          key={section.key}
                          type="button"
                          role="option"
                          aria-selected={section.key === activeGroup}
                          className={`dd-nav-row ${section.key === activeGroup ? 'on' : ''}`}
                          onClick={() => jumpToGroup(section.key)}
                        >
                          <span className="dd-nav-name">{section.label}</span>
                          {index === 0 ? <span className="dd-nav-top">顶部</span> : null}
                          <span className="dd-nav-n">{section.items.length}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {search ? (
                <label className="dd-search">
                  <Search size={12} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    value={search.value}
                    onChange={(event) => search.onChange(event.target.value)}
                    placeholder={search.placeholder}
                    aria-label={search.label}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              ) : null}

              <div
                ref={scrollRef}
                className="dd-scroll"
                onScroll={sections ? syncActiveGroup : undefined}
              >
                {sections
                  ? sections.map((section) => {
                      if (section.label && !section.items.length) return null;
                      const closed = closedGroups.has(section.key);
                      return (
                        <div key={section.key} className={`dd-group ${closed ? 'closed' : ''}`}>
                          {section.label ? (
                            <button
                              type="button"
                              data-group-head={section.key}
                              className="dd-group-head"
                              aria-expanded={!closed}
                              onClick={() =>
                                setClosedGroups((previous) => {
                                  const next = new Set(previous);
                                  if (next.has(section.key)) next.delete(section.key);
                                  else next.add(section.key);
                                  return next;
                                })
                              }
                            >
                              <ChevronDown size={9} className="dd-group-caret" aria-hidden="true" />
                              <span className="dd-group-name">{section.label}</span>
                              <span className="count-quiet">{section.items.length}</span>
                            </button>
                          ) : null}
                          <div className="dd-group-body">
                            {section.items.map((item) => renderItem(item))}
                          </div>
                        </div>
                      );
                    })
                  : items.map((item) => renderItem(item))}
                {emptyState && !hasRows ? <div className="dd-empty">{emptyState}</div> : null}
              </div>

              {footer.length ? (
                <>
                  <div className="dd-sep" />
                  <div className="dd-footer">{footer.map((item) => renderItem(item))}</div>
                </>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}