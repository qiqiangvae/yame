import type { ReactNode } from 'react';
import { useT } from '../../i18n';

export interface VariableRow {
  key: string;
  /**
   * The value as it should read. Masking stays with the caller, because the
   * two sources hide values differently: a flow snapshot resolves secrets
   * through `VariableText`, a temp variable swaps in the fixed-width mask.
   */
  value: ReactNode;
  /** The value is hidden behind a mask right now. */
  masked?: boolean;
  /** The variable exists but has no value. */
  empty?: boolean;
  /** Native tooltip for the value, e.g. the full text of a truncated one. */
  valueTitle?: string;
  /** Mark after the value, e.g. "already saved to the environment". */
  badge?: ReactNode;
  /** Low-frequency actions, revealed when the row is hovered or focused. */
  actions?: ReactNode;
}

/**
 * One "name / value / masked / where it came from" table, shared by the flow
 * step's variable snapshot and the response panel's temp variables. The two
 * read different stores; the table chrome, the mask styling and the note strip
 * are the same component.
 *
 * The grid is the request key/value table's (`.kv-table` / `.kv-head` /
 * `.kv-row` in `src/styles/request.css`), minus the enable checkbox and the
 * add-row button: variables are read-only here. The third column only exists
 * when some row carries a badge or actions, so a plain snapshot stays a clean
 * two-column table.
 */
export function VariableList({
  label,
  note,
  actions,
  rows,
  empty,
  className,
}: {
  /** Uppercase strip label, e.g. "variable snapshot". Omit for a bare note. */
  label?: ReactNode;
  /** Where these variables come from and how long they live. */
  note?: ReactNode;
  /** List-level action pinned to the right of the strip, e.g. "clear". */
  actions?: ReactNode;
  rows: VariableRow[];
  empty: ReactNode;
  className?: string;
}) {
  const t = useT();
  const hasActions = rows.some((row) => row.badge || row.actions);
  return (
    <div className={className ? `var-list ${className}` : 'var-list'}>
      {label || note || actions ? (
        <div className="var-list-head">
          {label ? <span className="var-list-label">{label}</span> : null}
          {note ? <span className="var-list-note">{note}</span> : null}
          {actions ? <span className="var-list-actions">{actions}</span> : null}
        </div>
      ) : null}
      <div className={`kv-table var-table ${hasActions ? 'has-actions' : ''}`}>
        <div className="kv-head">
          <span>{t('vars.colName')}</span>
          <span>{t('vars.colValue')}</span>
          {hasActions ? <span className="var-cell-actions-head">{t('vars.colActions')}</span> : null}
        </div>
        {rows.length === 0 ? <div className="var-empty">{empty}</div> : null}
        {rows.map((row) => (
          <div className="kv-row var-row" key={row.key} data-key={row.key}>
            <span className="var-cell var-cell-key" title={row.key}>
              {row.key}
            </span>
            <span
              className={`var-cell var-cell-value ${row.masked ? 'is-masked' : ''} ${
                row.empty ? 'is-empty' : ''
              }`}
              title={row.valueTitle}
            >
              {typeof row.value === 'string' ? (
                <span className="var-row-value">{row.value}</span>
              ) : (
                row.value
              )}
            </span>
            {hasActions ? (
              <span className="var-cell var-cell-actions">
                {row.badge}
                {row.actions ? <span className="var-row-actions">{row.actions}</span> : null}
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
