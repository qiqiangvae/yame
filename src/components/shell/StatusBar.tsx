import { useMemo } from 'react';
import { History } from 'lucide-react';
import { useApp } from '../../store';
import { findRequest, getMethodClass } from '../../lib/tree';
import { formatDuration, statusClass } from '../../lib/format';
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
  const versionChanges = useApp((state) => state.versionChanges);
  const versionRemote = useApp((state) => state.versionRemote);
  const openVersionPanel = useApp((state) => state.openVersionPanel);
  const cursor = useApp((state) => state.cursor);
  const data = useApp((state) => state.data);
  const activeTabId = useApp((state) => state.activeTabId);
  const historyEntry = useApp((state) =>
    state.activeTabId ? state.historyTabs[state.activeTabId] : undefined,
  );
  const responses = useApp((state) => state.responses);
  const sending = useApp((state) => state.sending);

  const request = useMemo(
    () => (data && activeTabId ? findRequest(data.tree, activeTabId) : null),
    [data, activeTabId],
  );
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
      : request?.url ?? historyEntry?.url) ||
    undefined;
  const method = request?.method ?? historyEntry?.method ?? null;
  const showStatusInfo = Boolean(request || historyEntry || cursor);
  const changeCount = versionChanges.reduce(
    (total, entity) => total + 1 + entity.cascade.length,
    0,
  );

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
        {data ? (
          <>
            <span className="status-sep" aria-hidden="true" />
            <button
              type="button"
              className="status-git"
              onClick={() => openVersionPanel('changes')}
              title={t('version.title')}
              aria-label={t('version.title')}
            >
              <History size={11} aria-hidden="true" />
              <span className="status-branch">{t('version.title')}</span>
              <span className="status-muted">
                ·{' '}
                {changeCount
                  ? t('version.statusChanges', { count: changeCount })
                  : t('version.statusClean')}
              </span>
              {versionRemote?.behind ? (
                <span className="status-ahead">↓{versionRemote.behind}</span>
              ) : null}
            </button>
          </>
        ) : null}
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
              <>
                <span className={`status-code ${responseTone}`}>{responseLabel}</span>
                {response && response.timeMs > 0 ? (
                  <span className="status-time">{formatDuration(response.timeMs)}</span>
                ) : null}
              </>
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