import { formatDuration } from '../../lib/format';
import type { HttpResponse } from '../../types';
import { percentOf, timingValues } from './responseUtils';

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
  const { waiting, download, total } = timingValues(response);
  const headers = response.headers;

  return (
    <aside
      className={`response-details ${overlay ? 'is-overlay' : ''}`}
      aria-label="Response details"
    >
      <div className="response-details-head">
        <span>Headers</span>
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
              aria-label={`Copy header ${key}`}
            >
              <span className="response-header-key">{key}</span>
              <span className="response-header-value">{value}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="response-details-empty">No response headers.</p>
      )}

      <div className="response-details-head response-timing-head">
        <span>Timing</span>
        <span className="response-details-count">{formatDuration(total)}</span>
        <span className="response-details-line" />
      </div>
      <div className="response-timing-compact">
        <TimingRow label="Waiting" value={waiting} percent={percentOf(waiting, total)} />
        <TimingRow
          label="Download"
          value={download}
          percent={percentOf(download, total)}
        />
        <TimingRow label="Total" value={total} percent={total > 0 ? 100 : 0} />
      </div>

      <div className="response-conn">
        <div className="response-conn-row">
          <span>URL</span>
          <b title={response.finalUrl || undefined}>{response.finalUrl || '—'}</b>
        </div>
        <div className="response-conn-row">
          <span>HTTP</span>
          <b>{response.httpVersion || '—'}</b>
        </div>
        {startedAt ? (
          <div className="response-conn-row">
            <span>Started</span>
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