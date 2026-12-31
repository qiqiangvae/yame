import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import { useApp } from '../../store';
import { IconButton, Spinner } from '../ui';
import { useT } from '../../i18n';
import type { BatchRunItem, BatchRunStatus } from '../../types';

function formatDuration(value: number): string {
  const ms = Math.max(0, Math.round(value));
  if (ms >= 60_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

function StatusIcon({ status }: { status: BatchRunStatus }) {
  if (status === 'running') return <Spinner size={12} />;
  if (status === 'ok') return <CheckCircle2 size={13} />;
  if (status === 'failed') return <XCircle size={13} />;
  if (status === 'skipped') return <MinusCircle size={13} />;
  return <Circle size={13} />;
}

/**
 * Non-modal dock for a folder batch run. It never covers the app: there is no
 * backdrop, and clicks pass through everywhere outside the panel.
 */
export function BatchRunDock() {
  const t = useT();
  const run = useApp((state) => state.batchRun);
  const stopBatchRun = useApp((state) => state.stopBatchRun);
  const dismissBatchRun = useApp((state) => state.dismissBatchRun);
  const openRequest = useApp((state) => state.openRequest);
  const [collapsed, setCollapsed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const listRef = useRef<HTMLDivElement>(null);

  const running = run?.status === 'running';

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running]);

  // A new batch always opens expanded so its rows are visible.
  useEffect(() => {
    if (run?.id) setCollapsed(false);
  }, [run?.id]);

  const runningIndex = useMemo(
    () => run?.items.findIndex((item) => item.status === 'running') ?? -1,
    [run],
  );

  useEffect(() => {
    if (collapsed || runningIndex < 0) return;
    const frame = window.requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-batch-index="${runningIndex}"]`,
      );
      row?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [collapsed, runningIndex]);

  if (!run) return null;

  const counts = { pending: 0, running: 0, ok: 0, failed: 0, skipped: 0 };
  for (const item of run.items) counts[item.status] += 1;
  const total = run.items.length;
  const settled = total - counts.pending - counts.running;
  const progress = total ? Math.round((settled / total) * 100) : 0;
  const done = settled;
  const endAt = run.finishedAt ?? now;
  const elapsed = formatDuration(Math.max(0, endAt - run.startedAt));
  const progressText = t('batch.progress', { done, total });
  const statusLabel = running
    ? t('batch.running')
    : run.status === 'stopped'
      ? t('batch.stopped')
      : t('batch.done');
  const modeLabel = run.mode === 'continue' ? t('batch.modeContinue') : t('batch.modeStop');

  const statusLabelFor = (status: BatchRunStatus) => {
    if (status === 'ok') return t('batch.statusOk');
    if (status === 'failed') return t('batch.statusFailed');
    if (status === 'running') return t('batch.statusRunning');
    if (status === 'skipped') return t('batch.statusSkipped');
    return t('batch.statusPending');
  };

  const summary = t('batch.summary', {
    count: total,
    passed: counts.ok,
    failed: counts.failed,
    skipped: counts.skipped,
    duration: elapsed,
  });

  const row = (item: BatchRunItem, index: number) => (
    <button
      // The status is part of the key so a row that just finished remounts and
      // replays its settle animation; React would otherwise reuse the node and
      // the CSS animation would never restart.
      key={`${item.flowId}-${index}-${item.status}`}
      type="button"
      className={`batch-row ${item.status}`}
      data-batch-index={index}
      title={item.error ?? item.path ?? item.name}
      aria-label={t('batch.openFlow', { name: item.name })}
      onClick={() => openRequest(item.flowId)}
    >
      <span className={`batch-dot ${item.status}`} aria-hidden="true">
        <StatusIcon status={item.status} />
      </span>
      <span className="batch-row-main">
        <span className="batch-row-top">
          <span className="batch-row-name">{item.name}</span>
          <span className="batch-row-time">
            {item.durationMs === undefined ? '' : formatDuration(item.durationMs)}
          </span>
        </span>
        {item.status === 'failed' && item.error ? (
          <span className="batch-row-error" title={item.error}>
            {item.error}
          </span>
        ) : (
          <span className="batch-row-path">{item.path}</span>
        )}
      </span>
      {/* Text label keeps status readable without relying on colour alone. */}
      <span className="batch-row-state">{statusLabelFor(item.status)}</span>
    </button>
  );

  return (
    <aside
      className={`batch-dock ${collapsed ? 'is-collapsed' : ''}`}
      aria-label={`${t('batch.title')} · ${run.containerName}`}
    >
      <header className="batch-head">
        <span className={`batch-head-icon ${run.mode}`} aria-hidden="true">
          {running ? (
            <Spinner size={13} />
          ) : counts.failed ? (
            <XCircle size={14} />
          ) : run.status === 'stopped' ? (
            <MinusCircle size={14} />
          ) : (
            <CheckCircle2 size={14} />
          )}
        </span>
        <span className="batch-head-main">
          <span className="batch-head-title">
            <b>{t('batch.title')}</b>
            <span className="batch-head-name" title={run.containerName}>
              {run.containerName}
            </span>
          </span>
          {collapsed ? null : (
            <span className="batch-head-sub">
              <span className={`batch-mode ${run.mode}`}>{modeLabel}</span>
              <span className="batch-progress-text" aria-live="polite">
                {progressText}
              </span>
              <span className="batch-elapsed">{elapsed}</span>
            </span>
          )}
        </span>
        {collapsed ? (
          <span className="batch-pill-text" aria-live="polite">
            {t('batch.title')} {progressText}
          </span>
        ) : null}
        <IconButton
          size="sm"
          label={collapsed ? t('batch.expand') : t('batch.collapse')}
          icon={collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        />
      </header>

      {collapsed ? null : (
        <>
          <div
            className={`batch-bar ${run.status}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={settled}
            aria-label={progressText}
          >
            <span className="batch-bar-fill" style={{ width: `${progress}%` }} />
          </div>
          <div className="batch-list" ref={listRef}>
            {run.items.map(row)}
          </div>
        </>
      )}

      <footer className="batch-foot">
        {running ? (
          <button
            type="button"
            className="btn btn-ghost batch-stop"
            aria-label={t('batch.stop')}
            title={t('batch.stop')}
            onClick={stopBatchRun}
          >
            <XCircle size={13} />
            <span>{t('batch.stop')}</span>
          </button>
        ) : (
          <>
            <span className="batch-summary" aria-live="polite" title={summary}>
              <span className={counts.failed ? 'bad' : ''}>{summary}</span>
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              aria-label={t('batch.close')}
              title={t('batch.close')}
              onClick={dismissBatchRun}
            >
              {t('batch.close')}
            </button>
          </>
        )}
      </footer>
    </aside>
  );
}