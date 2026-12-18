import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { KeyValue } from '../../types';
import { useT } from '../../i18n';

interface KeyValueTableProps<T extends KeyValue> {
  rows: T[];
  onChange: (rows: T[]) => void;
  makeRow: () => T;
  noun: string;
  emptyLabel: string;
  addVersion?: number;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}

export function KeyValueTable<T extends KeyValue>({
  rows,
  onChange,
  makeRow,
  noun,
  emptyLabel,
  addVersion = 0,
  keyPlaceholder,
  valuePlaceholder,
}: KeyValueTableProps<T>) {
  const t = useT();
  const keyLabel = keyPlaceholder ?? t('kv.key');
  const valueLabel = valuePlaceholder ?? t('kv.value');
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const lastAddVersion = useRef(addVersion);
  const [focusTick, setFocusTick] = useState(0);

  const focusRow = (index: number) => {
    pendingFocus.current = index;
    setFocusTick((tick) => tick + 1);
  };

  const updateRow = (index: number, patch: Partial<KeyValue>) => {
    onChange(rows.map((row, i) => (i === index ? ({ ...row, ...patch } as T) : row)));
  };

  const addRow = () => {
    onChange([...rows, makeRow()]);
    focusRow(rows.length);
  };

  const removeRow = (index: number) => {
    onChange(rows.filter((_, i) => i !== index));
  };

  useEffect(() => {
    if (addVersion === lastAddVersion.current) return;
    lastAddVersion.current = addVersion;
    addRow();
    // addRow intentionally runs only when the parent requests a new row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addVersion]);

  useEffect(() => {
    if (pendingFocus.current === null) return;
    const index = pendingFocus.current;
    pendingFocus.current = null;
    const input = rootRef.current?.querySelector<HTMLInputElement>(
      `input[data-kv-row="${index}"].kv-key`,
    );
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [focusTick]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    addRow();
  };

  return (
    <div className="kv-table" ref={rootRef}>
      <div className="kv-head" aria-hidden="true">
        <span className="kv-col-check" />
        <span>{keyLabel}</span>
        <span>{valueLabel}</span>
        <span />
      </div>
      {rows.length === 0 ? <div className="kv-empty">{emptyLabel}</div> : null}
      {rows.map((row, index) => (
        <div className={`kv-row ${row.enabled ? '' : 'disabled'}`} key={index}>
          <button
            type="button"
            role="checkbox"
            aria-checked={row.enabled}
            aria-label={t('kv.checkboxAria', {
              action: row.enabled ? t('kv.disable') : t('kv.enable'),
              noun,
              index: index + 1,
            })}
            className={`kv-check ${row.enabled ? 'on' : ''}`}
            onClick={() => updateRow(index, { enabled: !row.enabled })}
          >
            {row.enabled ? <Check size={10} strokeWidth={3} /> : null}
          </button>
          <input
            className="kv-input kv-key"
            data-kv-row={index}
            value={row.key}
            placeholder={keyLabel}
            onChange={(event) => updateRow(index, { key: event.target.value })}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={t('kv.keyAria', { noun, index: index + 1 })}
          />
          <input
            className="kv-input kv-value"
            value={row.value}
            placeholder={valueLabel}
            onChange={(event) => updateRow(index, { value: event.target.value })}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={t('kv.valueAria', { noun, index: index + 1 })}
          />
          <button
            type="button"
            className="kv-delete"
            aria-label={t('kv.deleteAria', { noun, index: index + 1 })}
            title={t('kv.deleteTitle', { noun })}
            onClick={() => removeRow(index)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button type="button" className="kv-add" onClick={addRow}>
        <Plus size={12} />
        {t('kv.add', { noun })}
      </button>
    </div>
  );
}