import { useMemo } from 'react';
import { GitBranch } from 'lucide-react';
import { useApp } from '../../store';
import { findRequest, getMethodClass } from '../../lib/tree';
import { formatDuration, statusClass } from '../../lib/format';
import type { GitStatus, HttpResponse } from '../../types';

function compactRoot(root: string): string {
  if (!root) return '~/.yame';
  return root.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

function gitStateLabel(status: GitStatus): string {
  if (!status.available) return 'Git unavailable';
  if (!status.initialized) return 'Not initialized';
  if (status.clean) return 'clean';
  const count = status.changes.length;
  return `${count} change${count === 1 ? '' : 's'}`;
}

function gitDescription(status: GitStatus): string {
  if (!status.available) {
    return 'Git is unavailable on this system. Open version control settings.';
  }
  if (!status.initialized) {
    return 'Git is not initialized. Open version control settings.';
  }
  const parts = [
    `Branch ${status.branch || 'detached HEAD'}`,
    status.clean ? 'clean' : gitStateLabel(status),
  ];
  if (status.ahead > 0) parts.push(`${status.ahead} ahead`);
  if (status.behind > 0) parts.push(`${status.behind} behind`);
  return `${parts.join(', ')}. Open version control settings.`;
}

function responseLabelOf(response: HttpResponse | undefined): string | null {
  if (!response) return null;
  if (response.error) {
    if (response.error.kind === 'cancelled') return 'Cancelled';
    if (response.error.kind === 'timeout') return 'Timeout';
    return 'Error';
  }
  if (!response.status) return null;
  return String(response.status);
}

export function StatusBar() {
  const root = useApp((state) => state.root);
  const gitStatus = useApp((state) => state.gitStatus);
  const cursor = useApp((state) => state.cursor);
  const data = useApp((state) => state.data);
  const activeTabId = useApp((state) => state.activeTabId);
  const responses = useApp((state) => state.responses);
  const sending = useApp((state) => state.sending);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);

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
      : request?.url) ||
    undefined;
  const showStatusInfo = Boolean(request || cursor);

  return (
    <footer className="statusbar" aria-label="Status bar">
      <div className="statusbar-left">
        <span className="status-item" title="All data is stored locally on this device">
          <span className="status-dot" aria-hidden="true" />
          Local
        </span>
        <span className="status-item status-path" title={root || '~/.yame'}>
          {compactRoot(root)}
        </span>
        {data && gitStatus ? (
          <>
            <span className="status-sep" aria-hidden="true" />
            <button
              type="button"
              className="status-git"
              onClick={() => openWorkspaceSettings('git')}
              title="Open version control settings"
              aria-label={gitDescription(gitStatus)}
            >
              <GitBranch size={11} aria-hidden="true" />
              {gitStatus.available && gitStatus.initialized ? (
                <>
                  <span className="status-branch">{gitStatus.branch || 'HEAD'}</span>
                  <span className="status-muted">· {gitStateLabel(gitStatus)}</span>
                  {gitStatus.ahead > 0 ? (
                    <span className="status-ahead">↑{gitStatus.ahead}</span>
                  ) : null}
                  {gitStatus.behind > 0 ? (
                    <span className="status-ahead">↓{gitStatus.behind}</span>
                  ) : null}
                </>
              ) : (
                <span className="status-muted">{gitStateLabel(gitStatus)}</span>
              )}
            </button>
          </>
        ) : null}
      </div>

      <div className="statusbar-right">
        {request ? (
          <span
            className="status-item status-request"
            title={responseTitle}
            aria-live="polite"
            aria-atomic="true"
          >
            <span className={`status-method ${getMethodClass(request.method)}`}>
              {request.method}
            </span>
            {isSending ? (
              <span className="status-item status-loading">
                <span className="status-pulse" aria-hidden="true" />
                Sending…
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
          <span className="status-item status-cursor" title="Cursor position">
            Ln {cursor.line}, Col {cursor.column}
          </span>
        ) : null}

        {showStatusInfo ? <span className="status-sep" aria-hidden="true" /> : null}
        <span className="status-item status-encoding" title="Text encoding">
          UTF-8
        </span>
        <span className="status-item status-encoding" title="Request body language">
          JSON
        </span>
        <span className="status-sep" aria-hidden="true" />
        <span className="status-item status-send" title="Send request (⌘↵)">
          <kbd className="kbd">⌘</kbd>
          <kbd className="kbd">↵</kbd>
          <span>Send</span>
        </span>
      </div>
    </footer>
  );
}