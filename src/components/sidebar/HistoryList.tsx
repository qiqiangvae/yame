import { useEffect, useState } from 'react';
import { Clock, Search } from 'lucide-react';
import { useApp } from '../../store';
import type { HistoryEntry } from '../../types';
import { formatDuration, relativeTime, statusClass } from '../../lib/format';
import { EmptyState, MethodBadge } from '../ui';

const EMPTY: HistoryEntry[] = [];

export function HistoryList() {
  const history = useApp((state) => state.data?.history ?? EMPTY);
  const searchQuery = useApp((state) => state.searchQuery);
  const setSearchQuery = useApp((state) => state.setSearchQuery);
  const replayHistory = useApp((state) => state.replayHistory);
  const clearHistory = useApp((state) => state.clearHistory);
  const askConfirm = useApp((state) => state.askConfirm);

  const [pendingId, setPendingId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [, setTick] = useState(0);

  // Keep relative timestamps fresh while the history pane is visible.
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const query = searchQuery.trim().toLowerCase();
  const entries = query
    ? history.filter((entry) =>
        `${entry.method} ${entry.url} ${entry.requestName ?? ''}`
          .toLowerCase()
          .includes(query),
      )
    : history;

  const replay = async (entry: HistoryEntry) => {
    if (pendingId) return;
    setPendingId(entry.id);
    try {
      await replayHistory(entry);
    } finally {
      setPendingId(null);
    }
  };

  const clear = async () => {
    if (!history.length || clearing) return;
    const ok = await askConfirm({
      title: 'Clear history?',
      message: `This removes all ${history.length} recorded request${
        history.length === 1 ? '' : 's'
      }. This cannot be undone.`,
      confirmLabel: 'Clear history',
      danger: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await clearHistory();
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="history-pane">
      <div className="history-head">
        <span className="tree-label">
          <span>Recent</span>
          <span className="tree-count">{history.length}</span>
        </span>
        <button
          type="button"
          className="history-clear"
          disabled={!history.length || clearing}
          onClick={() => void clear()}
        >
          Clear
        </button>
      </div>

      {history.length === 0 ? (
        <EmptyState
          compact
          icon={<Clock size={18} />}
          title="No history yet"
          description="No requests yet — send one to see it here."
        />
      ) : entries.length === 0 ? (
        <EmptyState
          compact
          icon={<Search size={17} />}
          title="No matches"
          description="No history entries match your search."
          action={
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setSearchQuery('')}
            >
              Clear search
            </button>
          }
        />
      ) : (
        <div className="history-list">
          {entries.map((entry) => {
            const status = entry.status;
            const failed = status === null || status === 0;
            return (
              <button
                key={entry.id}
                type="button"
                className={`history-row ${pendingId === entry.id ? 'is-pending' : ''}`}
                title={`${entry.method} ${entry.url}`}
                aria-label={`${entry.method} ${entry.url}${
                  entry.status ? `, status ${entry.status}` : ''
                }`}
                onClick={() => void replay(entry)}
              >
                <MethodBadge method={entry.method} size="xs" className="history-method" />
                <span className="history-main">
                  <span className="history-url">{entry.url}</span>
                  <span className="history-meta">
                    <span
                      className={`history-status ${
                        failed ? 'danger' : statusClass(status ?? 0)
                      }`}
                      title={entry.error ?? undefined}
                    >
                      {failed ? 'ERR' : status}
                    </span>
                    <span className="history-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>
                      {entry.timeMs !== null ? formatDuration(entry.timeMs) : '—'}
                    </span>
                    <span className="history-time">{relativeTime(entry.at)}</span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}