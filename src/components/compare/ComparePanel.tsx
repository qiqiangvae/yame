import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, Check } from 'lucide-react';
import { useApp, type SnapshotCompare } from '../../store';
import { diffText, type DiffLine, type DiffRow } from '../../lib/textDiff';
import {
  formatBytes,
  formatDuration,
  relativeTime,
  statusClass,
} from '../../lib/format';
import { MethodBadge, Spinner, WindowBar } from '../ui';
import { useExitPresence } from '../../hooks/useExitPresence';
import { useT } from '../../i18n';
import type { HistoryEntry, HttpResponse } from '../../types';

/**
 * Side-by-side comparison of two response snapshots. Only the response body is
 * compared; the request side is available in each snapshot's own tab.
 */
export function ComparePanel() {
  const t = useT();
  const compare = useApp((state) => state.snapshotCompare);
  const close = useApp((state) => state.closeSnapshotCompare);
  const start = useApp((state) => state.compareSnapshots);
  const { mounted, closing } = useExitPresence(Boolean(compare));

  // Keep the last pair through the exit animation.
  const last = useRef<SnapshotCompare | null>(null);
  if (compare) last.current = compare;
  const shown = compare ?? last.current;

  const [swapped, setSwapped] = useState(false);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);

  const pairKey = shown ? `${shown.a.id}:${shown.b.id}` : '';
  useEffect(() => {
    setSwapped(false);
    setIgnoreWhitespace(false);
  }, [pairKey]);

  useEffect(() => {
    if (!compare) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [compare, close]);

  const leftEntry = shown ? (swapped ? shown.b : shown.a) : null;
  const rightEntry = shown ? (swapped ? shown.a : shown.b) : null;
  const leftResponse = shown ? (swapped ? shown.bResponse : shown.aResponse) : null;
  const rightResponse = shown ? (swapped ? shown.aResponse : shown.bResponse) : null;
  const binary =
    isBinary(leftResponse) || isBinary(rightResponse);
  const leftText = leftResponse?.bodyText ?? '';
  const rightText = rightResponse?.bodyText ?? '';
  const diff = useMemo(
    () => diffText(leftText, rightText, { ignoreWhitespace }),
    [leftText, rightText, ignoreWhitespace],
  );

  if (!mounted || !shown || !leftEntry || !rightEntry) return null;

  const zero = diff.added === 0 && diff.removed === 0;

  return (
    <div className={`version-layer ${closing ? 'is-closing' : ''}`}>
      <div
        className={`version-scrim ${closing ? 'is-closing' : ''}`}
        onMouseDown={close}
      />
      <section
        className={`compare-window ${closing ? 'is-closing' : ''}`}
        aria-label={t('compare.title')}
      >
        <WindowBar
          title={t('compare.title')}
          closeLabel={t('common.close')}
          onClose={close}
        />

        {shown.status === 'loading' ? (
          <div className="compare-loading" role="status">
            <Spinner size={18} />
            <span>{t('compare.loading')}</span>
          </div>
        ) : shown.status === 'error' ? (
          <div className="compare-state">
            <AlertTriangle size={22} aria-hidden="true" />
            <h3>{t('compare.failed')}</h3>
            <p className="selectable">{shown.error}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void start(shown.a, shown.b)}
            >
              {t('compare.retry')}
            </button>
          </div>
        ) : binary ? (
          <div className="compare-state">
            <AlertTriangle size={22} aria-hidden="true" />
            <h3>{t('compare.binary')}</h3>
            <p>{t('compare.binaryDesc')}</p>
          </div>
        ) : (
          <>
            <div className="compare-head">
              <SnapshotCard side="A" entry={leftEntry} />
              <button
                type="button"
                className="compare-swap"
                title={t('compare.swap')}
                aria-label={t('compare.swap')}
                onClick={() => setSwapped((value) => !value)}
              >
                <ArrowLeftRight size={15} aria-hidden="true" />
              </button>
              <SnapshotCard side="B" entry={rightEntry} />
            </div>

            {diff.raw ? (
              <div className="compare-notice">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>
                  {t('compare.rawNotice', {
                    size: formatBytes(
                      Math.max(leftResponse?.size ?? 0, rightResponse?.size ?? 0),
                    ),
                  })}
                </span>
              </div>
            ) : null}

            <div className="compare-tool">
              {zero ? (
                <span className="compare-zero">
                  <Check size={13} aria-hidden="true" />
                  {t('compare.zero')}
                </span>
              ) : (
                <>
                  <span
                    className="compare-stat add"
                    title={t('compare.addedTitle', { count: diff.added })}
                  >
                    +{diff.added}
                  </span>
                  <span
                    className="compare-stat del"
                    title={t('compare.removedTitle', { count: diff.removed })}
                  >
                    −{diff.removed}
                  </span>
                  <span
                    className="compare-stat eq"
                    title={t('compare.equalTitle', { count: diff.equal })}
                  >
                    {t('compare.unchanged', { count: diff.equal })}
                  </span>
                </>
              )}
              <span className="compare-tool-spacer" />
              <span className="compare-kind">
                <span
                  className={`compare-kind-dot ${diff.canonical ? 'json' : 'raw'}`}
                  aria-hidden="true"
                />
                {diff.canonical ? t('compare.bodyJson') : t('compare.bodyRaw')}
              </span>
              <div className="compare-toggle">
                <span>{t('compare.ignoreWhitespace')}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={ignoreWhitespace}
                  aria-label={t('compare.ignoreWhitespace')}
                  className={`compare-switch ${ignoreWhitespace ? 'on' : ''}`}
                  onClick={() => setIgnoreWhitespace((value) => !value)}
                />
              </div>
            </div>

            <div className="compare-col-heads">
              <div className="compare-col-head">
                <b>A</b>
                <span>{t('compare.snapshotAt', { time: relativeTime(leftEntry.at) })}</span>
              </div>
              <div className="compare-col-head">
                <b>B</b>
                <span>{t('compare.snapshotAt', { time: relativeTime(rightEntry.at) })}</span>
              </div>
            </div>

            <div className="compare-scroll">
              {diff.rows.map((row, index) => (
                <DiffRowView key={index} row={row} />
              ))}
            </div>

            <div className="compare-foot">
              <span className="compare-legend">
                <i className="l-add" aria-hidden="true" />
                {t('compare.legendAdded')}
              </span>
              <span className="compare-legend">
                <i className="l-del" aria-hidden="true" />
                {t('compare.legendRemoved')}
              </span>
              <span className="compare-legend">
                <i className="l-eq" aria-hidden="true" />
                {t('compare.legendEqual')}
              </span>
              <span className="compare-foot-note">{t('compare.note')}</span>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function isBinary(response: HttpResponse | null): boolean {
  return Boolean(response?.bodyBase64) && response?.bodyText === null;
}

function SnapshotCard({ side, entry }: { side: 'A' | 'B'; entry: HistoryEntry }) {
  const failed = entry.status === null || entry.status === 0;
  const tone = failed ? 'danger' : entry.status ? statusClass(entry.status) : 'neutral';
  return (
    <div className="compare-snap">
      <span className="compare-side" aria-hidden="true">
        {side}
      </span>
      <span className="compare-meta">
        <span className="compare-url" title={entry.url}>
          {entry.url}
        </span>
        <span className="compare-line">
          <span className={`compare-status ${tone}`}>
            {failed ? 'ERR' : entry.status ?? '—'}
          </span>
          {entry.timeMs !== null ? <span>{formatDuration(entry.timeMs)}</span> : null}
          {entry.size !== null ? <span>{formatBytes(entry.size)}</span> : null}
          <span>{relativeTime(entry.at)}</span>
        </span>
      </span>
      <MethodBadge method={entry.method} size="xs" />
    </div>
  );
}

function DiffRowView({ row }: { row: DiffRow }) {
  return (
    <div className={`compare-row ${row.kind}`}>
      <DiffCell line={row.left} side="left" />
      <DiffCell line={row.right} side="right" />
    </div>
  );
}

function DiffCell({ line, side }: { line: DiffLine | null; side: 'left' | 'right' }) {
  return (
    <div className={`compare-cell ${side} ${line ? '' : 'empty'}`}>
      <span className="compare-no">{line?.no ?? ''}</span>
      <span className="compare-code">{line?.text ?? ''}</span>
    </div>
  );
}