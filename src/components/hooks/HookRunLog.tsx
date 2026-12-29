import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  MinusCircle,
  Timer,
} from 'lucide-react';
import type { Hook, HookRun } from '../../types';
import { hookTimingSummary } from '../../lib/hooks';
import { maskSecretText, type VariableRenderContext } from '../request/VarRender';
import { useT, type MessageKey } from '../../i18n';

export const HOOK_TYPE_LABEL: Record<Hook['type'], MessageKey> = {
  script: 'hooks.type.script',
  request: 'hooks.type.request',
  extract: 'hooks.type.extract',
  oauth: 'hooks.type.oauth',
  delay: 'hooks.type.delay',
  set: 'hooks.type.set',
};

function ms(value: number): string {
  return `${Math.max(0, Math.round(value))} ms`;
}

function StatusIcon({ status }: { status: HookRun['status'] }) {
  if (status === 'ok') return <CheckCircle2 size={13} />;
  if (status === 'warn') return <AlertTriangle size={13} />;
  if (status === 'error') return <AlertTriangle size={13} />;
  return <MinusCircle size={13} />;
}

export function HookRunLog({
  runs,
  requestTimeMs,
  hooks,
  ctx,
}: {
  runs: HookRun[];
  requestTimeMs: number;
  hooks: Hook[];
  ctx?: VariableRenderContext;
}) {
  const t = useT();
  const mask = (value: string | null | undefined): string =>
    value ? (ctx ? maskSecretText(value, ctx) : value) : '';
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const summary = useMemo(() => hookTimingSummary(runs), [runs]);
  const total = requestTimeMs + summary.hookMs;
  const executed = runs.filter((run) => run.status !== 'skipped').length;
  const selected =
    runs.find((run) => run.key === selectedKey) ??
    runs.find((run) => run.status !== 'skipped') ??
    runs[0] ??
    null;
  const selectedHook = selected
    ? hooks.find((hook) => hook.id === selected.hookId) ?? null
    : null;

  const pre = runs.filter((run) => run.timing === 'pre');
  const post = runs.filter((run) => run.timing === 'post');

  if (!runs.length) {
    return (
      <div className="hook-log-empty">
        <CircleSlash size={20} />
        <b>{t('hooks.log.noRuns')}</b>
        <span>{t('hooks.log.noRunsDesc')}</span>
      </div>
    );
  }

  const renderRow = (run: HookRun, index: number) => (
    <button
      key={run.key}
      type="button"
      className={`hook-log-row ${run.status} ${selected?.key === run.key ? 'sel' : ''}`}
      onClick={() => setSelectedKey(run.key)}
    >
      <span className="hook-log-index">{index + 1}</span>
      <span className={`hook-log-state ${run.status}`}>
        <StatusIcon status={run.status} />
      </span>
      <span className="hook-log-main">
        <span className="hook-log-name">
          {run.name}
          <span className={`hook-tag ${run.type}`}>{t(HOOK_TYPE_LABEL[run.type])}</span>
          {run.global ? <span className="hook-tag global">{t('hooks.global')}</span> : null}
        </span>
        <span className="hook-log-msg">
          {run.status === 'skipped'
            ? t('hooks.log.disabled')
            : mask(run.error ?? run.message) || '—'}
        </span>
      </span>
      <span className="hook-log-times">
        <b>{run.status === 'skipped' ? '—' : ms(run.durationMs)}</b>
        <span>
          {run.status === 'skipped'
            ? t('hooks.log.notRun')
            : t('hooks.log.at', { ms: Math.round(run.offsetMs) })}
        </span>
      </span>
    </button>
  );

  return (
    <div className="hook-log">
      <div className="hook-log-summary">
        <div className="hook-log-summary-top">
          <span>{t('hooks.log.timeline')}</span>
          <span className="hook-log-total">
            <Timer size={11} />
            {t('hooks.log.total', { ms: Math.round(total) })}
          </span>
        </div>
        <div className="hook-log-bar" aria-hidden="true">
          <span className="pre" style={{ flex: Math.max(summary.preMs, 1) }} />
          <span className="req" style={{ flex: Math.max(requestTimeMs, 1) }} />
          <span className="post" style={{ flex: Math.max(summary.postMs, 1) }} />
        </div>
        <div className="hook-log-legend">
          <span>
            <i className="pre" />
            {t('hooks.log.preHooks')} <b>{ms(summary.preMs)}</b>
          </span>
          <span>
            <i className="req" />
            {t('hooks.log.request')} <b>{ms(requestTimeMs)}</b>
          </span>
          <span>
            <i className="post" />
            {t('hooks.log.postHooks')} <b>{ms(summary.postMs)}</b>
          </span>
          <span className="hook-log-count count-quiet">
            {t('hooks.log.summary', { count: executed, ms: Math.round(summary.hookMs) })}
          </span>
        </div>
      </div>

      <div className="hook-log-body">
        <div className="hook-log-timeline">
          <div className="hook-log-group">{t('hooks.pre')}</div>
          {pre.length ? (
            pre.map((run, index) => renderRow(run, index))
          ) : (
            <div className="hook-log-none">{t('hooks.log.noRuns')}</div>
          )}
          <div className="hook-log-divider">
            <span />
            {t('hooks.log.request')}
            <span />
          </div>
          <div className="hook-log-group">{t('hooks.post')}</div>
          {post.length ? (
            post.map((run, index) => renderRow(run, pre.length + index))
          ) : (
            <div className="hook-log-none">{t('hooks.log.noRuns')}</div>
          )}
        </div>

        <aside className="hook-log-detail">
          {selected ? (
            <>
              <div className="hook-log-detail-head">
                <b>{selected.name}</b>
                <span className={`hook-tag ${selected.type}`}>
                  {t(HOOK_TYPE_LABEL[selected.type])}
                </span>
              </div>
              <div className="hook-log-detail-sub">
                {selected.timing === 'pre' ? t('hooks.pre') : t('hooks.post')} ·{' '}
                {selected.status === 'skipped' ? t('hooks.log.notRun') : ms(selected.durationMs)}
              </div>

              {selected.error ? (
                <div className="hook-log-error">
                  <AlertTriangle size={13} />
                  <span>{mask(selected.error)}</span>
                </div>
              ) : null}

              {selected.writes?.length ? (
                <div className="hook-log-section">
                  <h5>{t('hooks.log.writes')}</h5>
                  {selected.writes.map((write) => (
                    <div className="hook-log-kv" key={write.key}>
                      <span>{write.key}</span>
                      <b>{mask(write.value) || '—'}</b>
                    </div>
                  ))}
                </div>
              ) : null}

              {selected.logs?.length ? (
                <div className="hook-log-section">
                  <h5>{t('hooks.log.console')}</h5>
                  <pre className="hook-log-console">{mask(selected.logs.join('\n'))}</pre>
                </div>
              ) : null}

              {selectedHook?.type === 'script' ? (
                <div className="hook-log-section">
                  <h5>{t('hooks.log.source')}</h5>
                  <pre className="hook-log-console">{selectedHook.script}</pre>
                </div>
              ) : null}

              {!selected.error &&
              !selected.writes?.length &&
              !selected.logs?.length &&
              selectedHook?.type !== 'script' ? (
                <p className="hook-log-note">
                  {selected.message ? mask(selected.message) : t('hooks.log.detailHint')}
                </p>
              ) : null}
            </>
          ) : (
            <p className="hook-log-note">{t('hooks.log.detailHint')}</p>
          )}
        </aside>
      </div>
    </div>
  );
}