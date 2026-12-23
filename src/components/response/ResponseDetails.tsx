import {
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { formatDuration } from '../../lib/format';
import { useApp } from '../../store';
import type { HttpResponse } from '../../types';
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
  onCopyHeader: (key: string, value: string) => void;
  startedAt?: number;
}

export function ResponseDetails({
  response,
  overlay,
  onCopyHeader,
  startedAt,
}: ResponseDetailsProps) {
  const t = useT();
  const responseDetailsWidth = useApp((state) => state.config.ui.responseDetailsWidth);
  const patchConfig = useApp((state) => state.patchConfig);
  const [dragging, setDragging] = useState(false);
  const { waiting, download, total } = timingValues(response);
  const headers = response.headers;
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
        <span>{t('response.details.headers')}</span>
        <span className="response-details-count">{headers.length}</span>
        <span className="response-details-line" />
      </div>
      {headers.length > 0 ? (
        <div className="response-header-list">
          {headers.map(([key, value], index) => (
            <button
              key={`${key}-${index}`}
              type="button"
              className="response-header-row"
              onClick={() => onCopyHeader(key, value)}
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
        <span className="response-details-count">{formatDuration(total)}</span>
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