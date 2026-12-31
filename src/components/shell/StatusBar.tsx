import { useShallow } from 'zustand/react/shallow';
import { useApp } from '../../store';
import { findRequest, getMethodClass } from '../../lib/tree';
import { statusClass } from '../../lib/format';
import type { HttpResponse } from '../../types';
import { t, useT } from '../../i18n';

function compactRoot(root: string): string {
  if (!root) return '~/.yame';
  return root.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

function responseLabelOf(response: HttpResponse | undefined): string | null {
  if (!response) return null;
  if (response.error) {
    if (response.error.kind === 'cancelled') return t('status.cancelled');
    if (response.error.kind === 'timeout') return t('status.timeout');
    return t('status.error');
  }
  if (!response.status) return null;
  return String(response.status);
}

export function StatusBar() {
  const t = useT();
  const root = useApp((state) => state.root);
  const cursor = useApp((state) => state.cursor);
  const activeTabId = useApp((state) => state.activeTabId);
  const request = useApp(
    useShallow((state) => {
      const node = state.activeTabId
        ? findRequest(state.data?.tree ?? [], state.activeTabId)
        : null;
      return { method: node?.method ?? null, url: node?.url ?? null };
    }),
  );
  const historyEntry = useApp((state) =>
    state.activeTabId ? state.historyTabs[state.activeTabId] : undefined,
  );
  const responses = useApp((state) => state.responses);
  const sending = useApp((state) => state.sending);
  const testMode = useApp((state) => state.mode === 'test');

  const responseState = activeTabId ? responses[activeTabId] : undefined;
  const response = responseState?.response;
  const isSending = activeTabId ? Boolean(sending[activeTabId]) : false;
  const responseLabel = responseLabelOf(response);
  const responseTone = response?.error
    ? 'danger'
    : response
      ? statusClass(response.status)
      : 'neutral';
  const responseTitle =
    response?.error?.message ||
    (response && response.status
      ? `${response.status} ${response.statusText}`.trim()
      : request.url ?? historyEntry?.url) ||
    undefined;
  const method = request.method ?? historyEntry?.method ?? null;
  const showStatusInfo = Boolean(request.method || request.url || historyEntry || cursor);

  if (testMode) {
    return (
      <footer className="statusbar" aria-label={t('status.aria')}>
        <div className="statusbar-left">
          <span className="status-item" title={t('status.localTitle')}>
            <span className="status-dot" aria-hidden="true" />
            {t('status.local')}
          </span>
          <span className="status-item status-path" title={root || '~/.yame'}>
            {compactRoot(root)}
          </span>
        </div>
        <div className="statusbar-right">
          <span className="status-item">{t('testMode.nameTest')}</span>
          <span className="status-sep" aria-hidden="true" />
          <span className="status-item">
            <kbd className="kbd">⌘</kbd>
            <kbd className="kbd">R</kbd>
            <span>{t('testMode.run')}</span>
          </span>
          <span className="status-item">
            <kbd className="kbd">⌘</kbd>
            <kbd className="kbd">.</kbd>
            <span>{t('testMode.stop')}</span>
          </span>
        </div>
      </footer>
    );
  }

  return (
    <footer className="statusbar" aria-label={t('status.aria')}>
      <div className="statusbar-left">
        <span className="status-item" title={t('status.localTitle')}>
          <span className="status-dot" aria-hidden="true" />
          {t('status.local')}
        </span>
        <span className="status-item status-path" title={root || '~/.yame'}>
          {compactRoot(root)}
        </span>
      </div>

      <div className="statusbar-right">
        {method ? (
          <span
            className="status-item status-request"
            title={responseTitle}
            aria-live="polite"
            aria-atomic="true"
          >
            <span className={`status-method ${getMethodClass(method)}`}>
              {method}
            </span>
            {isSending ? (
              <span className="status-item status-loading">
                <span className="status-pulse" aria-hidden="true" />
                {t('status.sending')}
              </span>
            ) : responseLabel ? (
              <span className={`status-code ${responseTone}`}>{responseLabel}</span>
            ) : null}
          </span>
        ) : null}

        {cursor ? (
          <span className="status-item status-cursor" title={t('status.cursorTitle')}>
            {t('status.cursor', { line: cursor.line, column: cursor.column })}
          </span>
        ) : null}

        {showStatusInfo ? <span className="status-sep" aria-hidden="true" /> : null}
        <span className="status-item status-encoding" title={t('status.encodingTitle')}>
          UTF-8
        </span>
        <span className="status-item status-encoding" title={t('status.languageTitle')}>
          JSON
        </span>
        <span className="status-sep" aria-hidden="true" />
        <span className="status-item status-send" title={t('status.sendTitle')}>
          <kbd className="kbd">⌘</kbd>
          <kbd className="kbd">↵</kbd>
          <span>{t('status.send')}</span>
        </span>
      </div>
    </footer>
  );
}