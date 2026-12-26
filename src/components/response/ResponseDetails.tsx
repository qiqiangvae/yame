import {
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Copy, Eye, EyeOff, Info } from 'lucide-react';
import { formatDuration } from '../../lib/format';
import { deriveRequestHeaders, maskCookieHeader } from '../../lib/requestHeaders';
import { useApp } from '../../store';
import type { CookieJarReport, HttpResponse, KeyValue } from '../../types';
import { percentOf, timingValues } from './responseUtils';
import { useT } from '../../i18n';

const DEFAULT_DETAILS_WIDTH = 360;
const MIN_DETAILS_WIDTH = 220;
const MAX_DETAILS_WIDTH = 640;

function clampWidth(width: number): number {
  return Math.round(Math.min(MAX_DETAILS_WIDTH, Math.max(MIN_DETAILS_WIDTH, width)));
}

interface ResponseDetailsProps {
  response: HttpResponse;
  overlay: boolean;
  requestHeaders: KeyValue[] | null;
  cookieJar?: CookieJarReport | null;
  onCopyHeader: (
    key: string,
    value: string,
    source: 'response' | 'request',
  ) => void;
  startedAt?: number;
}

export function ResponseDetails({
  response,
  overlay,
  requestHeaders,
  cookieJar,
  onCopyHeader,
  startedAt,
}: ResponseDetailsProps) {
  const t = useT();
  const responseDetailsWidth = useApp((state) => state.config.ui.responseDetailsWidth);
  const patchConfig = useApp((state) => state.patchConfig);
  const [dragging, setDragging] = useState(false);
  const [headerSide, setHeaderSide] = useState<'response' | 'request'>('response');
  const [revealedCookie, setRevealedCookie] = useState(false);
  const { waiting, download, total } = timingValues(response);
  const responseRows = response.headers;
  const requestView = useMemo(
    () => deriveRequestHeaders(requestHeaders, cookieJar),
    [requestHeaders, cookieJar],
  );
  const requestRows = requestView.rows;
  const activeSide =
    headerSide === 'request' && requestHeaders !== null ? 'request' : 'response';
  const width = clampWidth(responseDetailsWidth);

  const setWidth = (next: number) => {
    patchConfig({ ui: { responseDetailsWidth: clampWidth(next) } });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const aside = event.currentTarget.nextElementSibling as HTMLElement | null;
    if (!aside) return;
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    setDragging(true);
    document.body.classList.add('response-details-resizing');

    // Resize via the CSS variable; persist once on release so dragging does
    // not re-render the response panel on every pointer move.
    const onMove = (moveEvent: PointerEvent) => {
      latest = clampWidth(startWidth - (moveEvent.clientX - startX));
      aside.style.setProperty('--response-details-width', `${latest}px`);
    };
    const onUp = () => {
      setDragging(false);
      document.body.classList.remove('response-details-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (latest !== width) {
        patchConfig({ ui: { responseDetailsWidth: latest } });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setWidth(width + 8);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setWidth(width - 8);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setWidth(DEFAULT_DETAILS_WIDTH);
    }
  };

  return (
    <>
      {!overlay ? (
        <div
          className={`response-details-resizer ${dragging ? 'dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('response.details.resize')}
          aria-valuemin={MIN_DETAILS_WIDTH}
          aria-valuemax={MAX_DETAILS_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          title={t('response.details.resizeHint')}
          onPointerDown={onPointerDown}
          onDoubleClick={() => setWidth(DEFAULT_DETAILS_WIDTH)}
          onKeyDown={onKeyDown}
        />
      ) : null}
      <aside
        className={`response-details ${overlay ? 'is-overlay' : ''}`}
        style={{ '--response-details-width': `${width}px` } as CSSProperties}
        aria-label={t('response.details.aria')}
      >
      <div className="response-details-head">
        <div
          className="details-switch"
          role="group"
          aria-label={t('response.details.switchAria')}
        >
          <button
            type="button"
            aria-pressed={activeSide === 'response'}
            className={activeSide === 'response' ? 'on' : ''}
            onClick={() => setHeaderSide('response')}
          >
            {t('response.details.headers')}
            <span className="response-details-count count-pill">{responseRows.length}</span>
          </button>
          <button
            type="button"
            aria-pressed={activeSide === 'request'}
            className={activeSide === 'request' ? 'on' : ''}
            disabled={requestHeaders === null}
            onClick={() => setHeaderSide('request')}
          >
            {t('response.details.requestHeaders')}
            <span className="response-details-count count-pill">{requestRows.length}</span>
          </button>
        </div>
        <span className="response-details-line" />
      </div>
      {activeSide === 'request' ? (
        <>
          {requestView.manualCookie ? (
            <div className="response-header-note">
              <Info size={12} aria-hidden="true" />
              <span>{t('response.details.manualCookieNote')}</span>
            </div>
          ) : null}
          {requestRows.length > 0 ? (
            <div className="response-header-list">
              {requestRows.map((row, index) =>
                row.source === 'jar' ? (
                  <div
                    key={`jar-${index}`}
                    className="response-header-row is-derived"
                  >
                    <span className="response-header-key response-header-key-row">
                      <span>
                        {row.key}
                        <span className="response-header-tag jar">
                          {t('response.details.cookieJar')}
                        </span>
                      </span>
                      <span className="response-header-row-actions">
                        <button
                          type="button"
                          className="response-header-action"
                          aria-pressed={revealedCookie}
                          aria-label={t(
                            revealedCookie
                              ? 'response.details.hideCookieValue'
                              : 'response.details.showCookieValue',
                          )}
                          title={t(
                            revealedCookie
                              ? 'response.details.hideCookieValue'
                              : 'response.details.showCookieValue',
                          )}
                          onClick={() => setRevealedCookie((value) => !value)}
                        >
                          {revealedCookie ? <EyeOff size={12} /> : <Eye size={12} />}
                        </button>
                        <button
                          type="button"
                          className="response-header-action"
                          onClick={() => onCopyHeader(row.key, row.value, 'request')}
                          title={t('response.details.copyRequestHeader', { key: row.key })}
                          aria-label={t('response.details.copyRequestHeader', { key: row.key })}
                        >
                          <Copy size={12} />
                        </button>
                      </span>
                    </span>
                    <span
                      className="response-header-value"
                      title={`${row.key}: ${maskCookieHeader(row.value, row.secretNames ?? [], false)}`}
                    >
                      {maskCookieHeader(row.value, row.secretNames ?? [], revealedCookie)}
                    </span>
                  </div>
                ) : (
                  <button
                    key={`${row.key}-${index}`}
                    type="button"
                    className="response-header-row"
                    onClick={() => onCopyHeader(row.key, row.value, 'request')}
                    title={`${row.key}: ${row.value}`}
                    aria-label={t('response.details.copyRequestHeader', { key: row.key })}
                  >
                    <span className="response-header-key">
                      <span>
                        {row.key}
                        {row.source === 'manual' ? (
                          <span className="response-header-tag manual">
                            {t('response.details.manual')}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="response-header-value">{row.value}</span>
                  </button>
                ),
              )}
            </div>
          ) : (
            <p className="response-details-empty">
              {t('response.details.emptyRequestHeaders')}
            </p>
          )}
        </>
      ) : responseRows.length > 0 ? (
        <div className="response-header-list">
          {responseRows.map(([key, value], index) => (
            <button
              key={`${key}-${index}`}
              type="button"
              className="response-header-row"
              onClick={() => onCopyHeader(key, value, 'response')}
              title={`${key}: ${value}`}
              aria-label={t('response.details.copyHeader', { key })}
            >
              <span className="response-header-key">{key}</span>
              <span className="response-header-value">{value}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="response-details-empty">{t('response.details.emptyHeaders')}</p>
      )}

      <div className="response-details-head response-timing-head">
        <span>{t('response.details.timing')}</span>
        <span className="response-details-count count-pill">{formatDuration(total)}</span>
        <span className="response-details-line" />
      </div>
      <div className="response-timing-compact">
        <TimingRow
          label={t('response.timing.waiting')}
          value={waiting}
          percent={percentOf(waiting, total)}
        />
        <TimingRow
          label={t('response.timing.download')}
          value={download}
          percent={percentOf(download, total)}
        />
        <TimingRow
          label={t('response.timing.total')}
          value={total}
          percent={total > 0 ? 100 : 0}
        />
      </div>

      <div className="response-conn">
        <div className="response-conn-row">
          <span>{t('response.details.url')}</span>
          <b title={response.finalUrl || undefined}>{response.finalUrl || '—'}</b>
        </div>
        <div className="response-conn-row">
          <span>{t('response.details.http')}</span>
          <b>{response.httpVersion || '—'}</b>
        </div>
        {startedAt ? (
          <div className="response-conn-row">
            <span>{t('response.details.started')}</span>
            <b>{new Date(startedAt).toLocaleTimeString()}</b>
          </div>
        ) : null}
      </div>
      </aside>
    </>
  );
}

function TimingRow({
  label,
  value,
  percent,
}: {
  label: string;
  value: number;
  percent: number;
}) {
  return (
    <div className="response-timing-row">
      <span className="response-timing-label">{label}</span>
      <span className="response-timing-bar">
        <i style={{ width: `${percent}%` }} />
      </span>
      <span className="response-timing-value">{formatDuration(value)}</span>
    </div>
  );
}