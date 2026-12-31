import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { useApp } from '../../store';
import type { WorkspaceMeta } from '../../types';
import { WORKSPACE_COLORS, type WorkspaceColor } from './workspacePalette';
import { WorkspaceMark, clampMark } from './WorkspaceMark';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useT } from '../../i18n';

/** The marks the prototype offers as one-click starters. */
export const MARK_SUGGESTIONS = ['🧪', '🌱', '🛠', '📦', '⚙', '私'] as const;

const PANEL_WIDTH = 306;
const VIEWPORT_PAD = 8;

/**
 * Mark field shared by the rail popover and the workspace settings sheet so
 * there is one place where a mark becomes a string. Committing on blur and on
 * Enter, and clamping to two grapheme clusters while typing, keeps the input
 * and the tile showing the same thing.
 */
export function WorkspaceMarkField({
  value,
  onChange,
  onSubmit,
  inputId = 'workspace-mark',
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  inputId?: string;
}) {
  const t = useT();
  return (
    <div className="ws-mark-field">
      <div className="ws-mark-input-row">
        <input
          id={inputId}
          className="ws-mark-input"
          value={value}
          maxLength={4}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('appearance.markPlaceholder')}
          onChange={(event) => onChange(clampMark(event.target.value))}
          onBlur={() => onSubmit(value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />
        <div className="ws-mark-chips">
          {MARK_SUGGESTIONS.map((mark) => (
            <button
              key={mark}
              type="button"
              className="ws-mark-chip"
              aria-label={t('appearance.recentMark', { mark })}
              onClick={() => {
                onChange(mark);
                onSubmit(mark);
              }}
            >
              {mark}
            </button>
          ))}
        </div>
      </div>
      <span className="ws-mark-hint">{t('appearance.markHint')}</span>
    </div>
  );
}

/** Five identity dots; a click commits immediately, there is no save step. */
export function WorkspaceColorField({
  value,
  onChange,
}: {
  value: string;
  onChange: (color: WorkspaceColor) => void;
}) {
  const t = useT();
  return (
    <div className="ws-colour-row">
      {WORKSPACE_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className="ws-colour-dot"
          data-color={color}
          data-on={color === value ? '1' : undefined}
          aria-label={t('appearance.colorOption', { color })}
          aria-pressed={color === value}
          onClick={() => onChange(color)}
        >
          {color === value ? <Check size={12} /> : null}
        </button>
      ))}
    </div>
  );
}

interface WorkspaceAppearanceProps {
  workspace: WorkspaceMeta;
  /** Rect of the rail tile the panel hangs off. */
  anchor: DOMRect;
  onClose: () => void;
}

/**
 * Small glass sheet opened from the rail's context menu. Positioned from the
 * tile rect with `position: fixed` so it survives the rail's own scrolling and
 * never reflows the icon column.
 */
export function WorkspaceAppearance({ workspace, anchor, onClose }: WorkspaceAppearanceProps) {
  const t = useT();
  const renameWorkspace = useApp((state) => state.renameWorkspace);
  const updateWorkspaceAppearance = useApp((state) => state.updateWorkspaceAppearance);
  // The store's copy is the source of truth after each write, so the panel
  // redraws from it instead of holding its own second copy.
  const live = useApp(
    (state) => state.workspaces.find((item) => item.id === workspace.id) ?? workspace,
  );
  const [name, setName] = useState(live.name);
  const [mark, setMark] = useState(clampMark(live.mark));
  const panelRef = useRef<HTMLDivElement>(null);
  const { mounted, closing } = useExitPresence(true);

  useEffect(() => {
    setName(live.name);
    setMark(clampMark(live.mark));
  }, [live.id, live.name, live.mark]);

  const [pos, setPos] = useState(() => ({
    top: anchor.bottom + 6,
    left: anchor.right + 8,
  }));

  useEffect(() => {
    const rect = panelRef.current?.getBoundingClientRect();
    const height = rect?.height ?? 240;
    // A zero-sized viewport (a window that has not been laid out yet) would
    // clamp the panel to the top-left corner; fall back to the anchor as is.
    const maxLeft = window.innerWidth - PANEL_WIDTH - VIEWPORT_PAD;
    const maxTop = window.innerHeight - height - VIEWPORT_PAD;
    const left = anchor.right + 8;
    const top = anchor.bottom + 6;
    setPos({
      left: maxLeft > VIEWPORT_PAD ? Math.min(Math.max(VIEWPORT_PAD, left), maxLeft) : left,
      top: maxTop > VIEWPORT_PAD ? Math.min(Math.max(VIEWPORT_PAD, top), maxTop) : top,
    });
  }, [anchor, mounted]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    // Land in the mark field, not the name: selecting the name would let one
    // stray keystroke replace it, and the mark is what this sheet is for.
    const timer = window.setTimeout(() => {
      const input = panelRef.current?.querySelector<HTMLInputElement>('#ws-appearance-mark');
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }, 30);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.clearTimeout(timer);
    };
  }, [onClose]);

  if (!mounted) return null;

  const commitName = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setName(live.name);
      return;
    }
    if (trimmed !== live.name) void renameWorkspace(live.id, trimmed);
  };

  const commitMark = (next: string) => {
    const clamped = clampMark(next);
    if (clamped === clampMark(live.mark)) return;
    void updateWorkspaceAppearance(live.id, { mark: clamped });
  };

  return createPortal(
    <div
      ref={panelRef}
      className={`ws-appearance ${closing ? 'is-closing' : ''}`}
      style={{ top: pos.top, left: pos.left, width: PANEL_WIDTH }}
      role="dialog"
      aria-label={t('appearance.title')}
    >
      <div className="ws-appearance-head">
        <span className="ws-appearance-tile" data-color={live.color} aria-hidden="true">
          <WorkspaceMark mark={live.mark} name={live.name} />
        </span>
        <div className="ws-appearance-title">
          <b>{t('appearance.title')}</b>
          <span>{t('appearance.subtitle')}</span>
        </div>
      </div>

      <div className="ws-appearance-field">
        <label htmlFor="ws-appearance-name">{t('appearance.name')}</label>
        <input
          id="ws-appearance-name"
          className="ws-appearance-input"
          value={name}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />
      </div>

      <div className="ws-appearance-field">
        <label htmlFor="ws-appearance-mark">{t('appearance.mark')}</label>
        <WorkspaceMarkField
          inputId="ws-appearance-mark"
          value={mark}
          onChange={setMark}
          onSubmit={commitMark}
        />
      </div>

      <div className="ws-appearance-field">
        <label>{t('appearance.color')}</label>
        <WorkspaceColorField
          value={live.color}
          onChange={(color) => void updateWorkspaceAppearance(live.id, { color })}
        />
      </div>

      <div className="ws-appearance-foot">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          {t('appearance.done')}
        </button>
      </div>
    </div>,
    document.body,
  );
}