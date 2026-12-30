import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { Environment, KeyValue } from '../../types';
import { EXIT_MS, motionMs } from '../../lib/motion';
import { pasteKvRows } from '../../lib/kvPaste';
import { useApp } from '../../store';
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

const NO_IDS: ReadonlySet<string> = new Set();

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
  const toast = useApp((state) => state.toast);
  const keyLabel = keyPlaceholder ?? t('kv.key');
  const valueLabel = valuePlaceholder ?? t('kv.value');
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const rowSeq = useRef(0);
  const idsRef = useRef<string[]>([]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const timers = useRef<number[]>([]);
  const [entering, setEntering] = useState<ReadonlySet<string>>(NO_IDS);
  const [closing, setClosing] = useState<ReadonlySet<string>>(NO_IDS);

  /**
   * Rows are `{ key, value, enabled }` bags that the parent clones on every
   * keystroke, so object identity cannot key them. Ids follow array positions
   * instead: minted when the list grows, spliced by `removeRow`. Keying by
   * index used to shift typed text and focus onto the wrong row when a middle
   * row was deleted.
   */
  const ids = idsRef.current;
  if (ids.length > rows.length) ids.length = rows.length;
  while (ids.length < rows.length) ids.push(`kv-${(rowSeq.current += 1)}`);

  useEffect(
    () => () => {
      for (const timer of timers.current) window.clearTimeout(timer);
      timers.current = [];
    },
    [],
  );

  const focusRow = (id: string) => {
    pendingFocus.current = id;
    setFocusTick((tick) => tick + 1);
  };

  const updateRow = (index: number, patch: Partial<KeyValue>) => {
    onChange(rowsRef.current.map((row, i) => (i === index ? ({ ...row, ...patch } as T) : row)));
  };

  const addRow = () => {
    const id = `kv-${(rowSeq.current += 1)}`;
    idsRef.current.push(id);
    setEntering((current) => new Set(current).add(id));
    onChange([...rowsRef.current, makeRow()]);
    focusRow(id);
  };

  const commitRemove = (id: string) => {
    const index = idsRef.current.indexOf(id);
    if (index < 0) return;
    idsRef.current.splice(index, 1);
    onChange(rowsRef.current.filter((_, i) => i !== index));
  };

  const removeRow = (id: string) => {
    if (closing.has(id)) return;
    const ms = motionMs(EXIT_MS);
    if (ms <= 0) {
      commitRemove(id);
      return;
    }
    // Fade the row out first, then drop it: the rows below never jump under
    // the pointer while it is still being read.
    setClosing((current) => new Set(current).add(id));
    const timer = window.setTimeout(() => {
      timers.current = timers.current.filter((item) => item !== timer);
      setClosing((current) => {
        if (!current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      setEntering((current) => {
        if (!current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      commitRemove(id);
    }, ms);
    timers.current.push(timer);
  };

  useEffect(() => {
    if (pendingFocus.current === null) return;
    const id = pendingFocus.current;
    pendingFocus.current = null;
    const input = rootRef.current?.querySelector<HTMLInputElement>(
      `input[data-kv-row="${id}"].kv-key`,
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

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (readOnly) return;
    if (
      event.target instanceof Element &&
      event.target.closest('input, textarea, [contenteditable="true"]')
    ) {
      return;
    }
    const outcome = pasteKvRows(rowsRef.current, event.clipboardData.getData('text'), makeRow);
    if (outcome.status === 'ignored') return;
    if (outcome.status === 'invalid') {
      toast('error', t('kv.pasteFailed', { line: outcome.line }));
      return;
    }
    event.preventDefault();
    onChangeRef.current(outcome.rows);
    toast('success', t('kv.pasteAdded', { count: outcome.count }), {
      label: t('kv.pasteUndo'),
      onClick: () => onChangeRef.current(outcome.before),
    });
  };

  return (
    <div className="kv-table" ref={rootRef} tabIndex={-1} onPaste={handlePaste}>
      <div className="kv-head" aria-hidden="true">
        <span className="kv-col-check" />
        <span>{keyLabel}</span>
        <span>{valueLabel}</span>
        <span />
      </div>
      {rows.length === 0 ? <div className="kv-empty">{emptyLabel}</div> : null}
      {rows.map((row, index) => {
        const id = ids[index];
        const isClosing = closing.has(id);
        return (
          <div
            className={`kv-row ${row.enabled ? '' : 'disabled'} ${
              entering.has(id) ? 'is-entering' : ''
            } ${isClosing ? 'is-closing' : ''}`}
            key={id}
            inert={isClosing ? true : undefined}
          >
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
                dataKvRow={id}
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
                data-kv-row={id}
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
                dataKvRow={id}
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
                onClick={() => removeRow(id)}
              >
                <X size={12} />
              </button>
            )}
          </div>
        );
      })}
      {readOnly ? null : (
        <button type="button" className="kv-add" onClick={addRow}>
          <Plus size={12} />
          {t('kv.add', { noun })}
        </button>
      )}
    </div>
  );
}
