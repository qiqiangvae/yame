import { formatDuration } from '../../lib/format';
import { hookTimingSummary } from '../../lib/hooks';
import type { HookRun, HttpResponse } from '../../types';
import { percentOf, timingValues } from './responseUtils';
import { useT } from '../../i18n';
import { HOOK_TYPE_LABEL } from '../hooks/HookRunLog';

interface ResponseTimingProps {
  response: HttpResponse;
  hookRuns?: HookRun[];
  startedAt?: number;
}

export function ResponseTiming({ response, hookRuns = [], startedAt }: ResponseTimingProps) {
  const t = useT();
  const { waiting, download, total: requestTotal } = timingValues(response);
  const activeRuns = hookRuns.filter((run) => run.status !== 'skipped');
  const preRuns = activeRuns.filter((run) => run.timing === 'pre');
  const postRuns = activeRuns.filter((run) => run.timing === 'post');
  const summary = hookTimingSummary(activeRuns);
  const total = requestTotal + summary.hookMs;
  const hasHooks = activeRuns.length > 0;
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
            aria-label={
              hasHooks
                ? t('response.timing.ariaHooks', {
                    pre: formatDuration(summary.preMs),
                    waiting: formatDuration(waiting),
                    download: formatDuration(download),
                    post: formatDuration(summary.postMs),
                  })
                : t('response.timing.aria', {
                    waiting: formatDuration(waiting),
                    download: formatDuration(download),
                  })
            }
          >
            {summary.preMs > 0 ? (
              <span
                className="response-timing-pre"
                style={{ width: `${percentOf(summary.preMs, total)}%` }}
              />
            ) : null}
            <span className="response-timing-wait" style={{ width: `${waitingPercent}%` }} />
            <span
              className="response-timing-down"
              style={{ width: `${downloadPercent}%` }}
            />
            {summary.postMs > 0 ? (
              <span
                className="response-timing-post"
                style={{ width: `${percentOf(summary.postMs, total)}%` }}
              />
            ) : null}
          </div>
          <div className="response-timing-legend">
            {summary.preMs > 0 ? (
              <span>
                <i className="response-legend-dot pre" aria-hidden="true" />
                {t('response.timing.preHooks')} <b>{formatDuration(summary.preMs)}</b>
              </span>
            ) : null}
            <span>
              <i className="response-legend-dot wait" aria-hidden="true" />
              {t('response.timing.waiting')} <b>{formatDuration(waiting)}</b>
            </span>
            <span>
              <i className="response-legend-dot down" aria-hidden="true" />
              {t('response.timing.download')} <b>{formatDuration(download)}</b>
            </span>
            {summary.postMs > 0 ? (
              <span>
                <i className="response-legend-dot post" aria-hidden="true" />
                {t('response.timing.postHooks')} <b>{formatDuration(summary.postMs)}</b>
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="response-timing-rows">
        {hasHooks ? (
          <>
            {preRuns.length ? (
              <>
                <div className="response-timing-group">
                  {t('response.timing.preHooks')}
                </div>
                {preRuns.map((run) => (
                  <HookRow key={run.key} run={run} total={total} />
                ))}
              </>
            ) : null}
            <div className="response-timing-group">{t('response.timing.requestStage')}</div>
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
            {postRuns.length ? (
              <>
                <div className="response-timing-group">
                  {t('response.timing.postHooks')}
                </div>
                {postRuns.map((run) => (
                  <HookRow key={run.key} run={run} total={total} />
                ))}
              </>
            ) : null}
            <div className="response-timing-group">{t('response.timing.total')}</div>
            <StageRow
              label={t('response.timing.allStages')}
              value={total}
              percent={total > 0 ? 100 : 0}
              tone="total"
            />
          </>
        ) : (
          <>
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
          </>
        )}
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

function HookRow({ run, total }: { run: HookRun; total: number }) {
  const t = useT();
  return (
    <div className="response-timing-row response-timing-hook-row">
      <span className="response-timing-label response-timing-hook-label">
        <span className="response-timing-hook-name" title={run.name}>
          {run.name}
        </span>
        <span className={`hook-tag ${run.type}`}>{t(HOOK_TYPE_LABEL[run.type])}</span>
      </span>
      <span className="response-timing-bar">
        <i className={run.timing} style={{ width: `${percentOf(run.durationMs, total)}%` }} />
      </span>
      <span className="response-timing-value">{formatDuration(run.durationMs)}</span>
    </div>
  );
}

function StageRow({
  label,
  value,
  percent,
  tone,
}: {
  label: string;
  value: number;
  percent: number;
  tone?: string;
}) {
  return (
    <div className="response-timing-row">
      <span className="response-timing-label">{label}</span>
      <span className="response-timing-bar">
        <i className={tone} style={{ width: `${percent}%` }} />
      </span>
      <span className="response-timing-value">{formatDuration(value)}</span>
    </div>
  );
}