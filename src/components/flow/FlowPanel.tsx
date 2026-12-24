import { useEffect, useMemo, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Circle,
  FolderPlus,
  MinusCircle,
  Send,
  TriangleAlert,
  XCircle,
} from 'lucide-react';
import { useApp } from '../../store';
import { findRequest, nodePathNames } from '../../lib/tree';
import { contentTypeKind } from '../../lib/format';
import { api } from '../../api';
import { ResponseBody } from '../response/ResponseBody';
import {
  makeSaveFileName,
  prettyBody,
  saveExtensionFor,
} from '../response/responseUtils';
import { HookRunLog } from '../hooks/HookRunLog';
import { RequestPicker } from '../hooks/RequestPicker';
import { MethodBadge, Spinner } from '../ui';
import { useT } from '../../i18n';
import type { FlowNode, FlowStepRun, HttpResponse } from '../../types';

function StepStateIcon({ status }: { status: FlowStepRun['status'] }) {
  if (status === 'ok') return <CheckCircle2 size={13} />;
  if (status === 'failed') return <XCircle size={13} />;
  if (status === 'running') return <Spinner size={12} />;
  if (status === 'skipped') return <MinusCircle size={13} />;
  return <Circle size={13} />;
}

function formatMs(value: number): string {
  return `${Math.max(0, Math.round(value))} ms`;
}

function formatDuration(value: number): string {
  const ms = Math.max(0, Math.round(value));
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

function useStoredRatio(key: string, initial: number) {
  const [value, setValue] = useState(() => {
    const raw = Number(window.localStorage.getItem(key));
    return raw > 0 && raw < 1 ? raw : initial;
  });
  useEffect(() => {
    window.localStorage.setItem(key, String(value));
  }, [key, value]);
  return [value, setValue] as const;
}

export function FlowPanel({ flow }: { flow: FlowNode }) {
  const t = useT();
  const data = useApp((state) => state.data);
  const run = useApp((state) => state.flowRuns[flow.id]);
  const runFlow = useApp((state) => state.runFlow);
  const stopFlow = useApp((state) => state.stopFlow);
  const updateFlow = useApp((state) => state.updateFlow);
  const toast = useApp((state) => state.toast);
  const [selected, setSelected] = useState(0);
  const [nameDraft, setNameDraft] = useState(flow.name);
  const [now, setNow] = useState(() => Date.now());
  const [split, setSplit] = useStoredRatio('yame.flow.split', 0.62);
  const splitRef = useRef<HTMLDivElement>(null);
  const [hookRatio, setHookRatio] = useStoredRatio('yame.flow.hookRatio', 0.45);
  const detailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setNameDraft(flow.name);
  }, [flow.id]);

  useEffect(() => {
    const name = nameDraft.trim();
    if (!name || name === flow.name) return;
    const timer = window.setTimeout(() => {
      void updateFlow(flow.id, { name });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [nameDraft, flow.name, flow.id, updateFlow]);

  const allHooks = useMemo(() => {
    const step = flow.steps[selected];
    const request = data && step ? findRequest(data.tree, step.requestId) : null;
    return [...(data?.hooks ?? []), ...(request?.hooks ?? [])];
  }, [data, flow.steps, selected]);

  const running = run?.status === 'running';
  const path = data ? nodePathNames(data.tree, flow.id).join(' / ') : '';

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (run?.status !== 'running') return;
    const active = run.steps.findIndex((step) => step.status === 'running');
    if (active >= 0) setSelected(active);
  }, [run]);

  useEffect(() => {
    if (selected >= flow.steps.length) setSelected(Math.max(0, flow.steps.length - 1));
  }, [flow.steps.length, selected]);

  const startSplitDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const rect = container.getBoundingClientRect();
    const previousSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    const onMove = (move: PointerEvent) => {
      const ratio = (move.clientX - rect.left) / rect.width;
      setSplit(Math.min(0.8, Math.max(0.25, ratio)));
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = previousSelect;
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  };

  const startHookDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = detailRef.current;
    if (!container) return;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const rect = container.getBoundingClientRect();
    const previousSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    const onMove = (move: PointerEvent) => {
      const ratio = (move.clientY - rect.top) / rect.height;
      setHookRatio(Math.min(0.75, Math.max(0.15, ratio)));
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = previousSelect;
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  };

  const addStep = (requestId: string) => {
    if (!requestId) return;
    void updateFlow(flow.id, {
      steps: [...flow.steps, { requestId }],
    });
    setSelected(flow.steps.length);
  };

  const removeStep = (index: number) => {
    void updateFlow(flow.id, {
      steps: flow.steps.filter((_, itemIndex) => itemIndex !== index),
    });
  };

  const moveStep = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= flow.steps.length) return;
    const steps = [...flow.steps];
    const [moved] = steps.splice(index, 1);
    steps.splice(target, 0, moved);
    void updateFlow(flow.id, { steps });
    setSelected(target);
  };

  const runState = run?.steps ?? [];
  const selectedStep: FlowStepRun | undefined = runState[selected];
  const configuredStep = flow.steps[selected];
  const selectedRequest = configuredStep
    ? findRequest(data?.tree ?? [], configuredStep.requestId)
    : null;
  const selectedRuns = selectedStep?.hooks ?? [];
  const stepStates = flow.steps.map((_, index) => runState[index]?.status ?? 'idle');
  const okCount = stepStates.filter((status) => status === 'ok').length;
  const total = flow.steps.length;
  const runningIndex = stepStates.findIndex((status) => status === 'running');
  const failedIndex = stepStates.findIndex((status) => status === 'failed');
  const endAt = run?.finishedAt ?? now;
  const seconds = run?.startedAt
    ? ((Math.max(0, endAt - run.startedAt)) / 1000).toFixed(1)
    : null;

  let railTitle = t('flow.railIdle', { count: total });
  let railState = t('flow.railIdleState');
  let railTime = '';
  let railBad = false;
  if (run?.status === 'running') {
    railTitle = t('flow.railPassed', { count: okCount, total });
    railState =
      runningIndex >= 0
        ? t('flow.railRunningStep', { index: runningIndex + 1 })
        : t('flow.railRunning');
    railTime = seconds ? t('flow.railElapsed', { seconds }) : '';
  } else if (run?.status === 'ok') {
    railTitle = t('flow.railPassed', { count: okCount, total });
    railState = t('flow.railAllOk');
    railTime = seconds ? t('flow.railElapsedTotal', { seconds }) : '';
  } else if (run?.status === 'failed') {
    railTitle = t('flow.railPassed', { count: okCount, total });
    railState =
      failedIndex >= 0
        ? t('flow.railFailedStep', { index: failedIndex + 1 })
        : t('flow.railFailed');
    railBad = true;
    railTime = seconds ? t('flow.railElapsedTotal', { seconds }) : '';
  }

  return (
    <section className="flow-panel">
      <header className="request-head flow-head">
        <div className="request-title">
          <input
            className="request-name-input"
            style={{ width: `${Math.min(Math.max(nameDraft.length + 1, 16), 40)}ch` }}
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={() => {
              const name = nameDraft.trim();
              if (name && name !== flow.name) void updateFlow(flow.id, { name });
            }}
            placeholder={t('flow.namePlaceholder')}
            spellCheck={false}
            aria-label={t('flow.nameAria')}
          />
          {path ? (
            <span className="request-path" title={path}>
              {path}
            </span>
          ) : null}
        </div>
      </header>
      <div className="request-url-row flow-toolbar">
        <div className="flow-rail">
          <div className="flow-rail-top">
            <b>{railTitle}</b>
            <span className={railBad ? 'bad' : ''}>{railState}</span>
            <span className="flow-rail-spacer" />
            <span className="flow-rail-time">{railTime}</span>
          </div>
          <div className="flow-rail-bar">
            {flow.steps.map((_, index) => {
              const stepRun = runState[index];
              const showMs =
                stepRun && (stepRun.status === 'ok' || stepRun.status === 'failed');
              const request = data ? findRequest(data.tree, flow.steps[index].requestId) : null;
              return (
                <span
                  key={index}
                  className="flow-rail-col"
                  title={`${index + 1}. ${request?.name ?? flow.steps[index].requestId}${
                    showMs ? ` · ${formatDuration(stepRun.durationMs)}` : ''
                  }`}
                >
                  <span className={`flow-rail-seg ${stepStates[index]}`} />
                  <span className="flow-rail-ms">
                    {showMs && stepRun.durationMs > 0
                      ? formatDuration(stepRun.durationMs)
                      : ''}
                  </span>
                </span>
              );
            })}
          </div>
        </div>
        <button
          type="button"
          className={`send-btn ${running ? 'cancel' : ''}`}
          disabled={!running && !flow.steps.length}
          title={running ? t('flow.stopTitle') : t('flow.runTitle')}
          aria-label={running ? t('flow.stop') : t('flow.run')}
          onClick={() => {
            if (running) stopFlow(flow.id);
            else void runFlow(flow.id);
          }}
        >
          {running ? (
            <>
              <Spinner size={13} />
              <span>{t('flow.stop')}</span>
            </>
          ) : (
            <>
              <Send size={14} />
              <span>{t('flow.run')}</span>
            </>
          )}
        </button>
      </div>

      <div className="flow-body">
        <div className="flow-steps">
          <div className="flow-steps-head">
            <span>{t('flow.steps')}</span>
            <b>{t('flow.stepCount', { count: flow.steps.length })}</b>
          </div>
          {flow.steps.length ? (
            flow.steps.map((step, index) => {
              const stepRun = runState[index];
              const request = findRequest(data?.tree ?? [], step.requestId);
              const status = stepRun?.status ?? 'idle';
              return (
                <div
                  key={`${step.requestId}-${index}`}
                  className={`flow-step ${status} ${index === selected ? 'sel' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelected(index)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelected(index);
                    }
                  }}
                >
                  <span className={`flow-step-state ${status}`}>
                    <StepStateIcon status={status} />
                  </span>
                  <span className="flow-step-main">
                    <span className="flow-step-name">
                      {request?.name ?? step.requestId}
                    </span>
                    <span className="flow-step-sub">
                      {request ? (
                        <MethodBadge method={request.method} size="xs" />
                      ) : null}
                      {stepRun?.status === 'running'
                        ? t('flow.running')
                        : stepRun?.status === 'failed'
                          ? (stepRun.error ?? t('flow.failed'))
                          : stepRun?.status === 'skipped'
                            ? t('flow.skipped')
                            : request
                              ? request.url
                              : t('flow.requestMissing', { id: step.requestId })}
                    </span>
                  </span>
                  <span className="flow-step-time">
                    {stepRun && stepRun.durationMs
                      ? formatMs(stepRun.durationMs)
                      : stepRun?.status === 'ok'
                        ? formatMs(0)
                        : ''}
                  </span>
                  <span className="flow-step-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('flow.moveUp')}
                      title={t('flow.moveUp')}
                      disabled={index === 0}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveStep(index, -1);
                      }}
                    >
                      <ArrowUp size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('flow.moveDown')}
                      title={t('flow.moveDown')}
                      disabled={index === flow.steps.length - 1}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveStep(index, 1);
                      }}
                    >
                      <ArrowDown size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('common.delete')}
                      title={t('common.delete')}
                      onClick={(event) => {
                        event.stopPropagation();
                        removeStep(index);
                      }}
                    >
                      <XCircle size={11} />
                    </button>
                  </span>
                </div>
              );
            })
          ) : (
            <div className="flow-empty">
              <b>{t('flow.noSteps')}</b>
              <span>{t('flow.noStepsHint')}</span>
            </div>
          )}
          <div className="flow-add-step">
            <FolderPlus size={12} />
            <RequestPicker
              tree={data?.tree ?? []}
              value={null}
              onChange={(requestId) => addStep(requestId)}
            />
          </div>
        </div>

        <div className="flow-detail">
          {!configuredStep ? (
            <div className="flow-detail-empty">
              <b>{t('flow.selectStep')}</b>
              <span>{t('flow.selectStepHint')}</span>
            </div>
          ) : (
            <>
              <div className="flow-detail-head">
                <span className="flow-detail-index">
                  {t('flow.stepNumber', { index: selected + 1 })}
                </span>
                <b>{selectedRequest?.name ?? configuredStep.requestId}</b>
              </div>

              {!selectedStep || selectedStep.status === 'idle' ? (
                <div className="flow-detail-empty">
                  <b>{t('flow.notRun')}</b>
                  <span>{t('flow.notRunHint')}</span>
                </div>
              ) : selectedStep.status === 'skipped' ? (
                <div className="flow-detail-empty">
                  <b>{t('flow.skipped')}</b>
                  <span>{selectedStep.error ?? t('flow.skippedHint')}</span>
                </div>
              ) : (
                <>
                  {selectedStep.response ? (
                    <div className="flow-response-line">
                      {selectedRequest ? (
                        <MethodBadge method={selectedRequest.method} size="xs" />
                      ) : null}
                      <span className="flow-response-url">
                        {selectedStep.response.finalUrl}
                      </span>
                      <span className="flow-head-spacer" />
                      <span
                        className={`flow-status-pill ${
                          selectedStep.response.error ? 'r' : 'g'
                        }`}
                      >
                        {selectedStep.response.error
                          ? selectedStep.response.error.message
                          : `${selectedStep.response.status} ${selectedStep.response.statusText}`}
                      </span>
                      <span className="flow-response-meta">
                        {formatMs(selectedStep.response.timeMs)}
                      </span>
                    </div>
                  ) : null}

                  {selectedStep.error ? (
                    <div className="flow-error">
                      <TriangleAlert size={13} />
                      <span>{selectedStep.error}</span>
                    </div>
                  ) : null}
                </>
              )}

              {(() => {
                const showHooks =
                  selectedStep &&
                  selectedStep.status !== 'idle' &&
                  selectedStep.status !== 'skipped';
                return (
                  <div
                    className="flow-detail-panes"
                    ref={detailRef}
                    style={{
                      gridTemplateRows: showHooks
                        ? `${hookRatio}fr 7px ${1 - hookRatio}fr`
                        : '1fr',
                    }}
                  >
                    {showHooks ? (
                      <>
                        <div className="flow-hook-pane">
                          {selectedStep.hooks.length ? (
                            <HookRunLog
                              runs={selectedStep.hooks}
                              requestTimeMs={selectedStep.response?.timeMs ?? 0}
                              hooks={allHooks}
                            />
                          ) : (
                            <div className="flow-hook-none">{t('flow.noHooks')}</div>
                          )}
                        </div>
                        <div
                          className="flow-split-handle horizontal"
                          role="separator"
                          aria-orientation="horizontal"
                          onPointerDown={startHookDrag}
                        />
                      </>
                    ) : null}
                    <div
                      className="flow-split"
                      ref={splitRef}
                      style={{ gridTemplateColumns: `${split}fr 7px ${1 - split}fr` }}
                    >
                      <div className="flow-split-pane">
                        <div className="flow-sublabel">{t('flow.responseBody')}</div>
                        {selectedStep?.response ? (
                          <div className="flow-response-body-wrap">
                            <FlowResponseBody response={selectedStep.response} toast={toast} />
                          </div>
                        ) : (
                          <div className="flow-split-empty">{t('flow.noResponse')}</div>
                        )}
                      </div>
                      <div
                        className="flow-split-handle"
                        role="separator"
                        aria-orientation="vertical"
                        onPointerDown={startSplitDrag}
                      />
                      <div className="flow-split-pane">
                        <div className="flow-sublabel">
                          {t('flow.variables')}
                          <span>{t('flow.variablesNote')}</span>
                        </div>
                        {run && Object.keys(run.variables).length ? (
                          <div className="flow-var-grid">
                            {Object.entries(run.variables).map(([key, value]) => (
                              <div className="flow-var" key={key}>
                                <span className="k">{key}</span>
                                <span className={value ? 'v' : 'v muted'}>{value || '—'}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="flow-split-empty">{t('flow.noVariables')}</div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </>
          )}
        </div>
      </div>

    </section>
  );
}


function FlowResponseBody({
  response,
  toast,
}: {
  response: HttpResponse;
  toast: ReturnType<typeof useApp.getState>['toast'];
}) {
  const t = useT();
  const bodyText = response.bodyText ?? null;
  const hasTextBody = bodyText !== null && bodyText.length > 0;
  const kind = contentTypeKind(response.contentType ?? null);
  const parsed = useMemo(() => prettyBody(bodyText), [bodyText]);
  const jsonEligible = hasTextBody && (kind === 'json' || parsed?.ok === true);
  const displayText = hasTextBody
    ? jsonEligible && parsed?.ok
      ? parsed.text
      : bodyText
    : null;
  const hasBinaryBody = Boolean(response.bodyBase64);
  const saveExtension = saveExtensionFor(response, jsonEligible);

  const handleSave = async () => {
    const isBase64 = displayText === null && hasBinaryBody;
    const contents = isBase64 ? (response.bodyBase64 ?? '') : (displayText ?? '');
    try {
      const path = await save({
        defaultPath: makeSaveFileName(response.status, saveExtension),
        filters: [
          {
            name: t(`response.saveFilter.${saveExtension === 'json' ? 'json' : saveExtension === 'txt' ? 'text' : 'binary'}`),
            extensions: [saveExtension],
          },
        ],
      });
      if (!path) return;
      await api.writeExportFile(path, contents, isBase64);
      toast('success', t('response.saved'));
    } catch (error) {
      toast('error', t('response.saveFailed', { error: String(error) }));
    }
  };

  return (
    <ResponseBody
      response={response}
      displayText={displayText}
      jsonLanguage={jsonEligible}
      wrap={false}
      onSave={() => void handleSave()}
    />
  );
}
