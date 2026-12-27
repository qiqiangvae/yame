import { useEffect, useRef, useState } from 'react';
import { Modal } from '../ui';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { parseCurl, type CurlErrorCode, type CurlParseError } from '../../lib/curl';

const ERROR_KEYS: Record<CurlErrorCode, MessageKey> = {
  empty: 'curl.error.empty',
  'unterminated-quote': 'curl.error.unterminatedQuote',
  'unknown-flag': 'curl.error.unknownFlag',
  'missing-value': 'curl.error.missingValue',
  'missing-url': 'curl.error.missingUrl',
  'multiple-urls': 'curl.error.multipleUrls',
};

export function CurlPasteDialog() {
  const t = useT();
  const open = useApp((state) => state.overlays.curlPaste.open);
  const parentId = useApp((state) => state.overlays.curlPaste.parentId);
  const close = useApp((state) => state.closeCurlPaste);
  const newRequest = useApp((state) => state.newRequest);
  const [value, setValue] = useState('');
  const [error, setError] = useState<CurlParseError | null>(null);
  const [busy, setBusy] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue('');
    setError(null);
    setBusy(false);
    // The shared Modal focuses its panel at 20ms; focus the textarea after that
    // so Cmd+V goes straight into the command.
    const timer = window.setTimeout(() => areaRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [open]);

  const submit = async () => {
    if (busy) return;
    const result = parseCurl(value);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setBusy(true);
    const node = await newRequest(result.request, parentId);
    setBusy(false);
    if (node) close();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('curl.title')}
      subtitle={t('curl.subtitle')}
      width={560}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void submit()}
          >
            {t('curl.confirm')}
          </button>
        </>
      }
    >
      <textarea
        ref={areaRef}
        className={`curl-paste-field ${error ? 'is-invalid' : ''}`}
        value={value}
        placeholder={t('curl.placeholder')}
        spellCheck={false}
        onChange={(event) => {
          setValue(event.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {error ? (
        <p className="curl-paste-error" role="alert">
          {t(ERROR_KEYS[error.code], { arg: error.arg ?? '' })}
        </p>
      ) : null}
      <p className="curl-paste-hint">{t('curl.hint')}</p>
    </Modal>
  );
}