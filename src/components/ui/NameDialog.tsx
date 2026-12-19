import { useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { useT } from '../../i18n';

interface NameDialogProps {
  open: boolean;
  inputId: string;
  title: string;
  subtitle?: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel: string;
  hint?: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}

export function NameDialog({
  open,
  inputId,
  title,
  subtitle,
  placeholder,
  initialValue = '',
  confirmLabel,
  hint,
  onCancel,
  onSubmit,
}: NameDialogProps) {
  const t = useT();
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    // The shared Modal focuses its panel 20ms after opening; focus the input
    // slightly later so typing goes straight into the name field.
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, initialValue]);

  const submit = () => {
    const name = value.trim();
    if (!name) return;
    onSubmit(name);
  };

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      subtitle={subtitle}
      width={420}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!value.trim()}
            onClick={submit}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <label className="sidebar-field-label" htmlFor={inputId}>
        {t('dialog.name')}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        className="text-input"
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit();
          }
        }}
      />
      {hint ? <p className="sidebar-field-hint">{hint}</p> : null}
    </Modal>
  );
}