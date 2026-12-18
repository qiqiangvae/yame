import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, File, FileText, FolderOpen, Plus, X } from 'lucide-react';
import type { FormField } from '../../types';
import { useApp } from '../../store';
import { pickFile } from './filePicker';

interface FormDataTableProps {
  rows: FormField[];
  onChange: (rows: FormField[]) => void;
  addVersion?: number;
}

export function FormDataTable({ rows, onChange, addVersion = 0 }: FormDataTableProps) {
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
      const picked = await pickFile('Choose a form-data file');
      if (!picked) return;
      updateRow(index, {
        type: 'file',
        filePath: picked.path,
        fileName: picked.name,
      });
    } catch (error) {
      toast('error', `Could not choose a file: ${String(error)}`);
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
        <span>Key</span>
        <span>Type</span>
        <span>Value</span>
        <span />
      </div>
      {rows.length === 0 ? <div className="kv-empty">No fields yet. Add one below.</div> : null}
      {rows.map((row, index) => (
        <div className={`fd-row ${row.enabled ? '' : 'disabled'}`} key={index}>
          <button
            type="button"
            role="checkbox"
            aria-checked={row.enabled}
            aria-label={`${row.enabled ? 'Disable' : 'Enable'} field ${index + 1}`}
            className={`kv-check ${row.enabled ? 'on' : ''}`}
            onClick={() => updateRow(index, { enabled: !row.enabled })}
          >
            {row.enabled ? <Check size={10} strokeWidth={3} /> : null}
          </button>
          <input
            className="kv-input fd-key"
            data-fd-row={index}
            value={row.key}
            placeholder="Key"
            onChange={(event) => updateRow(index, { key: event.target.value })}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={`Field ${index + 1} key`}
          />
          <button
            type="button"
            className={`fd-type-btn ${row.type}`}
            onClick={() => toggleType(index)}
            title={`Switch to ${row.type === 'text' ? 'file' : 'text'} field`}
            aria-label={`Field ${index + 1} is ${row.type === 'text' ? 'text' : 'file'}; switch to ${row.type === 'text' ? 'file' : 'text'}`}
          >
            {row.type === 'text' ? <FileText size={10} /> : <File size={10} />}
            <span>{row.type === 'text' ? 'Text' : 'File'}</span>
          </button>
          {row.type === 'file' ? (
            <div className="fd-file">
              <button
                type="button"
                className={`file-select-btn ${row.fileName ? 'has-file' : ''}`}
                onClick={() => void chooseFile(index)}
                title="Choose a file"
              >
                <FolderOpen size={11} />
                <span className="file-name">{row.fileName ?? 'Choose File'}</span>
              </button>
              {row.fileName ? (
                <button
                  type="button"
                  className="fd-file-clear"
                  onClick={() => clearFile(index)}
                  title="Clear file"
                  aria-label={`Clear file ${row.fileName}`}
                >
                  <X size={11} />
                </button>
              ) : null}
            </div>
          ) : (
            <input
              className="kv-input fd-value"
              value={row.value}
              placeholder="Value"
              onChange={(event) => updateRow(index, { value: event.target.value })}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={`Field ${index + 1} value`}
            />
          )}
          <button
            type="button"
            className="kv-delete"
            aria-label={`Delete field ${index + 1}`}
            title="Delete field"
            onClick={() => removeRow(index)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button type="button" className="kv-add" onClick={addRow}>
        <Plus size={12} />
        Add field
      </button>
    </div>
  );
}