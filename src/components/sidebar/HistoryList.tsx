import { useEffect, useState, type MouseEvent } from 'react';
import { Clock, Columns2, CornerUpRight, History, Search, X } from 'lucide-react';
import { useApp } from '../../store';
import { findRequest } from '../../lib/tree';
import type { HistoryEntry } from '../../types';
import { formatDuration, relativeTime, statusClass } from '../../lib/format';
import { EmptyState, MethodBadge } from '../ui';
import { useT } from '../../i18n';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './ContextMenu';

const EMPTY: HistoryEntry[] = [];

export function HistoryList() {
  const t = useT();
  const history = useApp((state) => state.data?.history ?? EMPTY);
  const searchQuery = useApp((state) => state.searchQuery);
  const setSearchQuery = useApp((state) => state.setSearchQuery);
  const openHistorySnapshot = useApp((state) => state.openHistorySnapshot);
  const compareSnapshots = useApp((state) => state.compareSnapshots);
  const tabs = useApp((state) => state.tabs);
  // The scope follows the active tab; on a history or flow tab it simply
  // stops applying, so the list falls back to the whole workspace.
  const scopeRequest = useApp((state) =>
    state.historyOnlyCurrent && state.data
      ? findRequest(state.data.tree, state.activeTabId)
      : null,
  );

  // Side A of a pending comparison lives here, not in the store: it only
  // matters to this pane, and leaving History drops it.
  const [compareBase, setCompareBase] = useState<HistoryEntry | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [, setTick] = useState(0);

  // Keep relative timestamps fresh while the history pane is visible.
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const query = searchQuery.trim().toLowerCase();
  // Request scope first, then the search box, so a search never widens the scope.
  const scoped = scopeRequest
    ? history.filter((entry) => entry.requestId === scopeRequest.id)
    : history;
  const entries = query
    ? scoped.filter((entry) =>
        `${entry.method} ${entry.url} ${entry.requestName ?? ''}`
          .toLowerCase()
          .includes(query),
      )
    : scoped;

  /**
   * Right-click is the only way in: the first entry becomes side A, the next
   * one offers "Compare with A". No mode toggle in the panel header.
   */
  const openRowMenu = (entry: HistoryEntry, event: MouseEvent) => {
    event.preventDefault();
    const unavailable = entry.hasSnapshot ? undefined : t('history.noSnapshotHint');
    const items: ContextMenuItem[] = [];
    if (compareBase && compareBase.id !== entry.id) {
      items.push({
        id: 'compare-with',
        label: t('history.compareWith', { side: 'A' }),
        icon: <Columns2 size={13} />,
        disabled: !entry.hasSnapshot,
        hint: unavailable,
        onSelect: () => {
          const base = compareBase;
          setCompareBase(null);
          void compareSnapshots(base, entry);
        },
      });
    }
    items.push({
      id: 'open',
      label: t('history.open'),
      icon: <CornerUpRight size={13} />,
      disabled: !entry.hasSnapshot,
      hint: unavailable,
      separator: Boolean(compareBase && compareBase.id !== entry.id),
      onSelect: () => void openHistorySnapshot(entry),
    });
    items.push({
      id: 'compare',
      label:
        compareBase?.id === entry.id
          ? t('history.compareCancel')
          : t('history.compare'),
      icon: <Columns2 size={13} />,
      disabled: !entry.hasSnapshot,
      hint: unavailable,
      onSelect: () =>
        setCompareBase((current) => (current?.id === entry.id ? null : entry)),
    });
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  return (
    <div className="history-pane">
      {history.length === 0 ? (
        <EmptyState
          compact
          icon={<Clock size={18} />}
          title={t('history.empty')}
          description={t('history.emptyDesc')}
        />
      ) : scopeRequest && scoped.length === 0 ? (
        <EmptyState
          compact
          icon={<History size={18} />}
          title={t('history.onlyCurrentEmpty')}
          description={t('history.onlyCurrentEmptyDesc')}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          compact
          icon={<Search size={17} />}
          title={t('history.noMatches')}
          description={t('history.noMatchesDesc')}
          action={
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setSearchQuery('')}
            >
              {t('history.clearSearch')}
            </button>
          }
        />
      ) : (
        <div className="history-list" data-overlay-scroll="inset">
          {entries.map((entry) => {
            const status = entry.status;
            const failed = status === null || status === 0;
            const environment =
              entry.environmentName === undefined
                ? t('history.environmentUnrecorded')
                : (entry.environmentName ?? t('history.noEnvironment'));
            return (
              <button
                key={entry.id}
                type="button"
                className={`history-row ${tabs.includes(entry.id) ? 'is-open' : ''} ${
                  compareBase?.id === entry.id ? 'is-compare-base' : ''
                }`}
                onContextMenu={(event) => openRowMenu(entry, event)}
                title={`${entry.method} ${entry.url}`}
                aria-label={
                  entry.status
                    ? t('history.entryAria', {
                        method: entry.method,
                        url: entry.url,
                        status: entry.status,
                      })
                    : t('history.entryAriaNoStatus', {
                        method: entry.method,
                        url: entry.url,
                      })
                }
                onClick={() => void openHistorySnapshot(entry)}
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
                    <span className="history-env">{environment}</span>
                    <span className="history-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>
                      {entry.timeMs !== null ? formatDuration(entry.timeMs) : '—'}
                    </span>
                    <span className="history-time">{relativeTime(entry.at)}</span>
                  </span>
                </span>
                {compareBase?.id === entry.id ? (
                  <span className="history-anchor" aria-hidden="true">
                    A
                  </span>
                ) : entry.hasSnapshot ? (
                  <span className="history-open-hint" aria-hidden="true">
                    <CornerUpRight size={12} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      {compareBase ? (
        <div className="history-compare-bar">
          <div className="history-compare-text">
            <span>
              {t('history.compareBase', {
                side: 'A',
                time: relativeTime(compareBase.at),
              })}
            </span>
            <span className="history-compare-hint">{t('history.compareHint')}</span>
          </div>
          <button
            type="button"
            className="history-compare-cancel"
            title={t('history.compareCancel')}
            aria-label={t('history.compareCancel')}
            onClick={() => setCompareBase(null)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}