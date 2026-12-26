import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { Environment, KeyValue } from '../../types';
import { VariableInput } from './VarRender';
import { useT } from '../../i18n';

interface KeyValueTableProps<T extends KeyValue> {
  rows: T[];
  onChange: (rows: T[]) => void;
  makeRow: () => T;
  noun: string;
  emptyLabel: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  readOnly?: boolean;
  env?: Environment | null;
}

export function KeyValueTable<T extends KeyValue>({
  rows,
  onChange,
  makeRow,
  noun,
  emptyLabel,
  keyPlaceholder,
  valuePlaceholder,
  readOnly = false,
  env,
}: KeyValueTableProps<T>) {
  const variableAware = env !== undefined;
  const t = useT();
  const keyLabel = keyPlaceholder ?? t('kv.key');
  const valueLabel = valuePlaceholder ?? t('kv.value');
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);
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
            disabled={readOnly}
            onClick={() => updateRow(index, { enabled: !row.enabled })}
          >
            {row.enabled ? <Check size={10} strokeWidth={3} /> : null}
          </button>
          {variableAware ? (
            <VariableInput
              className="kv"
              inputClassName="kv-key"
              dataKvRow={index}
              value={row.key}
              env={env}
              onChange={(key) => updateRow(index, { key })}
              onKeyDown={readOnly ? undefined : handleKeyDown}
              placeholder={keyLabel}
              readOnly={readOnly}
              ariaLabel={t('kv.keyAria', { noun, index: index + 1 })}
            />
          ) : (
            <input
              className="kv-input kv-key"
              data-kv-row={index}
              value={row.key}
              placeholder={keyLabel}
              readOnly={readOnly}
              onChange={(event) => updateRow(index, { key: event.target.value })}
              onKeyDown={readOnly ? undefined : handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={t('kv.keyAria', { noun, index: index + 1 })}
            />
          )}
          {variableAware ? (
            <VariableInput
              className="kv"
              inputClassName="kv-value"
              dataKvRow={index}
              value={row.value}
              env={env}
              onChange={(value) => updateRow(index, { value })}
              onKeyDown={readOnly ? undefined : handleKeyDown}
              placeholder={valueLabel}
              readOnly={readOnly}
              ariaLabel={t('kv.valueAria', { noun, index: index + 1 })}
            />
          ) : (
            <input
              className="kv-input kv-value"
              value={row.value}
              placeholder={valueLabel}
              readOnly={readOnly}
              onChange={(event) => updateRow(index, { value: event.target.value })}
              onKeyDown={readOnly ? undefined : handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={t('kv.valueAria', { noun, index: index + 1 })}
            />
          )}
          {readOnly ? null : (
            <button
              type="button"
              className="kv-delete"
              aria-label={t('kv.deleteAria', { noun, index: index + 1 })}
              title={t('kv.deleteTitle', { noun })}
              onClick={() => removeRow(index)}
            >
              <X size={12} />
            </button>
          )}
        </div>
      ))}
      {readOnly ? null : (
        <button type="button" className="kv-add" onClick={addRow}>
          <Plus size={12} />
          {t('kv.add', { noun })}
        </button>
      )}
    </div>
  );
}