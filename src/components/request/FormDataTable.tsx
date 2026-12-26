import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, File, FileText, FolderOpen, Plus, X } from 'lucide-react';
import type { Environment, FormField } from '../../types';
import { useApp } from '../../store';
import { VariableInput } from './VarRender';
import { pickFile } from './filePicker';
import { useT } from '../../i18n';

interface FormDataTableProps {
  rows: FormField[];
  onChange: (rows: FormField[]) => void;
  addVersion?: number;
  env?: Environment | null;
}

export function FormDataTable({ rows, onChange, addVersion = 0, env }: FormDataTableProps) {
  const variableAware = env !== undefined;
  const t = useT();
  const toast = useApp((state) => state.toast);
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const lastAddVersion = useRef(addVersion);
  const [focusTick, setFocusTick] = useState(0);

  const focusRow = (index: number) => {
    pendingFocus.current = index;
    setFocusTick((tick) => tick + 1);
  };

  const updateRow = (index: number, patch: Partial<FormField>) => {
    onChange(rows.map((row, i) => (i === index ? ({ ...row, ...patch } as FormField) : row)));
  };

  const addRow = () => {
    onChange([...rows, { key: '', value: '', enabled: true, type: 'text' }]);
    focusRow(rows.length);
  };

  const removeRow = (index: number) => {
    onChange(rows.filter((_, i) => i !== index));
  };

  useEffect(() => {
    if (addVersion === lastAddVersion.current) return;
    lastAddVersion.current = addVersion;
    addRow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addVersion]);

  useEffect(() => {
    if (pendingFocus.current === null) return;
    const index = pendingFocus.current;
    pendingFocus.current = null;
    const input = rootRef.current?.querySelector<HTMLInputElement>(
      `input[data-fd-row="${index}"].fd-key`,
    );
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [focusTick]);

  const chooseFile = async (index: number) => {
    try {
      const picked = await pickFile(t('kv.chooseFormFile'));
      if (!picked) return;
      updateRow(index, {
        type: 'file',
        filePath: picked.path,
        fileName: picked.name,
      });
    } catch (error) {
      toast('error', t('kv.chooseFailed', { error: String(error) }));
    }
  };

  const clearFile = (index: number) => {
    updateRow(index, { filePath: undefined, fileName: undefined });
  };

  const toggleType = (index: number) => {
    const row = rows[index];
    if (row.type === 'file') {
      updateRow(index, { type: 'text', filePath: undefined, fileName: undefined });
    } else {
      updateRow(index, { type: 'file' });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    addRow();
  };

  return (
    <div className="fd-table" ref={rootRef}>
      <div className="fd-head" aria-hidden="true">
        <span className="kv-col-check" />
        <span>{t('kv.key')}</span>
        <span>{t('kv.type')}</span>
        <span>{t('kv.value')}</span>
        <span />
      </div>
      {rows.length === 0 ? <div className="kv-empty">{t('kv.noFields')}</div> : null}
      {rows.map((row, index) => (
        <div className={`fd-row ${row.enabled ? '' : 'disabled'}`} key={index}>
          <button
            type="button"
            role="checkbox"
            aria-checked={row.enabled}
            aria-label={t('kv.checkboxAria', {
              action: row.enabled ? t('kv.disable') : t('kv.enable'),
              noun: t('kv.noun.field'),
              index: index + 1,
            })}
            className={`kv-check ${row.enabled ? 'on' : ''}`}
            onClick={() => updateRow(index, { enabled: !row.enabled })}
          >
            {row.enabled ? <Check size={10} strokeWidth={3} /> : null}
          </button>
          {variableAware ? (
            <VariableInput
              className="kv"
              inputClassName="fd-key"
              dataFdRow={index}
              value={row.key}
              env={env}
              onChange={(key) => updateRow(index, { key })}
              onKeyDown={handleKeyDown}
              placeholder={t('kv.key')}
              ariaLabel={t('kv.fieldKeyAria', { index: index + 1 })}
            />
          ) : (
            <input
              className="kv-input fd-key"
              data-fd-row={index}
              value={row.key}
              placeholder={t('kv.key')}
              onChange={(event) => updateRow(index, { key: event.target.value })}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={t('kv.fieldKeyAria', { index: index + 1 })}
            />
          )}
          <button
            type="button"
            className={`fd-type-btn ${row.type}`}
            onClick={() => toggleType(index)}
            title={t('kv.fieldToggleTitle', {
              type: row.type === 'text' ? t('kv.file') : t('kv.text'),
            })}
            aria-label={t('kv.fieldToggleAria', {
              index: index + 1,
              current: row.type === 'text' ? t('kv.text') : t('kv.file'),
              next: row.type === 'text' ? t('kv.file') : t('kv.text'),
            })}
          >
            {row.type === 'text' ? <FileText size={10} /> : <File size={10} />}
            <span>{row.type === 'text' ? t('kv.text') : t('kv.file')}</span>
          </button>
          {row.type === 'file' ? (
            <div className="fd-file">
              <button
                type="button"
                className={`file-select-btn ${row.fileName ? 'has-file' : ''}`}
                onClick={() => void chooseFile(index)}
                title={t('kv.chooseFile')}
              >
                <FolderOpen size={11} />
                <span className="file-name">{row.fileName ?? t('kv.chooseFile')}</span>
              </button>
              {row.fileName ? (
                <button
                  type="button"
                  className="fd-file-clear"
                  onClick={() => clearFile(index)}
                  title={t('kv.clearFile')}
                  aria-label={t('kv.clearFileAria', { name: row.fileName })}
                >
                  <X size={11} />
                </button>
              ) : null}
            </div>
          ) : variableAware ? (
            <VariableInput
              className="kv"
              inputClassName="fd-value"
              value={row.value}
              env={env}
              onChange={(value) => updateRow(index, { value })}
              onKeyDown={handleKeyDown}
              placeholder={t('kv.value')}
              ariaLabel={t('kv.fieldValueAria', { index: index + 1 })}
            />
          ) : (
            <input
              className="kv-input fd-value"
              value={row.value}
              placeholder={t('kv.value')}
              onChange={(event) => updateRow(index, { value: event.target.value })}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={t('kv.fieldValueAria', { index: index + 1 })}
            />
          )}
          <button
            type="button"
            className="kv-delete"
            aria-label={t('kv.fieldDeleteAria', { index: index + 1 })}
            title={t('kv.fieldDeleteTitle')}
            onClick={() => removeRow(index)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button type="button" className="kv-add" onClick={addRow}>
        <Plus size={12} />
        {t('kv.addField')}
      </button>
    </div>
  );
}