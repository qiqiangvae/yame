import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  FolderPlus,
  ListFilter,
  MinusCircle,
  Play,
  Search,
  Send,
  Terminal,
  TriangleAlert,
  X,
  XCircle,
} from 'lucide-react';
import { activeEnvironmentOf, useApp } from '../../store';
import { findRequest, nodePathNames } from '../../lib/tree';
import { formatBytes } from '../../lib/format';
import { isFormBodyKind, resolveRequestBodyDisplay } from '../../lib/body';
import { ResponseBody } from '../response/ResponseBody';
import {
  useResponseBodyModel,
  useResponseSave,
} from '../response/useResponseBody';
import { copyToClipboard } from '../../lib/clipboard';
import { buildCurlCommand } from '../../lib/curl';
import { HookRunLog } from '../hooks/HookRunLog';
import { RequestPicker } from '../hooks/RequestPicker';
import {
  SecretMaskedText,
  VariableText,
  maskSecretText,
  type VariableRenderContext,
} from '../request/VarRender';
import { enabledSecretKeys, enabledVariables } from '../../lib/wire';
import { AssertionRunList } from '../assertions/AssertionRunList';
import { assertionStats } from '../../lib/assertions';
import { CodeSurface, IconButton, MethodBadge, PinButton, SearchField, Spinner } from '../ui';
import { useT } from '../../i18n';
import {
  ContextMenu,
  type ContextMenuState,
} from '../sidebar/ContextMenu';
import type {
  Assertion,
  FlowNode,
  FlowRunMode,
  FlowStepRun,
  HttpResponse,
  SendRequestInput,
} from '../../types';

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
  const updateRequest = useApp((state) => state.updateRequest);
  const toast = useApp((state) => state.toast);
  const openRequest = useApp((state) => state.openRequest);
  const env = useApp((state) => activeEnvironmentOf(state));
  const revealedSecrets = useApp((state) => state.revealedSecrets);
  const toggleSecretVisibility = useApp((state) => state.toggleSecretVisibility);
  const envId = env?.id ?? '';
  const toggleReveal = useCallback(
    (key: string) => toggleSecretVisibility(envId, key),
    [envId, toggleSecretVisibility],
  );
  const envCtx = useMemo<VariableRenderContext>(
    () => ({
      envId,
      variables: enabledVariables(env),
      secretKeys: enabledSecretKeys(env),
      revealed: revealedSecrets,
      toggleReveal,
    }),
    [envId, env, revealedSecrets, toggleReveal],
  );
  const runCtx = useMemo<VariableRenderContext>(() => {
    const secretKeys = enabledSecretKeys(env);
    for (const key of run?.secretKeys ?? []) secretKeys.add(key);
    const variables = new Map<string, string>();
    if (run) {
      for (const [key, value] of Object.entries(run.variables)) variables.set(key, value);
    }
    return {
      envId,
      variables,
      secretKeys,
      revealed: revealedSecrets,
      toggleReveal,
      secretValues: run?.secretValues ?? [],
    };
  }, [
    envId,
    env,
    run?.variables,
    run?.secretKeys,
    run?.secretValues,
    revealedSecrets,
    toggleReveal,
  ]);
  const [selected, setSelected] = useState(0);
  const [paneTab, setPaneTab] = useState<'request' | 'response'>('response');
  const [requestHeadersOpen, setRequestHeadersOpen] = useState(false);
  const [responseHeadersOpen, setResponseHeadersOpen] = useState(false);
  const [hooksCollapsed, setHooksCollapsed] = useState(() => {
    const raw = window.localStorage.getItem('yame.flow.hooksCollapsed');
    return raw === null ? true : raw === '1';
  });
  const [nameDraft, setNameDraft] = useState(flow.name);
  const [now, setNow] = useState(() => Date.now());
  const [split, setSplit] = useStoredRatio('yame.flow.split', 0.62);
  const splitRef = useRef<HTMLDivElement>(null);
  const [hookRatio, setHookRatio] = useStoredRatio('yame.flow.hookRatio', 0.45);
  const detailRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('');
  const [assertOnly, setAssertOnly] = useState(false);
  // Step reordering is a drag, the same one the sidebar tree uses: the index
  // being dragged and the boundary the pointer is over (`after` = the line
  // sits under that row).
  const [dragStep, setDragStep] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<{ index: number; after: boolean } | null>(null);
  const [assertCollapsed, setAssertCollapsed] = useState(true);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [stepMenu, setStepMenu] = useState<ContextMenuState | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const stepsRef = useRef<HTMLDivElement>(null);
  const runSplitRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setNameDraft(flow.name);
    setFilter('');
    setAssertOnly(false);
    setRunMenuOpen(false);
    setStepMenu(null);
  }, [flow.id]);

  useEffect(() => {
    stepsRef.current?.scrollTo({ top: 0 });
  }, [filter, assertOnly]);

  useEffect(() => {
    if (!runMenuOpen) return;
    const onDown = (event: PointerEvent) => {
      if (!runSplitRef.current?.contains(event.target as Node)) setRunMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setRunMenuOpen(false);
      runSplitRef.current?.querySelector<HTMLElement>('.flow-run-caret')?.focus();
    };
    // A menu button moves focus into its menu, so arrows work right away.
    runSplitRef.current?.querySelector<HTMLElement>('.flow-run-option')?.focus();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [runMenuOpen]);

  useEffect(() => {
    window.localStorage.setItem(
      'yame.flow.hooksCollapsed',
      hooksCollapsed ? '1' : '0',
    );
  }, [hooksCollapsed]);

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

  const stepRows = useMemo(
    () =>
      flow.steps.map((step, index) => ({
        step,
        index,
        request: data ? findRequest(data.tree, step.requestId) : null,
      })),
    [flow.steps, data],
  );

  const filterTokens = useMemo(
    () => filter.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [filter],
  );

  const visibleRows = useMemo(() => {
    return stepRows.filter(({ step, request, index }) => {
      if (assertOnly) {
        const assertions = run?.steps[index]?.assertions ?? [];
        if (!assertions.some((item) => item.status === 'failed')) return false;
      }
      if (!filterTokens.length) return true;
      const haystack = `${request?.name ?? step.requestId} ${request?.method ?? ''} ${
        request?.url ?? ''
      }`.toLowerCase();
      return filterTokens.every((token) => haystack.includes(token));
    });
  }, [stepRows, filterTokens, assertOnly, run]);

  const filterActive = filterTokens.length > 0 || assertOnly;
  const anyAssertionFailure = (run?.steps ?? []).some((step) =>
    step.assertions.some((item) => item.status === 'failed'),
  );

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
    setFilter('');
  };

  const removeStep = (index: number) => {
    void updateFlow(flow.id, {
      steps: flow.steps.filter((_, itemIndex) => itemIndex !== index),
    });
  };

  /** `to` is an insertion slot in the pre-drag order; the drop line owns it. */
  const moveStepTo = (from: number, to: number) => {
    const steps = [...flow.steps];
    const [moved] = steps.splice(from, 1);
    const target = from < to ? to - 1 : to;
    if (target === from) return;
    steps.splice(target, 0, moved);
    void updateFlow(flow.id, { steps });
    setSelected(target);
  };

  const moveStep = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= flow.steps.length) return;
    moveStepTo(index, delta < 0 ? index - 1 : index + 2);
  };

  const endStepDrag = () => {
    setDragStep(null);
    setDropAt(null);
  };

  const onStepDragOver = (event: React.DragEvent<HTMLDivElement>, index: number) => {
    if (dragStep === null) return;
    // A row only owns its own two edges; hovering the dragged row itself has
    // no meaningful insertion point.
    if (index === dragStep) {
      setDropAt(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const after = rect.height ? (event.clientY - rect.top) / rect.height > 0.5 : false;
    setDropAt((current) =>
      current?.index === index && current.after === after ? current : { index, after },
    );
  };

  const onStepDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const from = dragStep;
    const at = dropAt;
    endStepDrag();
    if (from === null || !at) return;
    moveStepTo(from, at.after ? at.index + 1 : at.index);
  };

  /**
   * Above the first row and below the last one there is no row to hover, so
   * the list answers for its own two edges — otherwise dragging a step to the
   * very top or bottom loses the insertion line exactly where it matters.
   * `null` means the pointer is inside a row, which handles itself.
   */
  const dropAtForListEdge = (clientY: number) => {
    const rows = stepsRef.current?.querySelectorAll('.flow-step');
    if (!rows?.length) return null;
    const first = rows[0].getBoundingClientRect();
    const last = rows[rows.length - 1].getBoundingClientRect();
    const at =
      clientY < first.top + first.height / 2
        ? { index: visibleRows[0].index, after: false }
        : clientY > last.top + last.height / 2
          ? { index: visibleRows[visibleRows.length - 1].index, after: true }
          : null;
    if (!at || at.index === dragStep) return null;
    return at;
  };

  const onListDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (dragStep === null) return;
    if ((event.target as HTMLElement).closest('.flow-step')) return;
    const at = dropAtForListEdge(event.clientY);
    if (!at) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropAt((current) =>
      current?.index === at.index && current.after === at.after ? current : at,
    );
  };

  const onListDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.flow-step')) return;
    event.preventDefault();
    const from = dragStep;
    const at = dropAtForListEdge(event.clientY);
    endStepDrag();
    if (from === null || !at) return;
    moveStepTo(from, at.after ? at.index + 1 : at.index);
  };

  const startRun = (mode: FlowRunMode) => {
    setRunMenuOpen(false);
    void runFlow(flow.id, mode);
  };

  const runState = run?.steps ?? [];
  const selectedStep: FlowStepRun | undefined = runState[selected];
  const hookRuns = selectedStep?.hooks ?? [];
  const hookIssues = hookRuns.filter(
    (run) => run.status === 'error' || run.status === 'warn',
  ).length;
  const sentRequest = selectedStep?.sentRequest ?? null;
  const curlCommand = sentRequest ? buildCurlCommand(sentRequest) : null;
  const copyCurl = async () => {
    if (!curlCommand) return;
    try {
      await copyToClipboard(curlCommand);
      toast('success', t('response.curlCopied'));
    } catch (error) {
      toast('error', t('response.copyFailed', { error: String(error) }));
    }
  };
  const configuredStep = flow.steps[selected];
  const selectedRequest = configuredStep
    ? findRequest(data?.tree ?? [], configuredStep.requestId)
    : null;
  const selectedRuns = selectedStep?.hooks ?? [];
  const selectedAssertions = selectedStep?.assertions ?? [];
  const selectedAssertionStats = assertionStats(selectedAssertions);
  const useActual = (assertion: Assertion, expected: string) => {
    if (!selectedRequest) return;
    updateRequest(selectedRequest.id, {
      assertions: selectedRequest.assertions.map((item) =>
        item.id === assertion.id ? { ...item, expected } : item,
      ),
    });
    toast('success', t('response.useActualSaved', { name: assertion.name }));
  };
  const assertCollapsedDefault = selectedAssertionStats.failed === 0;
  const assertFailKey = `${selected}:${assertCollapsedDefault ? 'ok' : 'fail'}`;
  const assertOpen = !assertCollapsed;

  // 断言盒默认收起，只有出现失败时才自动展开；用户手动收起后保持手动状态。
  useEffect(() => {
    setAssertCollapsed(assertCollapsedDefault);
  }, [assertFailKey, assertCollapsedDefault]);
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
    const failedCount = stepStates.filter((status) => status === 'failed').length;
    railState =
      run.runMode === 'continue'
        ? t('flow.railFailedContinue', { count: failedCount })
        : failedIndex >= 0
          ? t('flow.railFailedStep', { index: failedIndex + 1 })
          : t('flow.railFailed');
    railBad = true;
    railTime = seconds ? t('flow.railElapsedTotal', { seconds }) : '';
  }

  return (
    <section className="flow-panel" data-find-scope="flow">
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
        <div className="request-head-right">
          <PinButton id={flow.id} />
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
        <div className="flow-run-split" ref={runSplitRef}>
          {running ? (
            <button
              type="button"
              className="send-btn cancel"
              title={t('flow.stopTitle')}
              aria-label={t('flow.stop')}
              onClick={() => stopFlow(flow.id)}
            >
              <Spinner size={13} />
              <span>{t('flow.stop')}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className="send-btn flow-run-main"
                disabled={!flow.steps.length}
                title={t('flow.runTitle')}
                aria-label={t('flow.run')}
                onClick={() => startRun('stop')}
              >
                <Send size={14} />
                <span>{t('flow.run')}</span>
              </button>
              <button
                type="button"
                className={`send-btn flow-run-caret ${runMenuOpen ? 'open' : ''}`}
                disabled={!flow.steps.length}
                title={t('flow.runModeMenu')}
                aria-label={t('flow.runModeMenu')}
                aria-haspopup="menu"
                aria-expanded={runMenuOpen}
                onClick={() => setRunMenuOpen((open) => !open)}
              >
                <ChevronDown size={13} />
              </button>
              {runMenuOpen ? (
                <div
                  className="flow-run-menu"
                  role="menu"
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                    const items = Array.from(
                      event.currentTarget.querySelectorAll<HTMLElement>('.flow-run-option'),
                    );
                    if (!items.length) return;
                    event.preventDefault();
                    const index = items.indexOf(document.activeElement as HTMLElement);
                    const step = event.key === 'ArrowDown' ? 1 : -1;
                    items[(index + step + items.length) % items.length]?.focus();
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="flow-run-option"
                    onClick={() => startRun('stop')}
                  >
                    <span className="flow-run-option-icon">
                      <Send size={13} />
                    </span>
                    <span className="flow-run-option-main">
                      <b>{t('flow.runStopMode')}</b>
                      <em>{t('flow.runStopModeHint')}</em>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="flow-run-option"
                    onClick={() => startRun('continue')}
                  >
                    <span className="flow-run-option-icon">
                      <ArrowRight size={13} />
                    </span>
                    <span className="flow-run-option-main">
                      <b>{t('flow.runContinueMode')}</b>
                      <em>{t('flow.runContinueModeHint')}</em>
                    </span>
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      <div className="flow-body">
        <div
          className="flow-steps"
          onDragOver={onListDragOver}
          onDrop={onListDrop}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDropAt(null);
          }}
        >
          <div className="flow-steps-top">
            <div className="flow-steps-head">
              <span>{t('flow.steps')}</span>
              <b className={filterActive ? 'filtered' : ''}>
                {filterActive
                  ? t('flow.stepCountFiltered', {
                      matched: visibleRows.length,
                      total: flow.steps.length,
                    })
                  : t('flow.stepCount', { count: flow.steps.length })}
              </b>
            </div>
            {flow.steps.length ? (
              <div className="flow-steps-filter-row">
                <SearchField
                  className="flow-steps-filter"
                  value={filter}
                  onChange={setFilter}
                  placeholder={t('flow.filterPlaceholder')}
                  ariaLabel={t('flow.filterAria')}
                  inputRef={filterRef}
                  clearLabel={t('flow.clearFilter')}
                  onClear={() => {
                    setFilter('');
                    filterRef.current?.focus();
                  }}
                  trailing={filter ? undefined : <span className="flow-steps-filter-esc">esc</span>}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      if (filter) setFilter('');
                      else event.currentTarget.blur();
                      return;
                    }
                    if (event.key === 'Enter' && filterTokens.length && visibleRows.length) {
                      event.preventDefault();
                      setSelected(visibleRows[0].index);
                    }
                  }}
                />
                <button
                  type="button"
                  className={`flow-assert-filter-btn ${assertOnly ? 'on' : ''}`}
                  title={t('flow.assertOnlyFilter')}
                  aria-label={t('flow.assertOnlyFilter')}
                  aria-pressed={assertOnly}
                  onClick={() => setAssertOnly((only) => !only)}
                >
                  <ListFilter size={14} />
                </button>
              </div>
            ) : null}
          </div>
          <div className="flow-steps-scroll" ref={stepsRef}>
            {!flow.steps.length ? (
              <div className="flow-empty">
                <b>{t('flow.noSteps')}</b>
                <span>{t('flow.noStepsHint')}</span>
              </div>
            ) : visibleRows.length ? (
              visibleRows.map(({ step, index, request }) => {
                const stepRun = runState[index];
                const status = stepRun?.status ?? 'idle';
                const dropEdge =
                  dragStep !== null && dropAt?.index === index
                    ? dropAt.after
                      ? 'is-drop-after'
                      : 'is-drop-before'
                    : '';
                return (
                  <div
                    key={`${step.requestId}-${index}`}
                    className={`flow-step ${status} ${index === selected ? 'sel' : ''} ${
                      dragStep === index ? 'is-dragging' : ''
                    } ${dropEdge}`}
                    role="button"
                    tabIndex={0}
                    // A filtered list has gaps in its indices, so a drop line
                    // would not map to a real slot. Dragging stays off until the
                    // list shows every step again.
                    draggable={!filterActive}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', String(index));
                      setDragStep(index);
                      setDropAt(null);
                    }}
                    onDragOver={(event) => onStepDragOver(event, index)}
                    onDrop={onStepDrop}
                    onDragEnd={endStepDrag}
                    onClick={() => setSelected(index)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setSelected(index);
                      setStepMenu({
                        x: event.clientX,
                        y: event.clientY,
                        items: [
                          {
                            id: 'open',
                            label: t('flow.openRequest'),
                            icon: <ExternalLink size={14} />,
                            disabled: !request,
                            onSelect: () => openRequest(step.requestId),
                          },
                          {
                            id: 'run-from',
                            label: t('flow.runFromStep'),
                            icon: <Play size={14} />,
                            separator: true,
                            disabled: running,
                            onSelect: () => void runFlow(flow.id, 'stop', index),
                          },
                        ],
                      });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelected(index);
                      } else if (event.altKey && event.key === 'ArrowUp') {
                        // The drag is the mouse gesture; this is its keyboard
                        // equivalent, now that the arrow buttons are gone.
                        event.preventDefault();
                        moveStep(index, -1);
                      } else if (event.altKey && event.key === 'ArrowDown') {
                        event.preventDefault();
                        moveStep(index, 1);
                      }
                    }}
                  >
                    {filterActive ? (
                      <span className="flow-step-index">{index + 1}</span>
                    ) : null}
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
                        <span className="flow-step-sub-text">
                          {stepRun?.status === 'running'
                            ? t('flow.running')
                            : stepRun?.status === 'failed'
                              ? (stepRun.error ?? t('flow.failed'))
                              : stepRun?.status === 'skipped'
                                ? t('flow.skipped')
                                : request
                                  ? <VariableText value={request.url} ctx={envCtx} mode="template" eye={false} />
                                  : t('flow.requestMissing', { id: step.requestId })}
                        </span>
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
            ) : assertOnly && !anyAssertionFailure ? (
              <div className="flow-empty">
                <b>{t('flow.noAssertionFailure')}</b>
                <span>{t('flow.noAssertionFailureHint')}</span>
                <button
                  type="button"
                  className="flow-empty-action"
                  onClick={() => {
                    setAssertOnly(false);
                    setFilter('');
                    filterRef.current?.focus();
                  }}
                >
                  {t('flow.showAllSteps')}
                </button>
              </div>
            ) : (
              <div className="flow-empty">
                <b>{t('flow.noFilterMatch')}</b>
                <span>{t('flow.noFilterMatchHint', { query: filter.trim() })}</span>
                <button
                  type="button"
                  className="flow-empty-action"
                  onClick={() => {
                    setFilter('');
                    filterRef.current?.focus();
                  }}
                >
                  {t('flow.clearFilter')}
                </button>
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
                        <SecretMaskedText value={selectedStep.response.finalUrl} ctx={runCtx} />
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

                  {selectedAssertions.length ? (
                    <div className={`flow-assert-pane ${assertOpen ? '' : 'collapsed'}`}>
                      <button
                        type="button"
                        className="flow-assert-head"
                        aria-expanded={assertOpen}
                        title={t('flow.assertionsToggle')}
                        onClick={() => setAssertCollapsed((value) => !value)}
                      >
                        {assertOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>{t('flow.assertions')}</span>
                        <span className="flow-pane-count count-pill">{selectedAssertions.length}</span>
                        <span className="flow-head-spacer" />
                        <span
                          className={`flow-assert-pill ${
                            selectedAssertionStats.failed ? 'bad' : 'ok'
                          }`}
                        >
                          {selectedAssertionStats.failed
                            ? t('flow.assertionsSummary', {
                                enabled: selectedAssertionStats.enabled,
                                passed: selectedAssertionStats.passed,
                                failed: selectedAssertionStats.failed,
                              })
                            : selectedAssertionStats.enabled > 0
                              ? t('flow.assertionsAllPassed', {
                                  passed: selectedAssertionStats.passed,
                                  total: selectedAssertionStats.enabled,
                                })
                              : t('flow.assertionsSummary', {
                                  enabled: selectedAssertionStats.enabled,
                                  passed: selectedAssertionStats.passed,
                                  failed: selectedAssertionStats.failed,
                                })}
                        </span>
                      </button>
                      {assertOpen ? (
                        <AssertionRunList
                          runs={selectedAssertions}
                          ctx={runCtx}
                          compact
                          assertions={selectedRequest?.assertions}
                          onUseActual={useActual}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}

              {(() => {
                const showHooks = Boolean(
                  selectedStep &&
                    selectedStep.status !== 'idle' &&
                    selectedStep.status !== 'skipped',
                );
                const hooksOpen = showHooks && !hooksCollapsed;
                return (
                  <div
                    className="flow-detail-panes"
                    ref={detailRef}
                    style={{
                      gridTemplateRows: !showHooks
                        ? '1fr'
                        : hooksCollapsed
                          ? 'auto 1fr'
                          : `${hookRatio}fr 7px ${1 - hookRatio}fr`,
                    }}
                  >
                    {showHooks ? (
                      <>
                        <div
                          className={`flow-hook-pane ${hooksCollapsed ? 'collapsed' : ''}`}
                        >
                          <button
                            type="button"
                            className="flow-hooks-toggle"
                            aria-expanded={!hooksCollapsed}
                            onClick={() => setHooksCollapsed((value) => !value)}
                          >
                            {hooksCollapsed ? (
                              <ChevronRight size={12} />
                            ) : (
                              <ChevronDown size={12} />
                            )}
                            <span>{t('flow.hooks')}</span>
                            <span className="flow-pane-count count-pill">{hookRuns.length}</span>
                            <span className="flow-hooks-spacer" />
                            {hookIssues > 0 ? (
                              <span className="flow-hooks-issue">
                                <TriangleAlert size={11} />
                                {hookIssues}
                              </span>
                            ) : null}
                          </button>
                          {hooksOpen ? (
                            hookRuns.length ? (
                              <HookRunLog
                                runs={hookRuns}
                                requestTimeMs={selectedStep?.response?.timeMs ?? 0}
                                hooks={allHooks}
                                ctx={runCtx}
                              />
                            ) : (
                              <div className="flow-hook-none">{t('flow.noHooks')}</div>
                            )
                          ) : null}
                        </div>
                        {hooksOpen ? (
                          <div
                            className="flow-split-handle horizontal"
                            role="separator"
                            aria-orientation="horizontal"
                            onPointerDown={startHookDrag}
                          />
                        ) : null}
                      </>
                    ) : null}
                    <div
                      className="flow-split"
                      ref={splitRef}
                      style={{ gridTemplateColumns: `${split}fr 7px ${1 - split}fr` }}
                    >
                      <div className="flow-split-pane">
                        <div className="flow-pane-tabs">
                          <div
                            className="flow-pane-tablist"
                            role="tablist"
                            aria-label={t('flow.stepContent')}
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={paneTab === 'request'}
                              className={`flow-pane-tab ${paneTab === 'request' ? 'on' : ''}`}
                              onClick={() => setPaneTab('request')}
                            >
                              {t('flow.request')}
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={paneTab === 'response'}
                              className={`flow-pane-tab ${paneTab === 'response' ? 'on' : ''}`}
                              onClick={() => setPaneTab('response')}
                            >
                              {t('flow.response')}
                            </button>
                          </div>
                          <span className="flow-pane-spacer" />
                          {paneTab === 'request' && curlCommand ? (
                            <IconButton
                              size="sm"
                              label={t('response.copyCurl')}
                              icon={<Terminal size={13} />}
                              onClick={() => void copyCurl()}
                            />
                          ) : null}
                        </div>
                        {paneTab === 'request' ? (
                          <FlowRequestView
                            request={sentRequest}
                            status={selectedStep?.status ?? 'idle'}
                            toast={toast}
                            ctx={runCtx}
                            headersOpen={requestHeadersOpen}
                            onToggleHeaders={() => setRequestHeadersOpen((value) => !value)}
                          />
                        ) : selectedStep?.response ? (
                          <FlowResponseView
                            response={selectedStep.response}
                            toast={toast}
                            headersOpen={responseHeadersOpen}
                            onToggleHeaders={() => setResponseHeadersOpen((value) => !value)}
                          />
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
                                <span className={value ? 'v' : 'v muted'}>
                                  {value ? (
                                    <VariableText value={`{{${key}}}`} ctx={runCtx} />
                                  ) : (
                                    '—'
                                  )}
                                </span>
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

      <ContextMenu menu={stepMenu} onClose={() => setStepMenu(null)} />
    </section>
  );
}


function FlowRequestView({
  request,
  status,
  toast,
  ctx,
  headersOpen,
  onToggleHeaders,
}: {
  request: SendRequestInput | null;
  status: FlowStepRun['status'];
  toast: ReturnType<typeof useApp.getState>['toast'];
  ctx: VariableRenderContext;
  headersOpen: boolean;
  onToggleHeaders: () => void;
}) {
  const t = useT();
  if (!request) {
    let title = t('flow.requestNotSent');
    let hint = t('flow.requestNotSentHint');
    if (status === 'idle') {
      title = t('flow.notRun');
      hint = t('flow.notRunHint');
    } else if (status === 'running') {
      title = t('flow.requestPending');
      hint = t('flow.requestPendingHint');
    } else if (status === 'skipped') {
      title = t('flow.skipped');
      hint = t('flow.skippedHint');
    }
    return (
      <div className="flow-split-empty">
        <div>
          <b>{title}</b>
          <span>{hint}</span>
        </div>
      </div>
    );
  }
  return (
    <FlowRequestContent
      request={request}
      toast={toast}
      ctx={ctx}
      headersOpen={headersOpen}
      onToggleHeaders={onToggleHeaders}
    />
  );
}

function FlowRequestContent({
  request,
  toast,
  ctx,
  headersOpen,
  onToggleHeaders,
}: {
  request: SendRequestInput;
  toast: ReturnType<typeof useApp.getState>['toast'];
  ctx: VariableRenderContext;
  headersOpen: boolean;
  onToggleHeaders: () => void;
}) {
  const t = useT();
  const [pretty, setPretty] = useState(true);
  const headers = request.headers.filter(
    (header) => header.enabled && header.key.trim(),
  );
  const bodyKind = (request.body.kind || 'none').trim().toLowerCase();
  const raw = request.body.raw ?? '';
  const { isCode, jsonEligible, prettyUsable, displayText } = useMemo(
    () => resolveRequestBodyDisplay(bodyKind, raw, { pretty }),
    [bodyKind, raw, pretty],
  );
  const isForm = isFormBodyKind(bodyKind);
  const formFields = request.body.form.filter(
    (field) => field.enabled && field.key.trim(),
  );
  const bodyLabel =
    bodyKind === 'none'
      ? ''
      : bodyKind === 'json'
        ? 'JSON'
        : bodyKind === 'text'
          ? 'TEXT'
          : bodyKind === 'xml'
            ? 'XML'
            : bodyKind === 'form-data'
              ? 'MULTIPART'
              : bodyKind === 'x-www-form-urlencoded'
                ? 'FORM'
                : bodyKind.toUpperCase();

  const copy = async (text: string, message: string) => {
    try {
      await copyToClipboard(text);
      toast('success', message);
    } catch (error) {
      toast('error', t('response.copyFailed', { error: String(error) }));
    }
  };

  let bodyContent;
  if (isCode) {
    bodyContent = displayText.length ? (
      <CodeSurface
        className="flow-request-body-wrap"
        wrapKey="flowRequestBody"
        value={displayText}
        language={jsonEligible ? 'json' : 'text'}
        readOnly
        lineNumbers
        ariaLabel={t('flow.requestBody')}
        format={
          jsonEligible
            ? {
                mode: 'toggle',
                active: pretty && prettyUsable,
                onToggle: () => setPretty((value) => !value),
                disabled: !prettyUsable,
              }
            : undefined
        }
      />
    ) : (
      <div className="flow-request-none">{t('flow.noRequestBody')}</div>
    );
  } else if (isForm) {
    bodyContent = formFields.length ? (
      <div className="flow-request-headers">
        {formFields.map((field, index) => {
          const value =
            field.type === 'file'
              ? field.fileName || field.filePath || t('request.binaryMissing')
              : field.value;
          return (
            <div
              key={`${field.key}-${index}`}
              role="button"
              tabIndex={0}
              className="flow-request-header"
              title={`${field.key}: ${maskSecretText(value, ctx)}`}
              onClick={() =>
                void copy(`${field.key}: ${value}`, t('response.headerCopied'))
              }
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                void copy(`${field.key}: ${value}`, t('response.headerCopied'));
              }}
            >
              <span className="k">{field.key}</span>
              <span className="v">
                {value ? <SecretMaskedText value={value} ctx={ctx} /> : '—'}
              </span>
            </div>
          );
        })}
      </div>
    ) : (
      <div className="flow-request-none">{t('flow.noRequestBody')}</div>
    );
  } else if (bodyKind === 'binary') {
    bodyContent = (
      <div className="flow-request-none">
        {request.body.fileName || request.body.filePath || t('request.binaryMissing')}
      </div>
    );
  } else {
    bodyContent = <div className="flow-request-none">{t('flow.noRequestBody')}</div>;
  }

  return (
    <div className="flow-request-view">
      <div
        className={`flow-request-section flow-request-headers-block ${
          headersOpen ? '' : 'collapsed'
        }`}
      >
        <button
          type="button"
          className="flow-request-section-head flow-section-toggle"
          aria-expanded={headersOpen}
          onClick={onToggleHeaders}
        >
          {headersOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span>{t('flow.requestHeaders')}</span>
          <span className="flow-request-count count-quiet">{headers.length}</span>
        </button>
        {headersOpen ? (
          headers.length ? (
            <div className="flow-request-headers">
              {headers.map((header, index) => (
                <div
                  key={`${header.key}-${index}`}
                  role="button"
                  tabIndex={0}
                  className="flow-request-header"
                  title={`${header.key.trim()}: ${maskSecretText(header.value, ctx)}`}
                  onClick={() =>
                    void copy(
                      `${header.key.trim()}: ${header.value}`,
                      t('response.headerCopied'),
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    void copy(
                      `${header.key.trim()}: ${header.value}`,
                      t('response.headerCopied'),
                    );
                  }}
                >
                  <span className="k">{header.key.trim()}</span>
                  <span className="v">
                    {header.value ? (
                      <SecretMaskedText value={header.value} ctx={ctx} />
                    ) : (
                      '—'
                    )}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flow-request-none">{t('flow.noRequestHeaders')}</div>
          )
        ) : null}
      </div>
      <div className="flow-request-section flow-request-body-block">
        <div className="flow-request-section-head">
          <span>{t('flow.requestBody')}</span>
          {bodyLabel ? <span className="flow-request-count count-quiet">{bodyLabel}</span> : null}
        </div>
        {bodyContent}
      </div>
    </div>
  );
}

function FlowResponseView({
  response,
  toast,
  headersOpen,
  onToggleHeaders,
}: {
  response: HttpResponse;
  toast: ReturnType<typeof useApp.getState>['toast'];
  headersOpen: boolean;
  onToggleHeaders: () => void;
}) {
  const t = useT();
  const headers = response.headers;
  const sizeLabel = response.error ? '' : formatBytes(response.size);

  const copy = async (text: string, message: string) => {
    try {
      await copyToClipboard(text);
      toast('success', message);
    } catch (error) {
      toast('error', t('response.copyFailed', { error: String(error) }));
    }
  };

  return (
    <div className="flow-response-view">
      <div
        className={`flow-request-section flow-request-headers-block ${
          headersOpen ? '' : 'collapsed'
        }`}
      >
        <button
          type="button"
          className="flow-request-section-head flow-section-toggle"
          aria-expanded={headersOpen}
          onClick={onToggleHeaders}
        >
          {headersOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span>{t('flow.responseHeaders')}</span>
          <span className="flow-request-count count-quiet">{headers.length}</span>
        </button>
        {headersOpen ? (
          headers.length ? (
            <div className="flow-request-headers">
              {headers.map(([key, value], index) => (
                <button
                  key={`${key}-${index}`}
                  type="button"
                  className="flow-request-header"
                  title={`${key}: ${value}`}
                  onClick={() =>
                    void copy(`${key}: ${value}`, t('response.headerCopied'))
                  }
                >
                  <span className="k">{key}</span>
                  <span className="v">{value || '—'}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="flow-request-none">{t('flow.noResponseHeaders')}</div>
          )
        ) : null}
      </div>
      <div className="flow-request-section flow-request-body-block">
        <div className="flow-request-section-head">
          <span>{t('flow.responseBody')}</span>
          {sizeLabel ? (
            <span className="flow-request-count count-quiet">{sizeLabel}</span>
          ) : null}
        </div>
        <div className="flow-response-body-wrap">
          <FlowResponseBody response={response} toast={toast} />
        </div>
      </div>
    </div>
  );
}

function FlowResponseBody({
  response,
  toast,
}: {
  response: HttpResponse;
  toast: ReturnType<typeof useApp.getState>['toast'];
}) {
  const [pretty, setPretty] = useState(true);
  const { jsonEligible, prettyUsable, effectivePretty, displayText } =
    useResponseBodyModel(response, pretty);
  const { handleSave } = useResponseSave(response, displayText, jsonEligible, toast);

  return (
    <ResponseBody
      wrapKey="flowResponseBody"
      response={response}
      displayText={displayText}
      jsonLanguage={jsonEligible}
      onSave={() => void handleSave()}
      format={
        jsonEligible
          ? {
              mode: 'toggle',
              active: effectivePretty,
              onToggle: () => setPretty((value) => !value),
              disabled: !prettyUsable,
            }
          : undefined
      }
    />
  );
}
