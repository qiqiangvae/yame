import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { WORKSPACE_COLORS, workspaceGradient } from '../sidebar/workspacePalette';
import { clampMark } from '../sidebar/WorkspaceMark';
import { useT } from '../../i18n';
import { WorkspaceColorPanel } from './WorkspaceColorPanel';

/**
 * Mark field. Commits on blur and on Enter, and clamps to two grapheme
 * clusters while typing, so the input, the rail tile and the header chip
 * always show the same string.
 */
export function WorkspaceMarkField({
  value,
  onChange,
  onSubmit,
  inputId,
  fallback,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  inputId: string;
  /** What the tile will show when the mark is empty, used as the placeholder. */
  fallback?: string;
}) {
  return (
    <input
      id={inputId}
      className="project-input ws-mark-input"
      value={value}
      maxLength={4}
      spellCheck={false}
      autoComplete="off"
      placeholder={fallback}
      onChange={(event) => onChange(clampMark(event.target.value))}
      onBlur={() => onSubmit(value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}

const NAMED: readonly string[] = WORKSPACE_COLORS;

/**
 * Five named hues plus a "+" that opens the full picker. A colour outside the
 * five names gets its own dot before the "+", so it is obvious that the current
 * identity is a custom hue rather than one of the presets.
 */
export function WorkspaceColorField({
  value,
  onChange,
  mark,
  name,
}: {
  value: string;
  onChange: (color: string) => void;
  mark?: string;
  name?: string;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const custom = !NAMED.includes(value);

  return (
    <div className="ws-color-row">
      {WORKSPACE_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className="ws-color-dot"
          data-color={color}
          data-on={color === value ? '1' : undefined}
          style={{ background: workspaceGradient(color) }}
          aria-label={t('appearance.colorOption', { color })}
          aria-pressed={color === value}
          onClick={() => onChange(color)}
        >
          {color === value ? <Check size={12} strokeWidth={3} /> : null}
        </button>
      ))}
      {custom ? (
        <button
          type="button"
          className="ws-color-dot"
          data-on="1"
          style={{ background: workspaceGradient(value) }}
          aria-label={t('appearance.currentColor', { color: value })}
          aria-pressed
          title={value}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setAnchor((current) => (current ? null : rect));
          }}
        />
      ) : null}
      <button
        type="button"
        className="ws-color-dot ws-color-add"
        data-color-panel-trigger=""
        aria-label={t('appearance.moreColors')}
        aria-haspopup="dialog"
        aria-expanded={anchor ? 'true' : 'false'}
        title={t('appearance.moreColors')}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchor((current) => (current ? null : rect));
        }}
      >
        <Plus size={12} strokeWidth={2.6} />
      </button>

      <WorkspaceColorPanel
        anchor={anchor}
        color={value}
        mark={mark ?? ''}
        name={name ?? ''}
        onClose={() => setAnchor(null)}
        onCommit={(color) => {
          if (color !== value) onChange(color);
        }}
      />
    </div>
  );
}

