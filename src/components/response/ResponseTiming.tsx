import { formatDuration } from '../../lib/format';
import type { HttpResponse } from '../../types';
import { percentOf, timingValues } from './responseUtils';
import { useT } from '../../i18n';

interface ResponseTimingProps {
  response: HttpResponse;
  startedAt?: number;
}

export function ResponseTiming({ response, startedAt }: ResponseTimingProps) {
  const t = useT();
  const { waiting, download, total } = timingValues(response);
  const waitingPercent = percentOf(waiting, total);
  const downloadPercent = percentOf(download, total);

  return (
    <div className="response-timing-tab">
      <div className="response-timing-hero">
        <div className="response-timing-total">
          <span>{t('response.timing.totalTime')}</span>
          <b>{formatDuration(total)}</b>
        </div>
        <div className="response-timing-stack-wrap">
          <div
            className="response-timing-stack"
            role="img"
            aria-label={t('response.timing.aria', {
              waiting: formatDuration(waiting),
              download: formatDuration(download),
            })}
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
              {t('response.timing.waiting')} <b>{formatDuration(waiting)}</b>
            </span>
            <span>
              <i className="response-legend-dot down" aria-hidden="true" />
              {t('response.timing.download')} <b>{formatDuration(download)}</b>
            </span>
          </div>
        </div>
      </div>

      <div className="response-timing-rows">
        <StageRow
          label={t('response.timing.waitingTtfb')}
          value={waiting}
          percent={waitingPercent}
        />
        <StageRow
          label={t('response.timing.download')}
          value={download}
          percent={downloadPercent}
        />
        <StageRow
          label={t('response.timing.total')}
          value={total}
          percent={total > 0 ? 100 : 0}
        />
      </div>

      <div className="response-conn response-conn-wide">
        <div className="response-conn-row">
          <span>{t('response.timing.finalUrl')}</span>
          <b title={response.finalUrl || undefined}>{response.finalUrl || '—'}</b>
        </div>
        <div className="response-conn-row">
          <span>{t('response.timing.httpVersion')}</span>
          <b>{response.httpVersion || '—'}</b>
        </div>
        {startedAt ? (
          <div className="response-conn-row">
            <span>{t('response.timing.started')}</span>
            <b>{new Date(startedAt).toLocaleTimeString()}</b>
          </div>
        ) : null}
      </div>

      <p className="response-timing-note">{t('response.timing.note')}</p>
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