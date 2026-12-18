import { useEffect, useState } from 'react';
import { useApp } from '../../store';
import { Modal } from './Modal';

export function ConfirmDialog() {
  const confirmState = useApp((state) => state.confirmState);
  const resolveConfirm = useApp((state) => state.resolveConfirm);
  const [text, setText] = useState('');

  useEffect(() => {
    setText('');
  }, [confirmState]);

  if (!confirmState) return null;
  const { options } = confirmState;
  const canConfirm = !options.requireText || text.trim() === options.requireText;

  return (
    <Modal
      open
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
            {options.cancelLabel ?? 'Cancel'}
          </button>
          <button
            type="button"
            className={`btn ${options.danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={!canConfirm}
            onClick={() => resolveConfirm(true)}
          >
            {options.confirmLabel ?? 'Confirm'}
          </button>
        </>
      }
    >
      <p className="confirm-message">{options.message}</p>
      {options.requireText ? (
        <div className="confirm-field">
          <label htmlFor="confirm-text">
            Type <strong>{options.requireText}</strong> to confirm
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