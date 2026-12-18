import { formatDuration } from '../../lib/format';
import type { HttpResponse } from '../../types';
import { percentOf, timingValues } from './responseUtils';
import { useT } from '../../i18n';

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
  const { waiting, download, total } = timingValues(response);
  const headers = response.headers;

  return (
    <aside
      className={`response-details ${overlay ? 'is-overlay' : ''}`}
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