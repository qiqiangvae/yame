import { useEffect, useRef, useState } from 'react';
import { useApp } from '../../store';
import { Modal } from './Modal';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useT } from '../../i18n';

export function ConfirmDialog() {
  const t = useT();
  const confirmState = useApp((state) => state.confirmState);
  const resolveConfirm = useApp((state) => state.resolveConfirm);
  const [text, setText] = useState('');
  const open = Boolean(confirmState);
  // The dialog stays mounted (with its last options) while Modal plays the
  // exit animation; resolving clears the store immediately.
  const { mounted } = useExitPresence(open);
  const lastOptions = useRef(confirmState?.options ?? null);
  if (confirmState) lastOptions.current = confirmState.options;

  useEffect(() => {
    if (confirmState) setText('');
  }, [confirmState]);

  const options = lastOptions.current;
  if (!mounted || !options) return null;
  const canConfirm = !options.requireText || text.trim() === options.requireText;

  return (
    <Modal
      open={open}
      onClose={() => resolveConfirm(false)}
      title={options.title}
      width={440}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => resolveConfirm(false)}
          >
            {options.cancelLabel ?? t('common.cancel')}
          </button>
          <button
            type="button"
            className={`btn ${options.danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={!canConfirm}
            onClick={() => resolveConfirm(true)}
          >
            {options.confirmLabel ?? t('common.confirm')}
          </button>
        </>
      }
    >
      <p className="confirm-message">{options.message}</p>
      {options.requireText ? (
        <div className="confirm-field">
          <label htmlFor="confirm-text">
            {t('confirm.typePre')}{' '}
            <strong>{options.requireText}</strong> {t('confirm.typePost')}
          </label>
          <input
            id="confirm-text"
            className="text-input"
            value={text}
            onChange={(event) => setText(event.target.value)}
            autoFocus
            spellCheck={false}
          />
        </div>
      ) : null}
    </Modal>
  );
}