import { formatDuration } from '../../lib/format';
import type { HttpResponse } from '../../types';
import { percentOf, timingValues } from './responseUtils';

interface ResponseTimingProps {
  response: HttpResponse;
  startedAt?: number;
}

export function ResponseTiming({ response, startedAt }: ResponseTimingProps) {
  const { waiting, download, total } = timingValues(response);
  const waitingPercent = percentOf(waiting, total);
  const downloadPercent = percentOf(download, total);

  return (
    <div className="response-timing-tab">
      <div className="response-timing-hero">
        <div className="response-timing-total">
          <span>Total time</span>
          <b>{formatDuration(total)}</b>
        </div>
        <div className="response-timing-stack-wrap">
          <div
            className="response-timing-stack"
            role="img"
            aria-label={`Waiting ${formatDuration(waiting)}, download ${formatDuration(
              download,
            )}`}
          >
            <span
              className="response-timing-wait"
              style={{ width: `${waitingPercent}%` }}
            />
            <span
              className="response-timing-down"
              style={{ width: `${downloadPercent}%` }}
            />
          </div>
          <div className="response-timing-legend">
            <span>
              <i className="response-legend-dot wait" aria-hidden="true" />
              Waiting <b>{formatDuration(waiting)}</b>
            </span>
            <span>
              <i className="response-legend-dot down" aria-hidden="true" />
              Download <b>{formatDuration(download)}</b>
            </span>
          </div>
        </div>
      </div>

      <div className="response-timing-rows">
        <StageRow
          label="Waiting (TTFB)"
          value={waiting}
          percent={waitingPercent}
        />
        <StageRow label="Download" value={download} percent={downloadPercent} />
        <StageRow label="Total" value={total} percent={total > 0 ? 100 : 0} />
      </div>

      <div className="response-conn response-conn-wide">
        <div className="response-conn-row">
          <span>Final URL</span>
          <b title={response.finalUrl || undefined}>{response.finalUrl || '—'}</b>
        </div>
        <div className="response-conn-row">
          <span>HTTP version</span>
          <b>{response.httpVersion || '—'}</b>
        </div>
        {startedAt ? (
          <div className="response-conn-row">
            <span>Started</span>
            <b>{new Date(startedAt).toLocaleTimeString()}</b>
          </div>
        ) : null}
      </div>

      <p className="response-timing-note">
        Waiting is measured to the first response byte; download covers the rest of the
        body transfer. DNS and TLS phases are not reported by the client.
      </p>
    </div>
  );
}

function StageRow({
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