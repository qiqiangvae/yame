import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertTriangle,
  Ban,
  Clock,
  Copy,
  Download,
  PanelBottom,
  PanelRight,
  RotateCcw,
  Terminal,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import { activeEnvironmentOf, useApp } from '../../store';
import { findRequest } from '../../lib/tree';
import { HookRunLog } from '../hooks/HookRunLog';
import { AssertionRunList } from '../assertions/AssertionRunList';
import { useVariableContext } from '../request/VarRender';
import { assertionStats } from '../../lib/assertions';
import {
  formatBytes,
  formatDuration,
  statusClass,
  statusLabel,
} from '../../lib/format';
import { EmptyState, IconButton, Kbd, MethodBadge, Spinner } from '../ui';
import { ResponseBody } from './ResponseBody';
import { ResponseCookies } from './ResponseCookies';
import { ResponseDetails } from './ResponseDetails';
import { ResponseTiming } from './ResponseTiming';
import {
  buildCurlCommand,
  collectResponseCookies,
  copyToClipboard,
  timingSummary,
} from './responseUtils';
import { useResponseBodyModel, useResponseSave } from './useResponseBody';
import { useExitPresence } from '../../hooks/useExitPresence';
import { requestAuthFocus } from '../request/events';
import { useT } from '../../i18n';
import type { Hook, HttpResponse } from '../../types';

type ResponseTab = 'body' | 'cookies' | 'timing' | 'hooks' | 'assertions';

/** Keeps the send clock across tab switches (store drops startedAt on success). */
const rememberedStarts = new Map<string, number>();
const NO_HOOKS: Hook[] = [];

export function ResponsePanel() {
  const activeTabId = useApp((state) => state.activeTabId);
  return <ResponseView key={activeTabId ?? '__no-tab__'} tabId={activeTabId} />;
}

function ResponseView({ tabId }: { tabId: string | null }) {
  const t = useT();
  const responseState = useApp((state) =>
    tabId ? state.responses[tabId] : undefined,
  );
  const target = useApp(
    useShallow((state) => {
      const request = tabId ? findRequest(state.data?.tree ?? [], tabId) : null;
      return {
        hasRequest: request !== null,
        method: request?.method ?? '',
        url: request?.url ?? '',
        hooks: request?.hooks ?? NO_HOOKS,
        workspaceHooks: state.data?.hooks ?? NO_HOOKS,
      };
    }),
  );
  const sending = useApp((state) =>
    tabId ? state.sending[tabId] === true : false,
  );
  const sendRequest = useApp((state) => state.sendRequest);
  const isSnapshotTab = useApp((state) =>
    Boolean(tabId ? state.historyTabs[tabId] : false),
  );
  const cancelRequest = useApp((state) => state.cancelRequest);
  const clearResponse = useApp((state) => state.clearResponse);
  const hookRuns = useApp((state) => (tabId ? state.hookRuns[tabId] : undefined)) ?? [];
  const assertionRuns =
    useApp((state) => (tabId ? state.assertionRuns[tabId] : undefined)) ?? [];
  const assertionSummary = useMemo(() => assertionStats(assertionRuns), [assertionRuns]);
  const toast = useApp((state) => state.toast);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const env = useApp((state) => activeEnvironmentOf(state));
  const secretCtx = useVariableContext(env);

  const allHooks = [...target.workspaceHooks, ...target.hooks];
  const status = responseState?.status ?? 'idle';
  const response = responseState?.response ?? null;
  const sentRequest = responseState?.sentRequest;
  const jar = response?.cookieJar ?? null;
  // cURL reflects what actually went out: the jar's first-hop header, unless a
  // manual Cookie header made the jar step aside.
  const curlCommand = sentRequest
    ? buildCurlCommand(sentRequest, jar && jar.scope !== 'off' ? jar.sent : null)
    : null;
  const jarRequest = sentRequest
    ? {
        useCookieJar: sentRequest.useCookieJar !== false,
        manualCookie: sentRequest.headers.some(
          (header) => header.enabled && header.key.trim().toLowerCase() === 'cookie',
        ),
      }
    : null;
  const loading = status === 'loading';
  const startedAtFromState = responseState?.startedAt;
  const startedAt =
    startedAtFromState ?? (tabId ? rememberedStarts.get(tabId) : undefined);

  const [tab, setTab] = useState<ResponseTab>('body');
  const [pretty, setPretty] = useState(true);
  const [windowNarrow, setWindowNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1100px)').matches,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);

  // A new response object means a new arrival: bumping the key remounts the
  // result stage so it can fade in over the skeleton / empty state it replaces.
  const arrivalRef = useRef({ response: null as HttpResponse | null, generation: 0 });
  if (arrivalRef.current.response !== response) {
    arrivalRef.current = {
      response,
      generation: arrivalRef.current.generation + 1,
    };
  }
  const arrival = arrivalRef.current.generation;

  // The details drawer keeps its node for the exit animation, so its open
  // state has to be readable before the idle-state early return below.
  const detailsVisible = !windowNarrow || detailsOpen;
  const details = useExitPresence(detailsVisible);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 1100px)');
    const update = () => setWindowNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (loading) {
      setTab('body');
      setDetailsOpen(false);
    }
  }, [loading]);

  useEffect(() => {
    if (tabId && loading && typeof startedAtFromState === 'number') {
      rememberedStarts.set(tabId, startedAtFromState);
    }
  }, [tabId, loading, startedAtFromState]);

  // Keep the clock across tab switches, but drop it once the tab is closed.
  useEffect(
    () => () => {
      if (tabId && !useApp.getState().tabs.includes(tabId)) {
        rememberedStarts.delete(tabId);
      }
    },
    [tabId],
  );

  const { hasBinaryBody, jsonEligible, prettyUsable, effectivePretty, displayText } =
    useResponseBodyModel(response, pretty);

  const cookies = useMemo(() => collectResponseCookies(response), [response]);
  const cookiesRaw = cookies.map((cookie) => cookie.raw).join('\n');

  let copyPayload: string | null = null;
  let copyLabel = t('response.copyBody');
  let copyMessage = t('response.bodyCopied');
  if (tab === 'body') {
    copyPayload = displayText;
  } else if (tab === 'cookies') {
    copyLabel = t('response.copyCookies');
    copyMessage = t('response.cookiesCopied');
    copyPayload = cookiesRaw || null;
  } else if (tab === 'timing' && response) {
    copyLabel = t('response.copyTiming');
    copyMessage = t('response.timingCopied');
    copyPayload = timingSummary(response, hookRuns);
  } else if (tab === 'hooks') {
    copyLabel = t('response.tabs.hooks');
    copyMessage = t('response.hooksCopied');
    copyPayload = hookRuns.length
      ? hookRuns
          .map(
            (run) =>
              `${run.timing} · ${run.name} · ${run.status} · ${Math.round(run.durationMs)} ms${
                run.error ? ` · ${run.error}` : run.message ? ` · ${run.message}` : ''
              }`,
          )
          .join('\n')
      : null;
  } else if (tab === 'assertions') {
    copyLabel = t('response.tabs.assertions');
    copyMessage = t('response.assertionsCopied');
    copyPayload = assertionRuns.length
      ? assertionRuns
          .map(
            (run) =>
              `${run.status} · ${run.name} · ${run.expression}${
                run.message ? ` · ${run.message}` : ''
              }`,
          )
          .join('\n')
      : null;
  }

  const canSave =
    tab === 'body' && Boolean(response) && (displayText !== null || hasBinaryBody);

  const copyValue = async (text: string, message: string) => {
    try {
      await copyToClipboard(text);
      toast('success', message);
    } catch (error) {
      toast('error', t('response.copyFailed', { error: String(error) }));
    }
  };

  const { handleSave } = useResponseSave(response, displayText, jsonEligible, toast);

  const handleRetry = () => {
    if (!tabId) return;
    const state = useApp.getState();
    if (state.historyTabs[tabId]) {
      if (state.snapshotRequests[tabId]) void state.resendHistory(tabId);
      else void state.loadHistorySnapshot(tabId);
      return;
    }
    void sendRequest(tabId);
  };

  const handleCancel = () => {
    if (tabId) cancelRequest(tabId);
  };

  const handleClear = () => {
    if (!tabId) return;
    rememberedStarts.delete(tabId);
    clearResponse(tabId);
    setTab('body');
  };

  if (!responseState || status === 'idle') {
    return (
      <section className="response-panel content-card">
        <EmptyState
          icon={<PanelBottom size={22} />}
          title={
            target.hasRequest ? t('response.empty.request') : t('response.empty.noRequest')
          }
          description={
            target.hasRequest
              ? t('response.empty.description')
              : t('response.empty.noRequestDesc')
          }
          action={
            target.hasRequest ? (
              <div className="response-idle-action">
                <div className="response-idle-target">
                  <MethodBadge method={target.method} size="xs" />
                  <span title={target.url || undefined}>
                    {target.url || t('response.noUrl')}
                  </span>
                </div>
                <div className="response-idle-hint">
                  <span>{t('response.press')}</span>
                  <Kbd>⌘</Kbd>
                  <Kbd>↵</Kbd>
                  <span>{t('response.toSend')}</span>
                </div>
              </div>
            ) : undefined
          }
        />
      </section>
    );
  }

  const tone = loading
    ? 'info'
    : status === 'error'
      ? 'danger'
      : status === 'cancelled'
        ? 'neutral'
        : response
          ? statusClass(response.status)
          : 'neutral';
  const label = loading
    ? t('response.sending')
    : status === 'error'
      ? t('response.error')
      : status === 'cancelled'
        ? t('response.cancelled')
        : response
          ? statusLabel(response.status, response.statusText)
          : t('response.idle');
  const errorKind =
    response?.error?.kind === 'timeout'
      ? t('response.timeoutKind')
      : response?.error?.kind === 'invalid'
        ? t('response.invalidKind')
        : t('response.networkKind');
  const errorTitle =
    response?.error?.kind === 'timeout'
      ? t('response.timeoutTitle')
      : response?.error?.kind === 'invalid'
        ? t('response.invalidTitle')
        : t('response.failedTitle');

  return (
    <section className="response-panel content-card">
      <header className="response-head">
        <span
          className={`response-status ${tone}`}
          role="status"
          aria-live="polite"
          title={label}
        >
          {loading ? (
            <Spinner size={11} />
          ) : (
            <span className="response-status-dot" aria-hidden="true" />
          )}
          <span className="response-status-label">{label}</span>
        </span>

        {!loading && assertionSummary.enabled > 0 ? (
          <span
            className={`response-assertion-pill ${
              assertionSummary.failed ? 'bad' : 'ok'
            }`}
            title={t('response.assertionsSummary', {
              enabled: assertionSummary.enabled,
              passed: assertionSummary.passed,
              failed: assertionSummary.failed,
            })}
          >
            {assertionSummary.failed ? (
              <AlertTriangle size={11} aria-hidden="true" />
            ) : null}
            {assertionSummary.failed
              ? t('response.assertionsFailed', { count: assertionSummary.failed })
              : t('response.assertionsPassed', {
                  passed: assertionSummary.passed,
                  total: assertionSummary.enabled,
                })}
          </span>
        ) : null}

        {loading ? (
          <span className="response-meta" title={t('response.elapsed')}>
            <Clock size={11} aria-hidden="true" />
            <b>
              <ElapsedClock from={startedAtFromState} />
            </b>
          </span>
        ) : response ? (
          <>
            {status === 'success' || response.timeMs > 0 ? (
              <span className="response-meta" title={`${response.timeMs} ms`}>
                <Clock size={11} aria-hidden="true" />
                <b>{formatDuration(response.timeMs)}</b>
              </span>
            ) : null}
            {status === 'success' ? (
              <span className="response-meta" title={`${response.size} bytes`}>
                {formatBytes(response.size)}
              </span>
            ) : null}
            {status === 'success' && response.httpVersion ? (
              <span
                className="response-meta response-meta-http"
                title={t('response.httpVersion')}
              >
                {response.httpVersion}
              </span>
            ) : null}
          </>
        ) : null}

        <div className="response-head-right">
          {loading ? (
            <button
              type="button"
              className="btn btn-ghost response-cancel"
              onClick={handleCancel}
              disabled={!sending}
            >
              <X size={13} aria-hidden="true" />
              {t('response.cancel')}
            </button>
          ) : (
            <>
              {status === 'success' && response && tab === 'body' && windowNarrow ? (
                <IconButton
                  label={
                    detailsVisible
                      ? t('response.hideDetails')
                      : t('response.showDetails')
                  }
                  icon={<PanelRight size={14} />}
                  active={detailsVisible}
                  aria-expanded={detailsVisible}
                  onClick={() => setDetailsOpen((value) => !value)}
                />
              ) : null}
              <IconButton
                label={copyLabel}
                icon={<Copy size={14} />}
                disabled={copyPayload === null}
                onClick={() => void copyValue(copyPayload ?? '', copyMessage)}
              />
              <IconButton
                label={t('response.copyCurl')}
                icon={<Terminal size={14} />}
                disabled={curlCommand === null}
                onClick={() => {
                  if (curlCommand !== null) {
                    void copyValue(curlCommand, t('response.curlCopied'));
                  }
                }}
              />
              <IconButton
                label={t('response.save')}
                icon={<Download size={14} />}
                disabled={!canSave}
                onClick={() => void handleSave()}
              />
              {isSnapshotTab ? null : (
                <IconButton
                  label={t('response.clear')}
                  icon={<Trash2 size={14} />}
                  danger
                  onClick={handleClear}
                />
              )}
            </>
          )}
        </div>
      </header>

      {loading ? (
        <ResponseLoading startedAt={startedAtFromState} />
      ) : status === 'error' ? (
        <ResponseState
          tone="danger"
          icon={
            response?.error?.kind === 'timeout' ? (
              <Timer size={24} aria-hidden="true" />
            ) : (
              <AlertTriangle size={24} aria-hidden="true" />
            )
          }
          kind={response?.oauthAction ? t('response.oauth.kind') : errorKind}
          title={response?.oauthAction ? t('response.oauth.title') : errorTitle}
          message={
            response?.oauthAction
              ? `${response?.error?.message ?? ''} ${t('response.oauth.hint')}`
              : response?.error?.message || t('response.errorBody')
          }
          action={
            response?.oauthAction ? (
              <button type="button" className="btn btn-primary" onClick={requestAuthFocus}>
                {t('response.oauth.action')}
              </button>
            ) : undefined
          }
          onRetry={handleRetry}
        />
      ) : status === 'cancelled' ? (
        <ResponseState
          tone="neutral"
          icon={<Ban size={24} aria-hidden="true" />}
          kind={t('response.cancelledKind')}
          title={t('response.cancelledTitle')}
          message={
            response?.error?.message || t('response.cancelledBody')
          }
          onRetry={handleRetry}
        />
      ) : status === 'success' && response ? (
        <div className="response-result" key={`result-${arrival}`}>
          <div className="response-tabs">
            <div
              className="response-tablist"
              role="tablist"
              aria-label={t('response.sections')}
            >
              <button
                type="button"
                role="tab"
                id="response-tab-body"
                aria-selected={tab === 'body'}
                aria-controls="response-panel-body"
                className={`response-tab ${tab === 'body' ? 'on' : ''}`}
                onClick={() => setTab('body')}
              >
                {t('response.tabs.body')}
              </button>
              <button
                type="button"
                role="tab"
                id="response-tab-cookies"
                aria-selected={tab === 'cookies'}
                aria-controls="response-panel-cookies"
                className={`response-tab ${tab === 'cookies' ? 'on' : ''}`}
                onClick={() => setTab('cookies')}
              >
                {t('response.tabs.cookies')}
                <span className="response-tab-count">{cookies.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                id="response-tab-timing"
                aria-selected={tab === 'timing'}
                aria-controls="response-panel-timing"
                className={`response-tab ${tab === 'timing' ? 'on' : ''}`}
                onClick={() => setTab('timing')}
              >
                {t('response.tabs.timing')}
              </button>
              <button
                type="button"
                role="tab"
                id="response-tab-hooks"
                aria-selected={tab === 'hooks'}
                aria-controls="response-panel-hooks"
                className={`response-tab ${tab === 'hooks' ? 'on' : ''}`}
                onClick={() => setTab('hooks')}
              >
                {t('response.tabs.hooks')}
                <span className="response-tab-count">{hookRuns.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                id="response-tab-assertions"
                aria-selected={tab === 'assertions'}
                aria-controls="response-panel-assertions"
                className={`response-tab ${tab === 'assertions' ? 'on' : ''}`}
                onClick={() => setTab('assertions')}
              >
                {t('response.tabs.assertions')}
                <span className="response-tab-count">{assertionRuns.length}</span>
              </button>
            </div>
          </div>

          <div
            className={`response-body ${details.closing ? 'is-details-closing' : ''}`}
            role="tabpanel"
            id={`response-panel-${tab}`}
            aria-labelledby={`response-tab-${tab}`}
          >
            {tab === 'body' ? (
              <>
                <ResponseBody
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
                {details.mounted ? (
                  <>
                    {windowNarrow ? (
                      <button
                        type="button"
                        className={`response-details-scrim ${
                          details.closing ? 'is-closing' : ''
                        }`}
                        aria-label={t('response.detailsClose')}
                        tabIndex={details.closing ? -1 : undefined}
                        onClick={() => setDetailsOpen(false)}
                      />
                    ) : null}
                    <ResponseDetails
                      response={response}
                      overlay={windowNarrow}
                      requestHeaders={sentRequest?.headers ?? null}
                      cookieJar={jar}
                      startedAt={startedAt}
                      onCopyHeader={(key, value, source) =>
                        void copyValue(
                          `${key}: ${value}`,
                          t(
                            source === 'request'
                              ? 'response.requestHeaderCopied'
                              : 'response.headerCopied',
                          ),
                        )
                      }
                    />
                  </>
                ) : null}
              </>
            ) : null}

            {tab === 'cookies' ? (
              <ResponseCookies
                cookies={cookies}
                onCopy={(cookie) => void copyValue(cookie.raw, t('response.cookieCopied'))}
                jar={jar}
                request={jarRequest}
                onOpenJar={() => openWorkspaceSettings('cookies')}
              />
            ) : null}

            {tab === 'timing' ? (
              <ResponseTiming
                response={response}
                hookRuns={hookRuns}
                startedAt={startedAt}
              />
            ) : null}

            {tab === 'hooks' ? (
              <HookRunLog
                runs={hookRuns}
                requestTimeMs={response.timeMs}
                hooks={allHooks}
                ctx={secretCtx}
              />
            ) : null}

            {tab === 'assertions' ? (
              assertionRuns.length ? (
                <div className="response-assertions-pane">
                  <div className="assertion-summary-row">
                    <b>{t('response.assertionsTitle')}</b>
                    <span>
                      {t('response.assertionsSummary', {
                        enabled: assertionSummary.enabled,
                        passed: assertionSummary.passed,
                        failed: assertionSummary.failed,
                      })}
                    </span>
                    {assertionSummary.skipped > 0 ? (
                      <span className="assertion-skip-chip">
                        {t('response.assertionsSkipped', {
                          count: assertionSummary.skipped,
                        })}
                      </span>
                    ) : null}
                    <span className="assertion-summary-spacer" />
                    <span className="assertion-summary-note">
                      {t('response.assertionsNote')}
                    </span>
                  </div>
                  <AssertionRunList runs={assertionRuns} ctx={secretCtx} />
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={<AlertTriangle size={20} />}
                  title={t('response.assertionsEmpty')}
                  description={t('response.assertionsEmptyDesc')}
                />
              )
            ) : null}
          </div>
        </div>
      ) : (
        <EmptyState
          compact
          icon={<PanelBottom size={20} />}
          title={t('response.noResponse')}
          description={t('response.noResponseDesc')}
        />
      )}
    </section>
  );
}

/** 100ms tick isolated so it does not re-render the whole response view. */
function ElapsedClock({ from }: { from: number | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [from]);
  return <>{formatDuration(Math.max(0, now - (from ?? now)))}</>;
}

function ResponseLoading({ startedAt }: { startedAt: number | undefined }) {
  const t = useT();
  const widths = ['62%', '88%', '71%', '46%', '83%', '58%', '35%', '69%'];
  return (
    <div className="response-loading">
      <div className="response-loading-head">
        <Spinner size={16} />
        <span role="status">{t('response.loading')}</span>
        <span className="response-loading-elapsed" aria-hidden="true">
          <ElapsedClock from={startedAt} />
        </span>
      </div>
      <div className="response-skeleton" aria-hidden="true">
        {widths.map((width, index) => (
          <span key={index} style={{ width }} />
        ))}
      </div>
    </div>
  );
}

function ResponseState({
  tone,
  icon,
  kind,
  title,
  message,
  action,
  onRetry,
}: {
  tone: 'danger' | 'neutral';
  icon: ReactNode;
  kind: string;
  title: string;
  message: string;
  action?: ReactNode;
  onRetry: () => void;
}) {
  const t = useT();
  return (
    <div className="response-state">
      <div className={`response-state-orb ${tone}`}>{icon}</div>
      <span className={`response-state-kind ${tone}`}>{kind}</span>
      <h3>{title}</h3>
      <p className="response-state-message selectable">{message}</p>
      <div className="response-state-actions">
        {action}
        <button
          type="button"
          className={`btn ${action ? 'btn-ghost' : 'btn-primary'}`}
          onClick={onRetry}
        >
          <RotateCcw size={13} aria-hidden="true" />
          {t('common.retry')}
        </button>
      </div>
    </div>
  );
}