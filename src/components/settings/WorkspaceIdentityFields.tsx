import { Check } from 'lucide-react';
import { WORKSPACE_COLORS, type WorkspaceColor } from '../sidebar/workspacePalette';
import { clampMark } from '../sidebar/WorkspaceMark';
import { useT } from '../../i18n';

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
  const t = useT();
  return (
    <div className="ws-mark-field">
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
      <span className="project-field-hint">{t('appearance.markHint')}</span>
    </div>
  );
}

/** Five identity hues; a click commits immediately, there is no save step. */
export function WorkspaceColorField({
  value,
  onChange,
}: {
  value: string;
  onChange: (color: WorkspaceColor) => void;
}) {
  const t = useT();
  return (
    <div className="ws-color-row">
      {WORKSPACE_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className="ws-color-dot"
          data-color={color}
          data-on={color === value ? '1' : undefined}
          aria-label={t('appearance.colorOption', { color })}
          aria-pressed={color === value}
          onClick={() => onChange(color)}
        >
          {color === value ? <Check size={12} strokeWidth={3} /> : null}
        </button>
      ))}
    </div>
  );
}