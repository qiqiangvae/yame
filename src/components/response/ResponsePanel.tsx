import { useEffect, useMemo, useState, type ReactNode } from 'react';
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
  WrapText,
  X,
} from 'lucide-react';
import { save } from '@tauri-apps/plugin-dialog';
import { api } from '../../api';
import { useApp } from '../../store';
import { findRequest } from '../../lib/tree';
import { HookRunLog } from '../hooks/HookRunLog';
import {
  contentTypeKind,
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
  makeSaveFileName,
  prettyBody,
  saveExtensionFor,
  timingSummary,
  type SaveExtension,
} from './responseUtils';
import { useT } from '../../i18n';

type ResponseTab = 'body' | 'cookies' | 'timing' | 'hooks';

/** Keeps the send clock across tab switches (store drops startedAt on success). */
const rememberedStarts = new Map<string, number>();

export function ResponsePanel() {
  const activeTabId = useApp((state) => state.activeTabId);
  return <ResponseView key={activeTabId ?? '__no-tab__'} tabId={activeTabId} />;
}

function ResponseView({ tabId }: { tabId: string | null }) {
  const t = useT();
  const responseState = useApp((state) =>
    tabId ? state.responses[tabId] : undefined,
  );
  const data = useApp((state) => state.data);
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
  const toast = useApp((state) => state.toast);

  const request = data ? findRequest(data.tree, tabId) : null;
  const allHooks = [...(data?.hooks ?? []), ...(request?.hooks ?? [])];
  const status = responseState?.status ?? 'idle';
  const response = responseState?.response ?? null;
  const sentRequest = responseState?.sentRequest;
  const curlCommand = sentRequest ? buildCurlCommand(sentRequest) : null;
  const loading = status === 'loading';
  const startedAtFromState = responseState?.startedAt;
  const startedAt =
    startedAtFromState ?? (tabId ? rememberedStarts.get(tabId) : undefined);

  const [tab, setTab] = useState<ResponseTab>('body');
  const [pretty, setPretty] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [windowNarrow, setWindowNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1100px)').matches,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);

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

  const bodyText = response?.bodyText ?? null;
  const hasTextBody = bodyText !== null && bodyText.length > 0;
  const hasBinaryBody = Boolean(response?.bodyBase64);
  const kind = contentTypeKind(response?.contentType ?? null);

  const parsed = useMemo(() => prettyBody(bodyText), [bodyText]);
  const jsonEligible =
    hasTextBody && (kind === 'json' || parsed?.ok === true);
  const prettyUsable = jsonEligible && parsed?.ok === true;
  const effectivePretty = pretty && prettyUsable;
  const displayText = hasTextBody
    ? effectivePretty && parsed?.ok
      ? parsed.text
      : bodyText
    : null;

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
  }

  const canSave =
    tab === 'body' && Boolean(response) && (displayText !== null || hasBinaryBody);
  const saveExtension: SaveExtension = saveExtensionFor(response, jsonEligible);
  const filterName =
    saveExtension === 'json'
      ? t('response.saveFilter.json')
      : saveExtension === 'txt'
        ? t('response.saveFilter.text')
        : t('response.saveFilter.binary');

  const copyValue = async (text: string, message: string) => {
    try {
      await copyToClipboard(text);
      toast('success', message);
    } catch (error) {
      toast('error', t('response.copyFailed', { error: String(error) }));
    }
  };

  const handleSave = async () => {
    if (!response || !canSave) return;
    const isBase64 = displayText === null && hasBinaryBody;
    const contents = isBase64 ? (response.bodyBase64 ?? '') : (displayText ?? '');
    try {
      const path = await save({
        defaultPath: makeSaveFileName(response.status, saveExtension),
        filters: [{ name: filterName, extensions: [saveExtension] }],
      });
      if (!path) return;
      await api.writeExportFile(path, contents, isBase64);
      toast('success', t('response.saved'));
    } catch (error) {
      toast('error', t('response.saveFailed', { error: String(error) }));
    }
  };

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
            request ? t('response.empty.request') : t('response.empty.noRequest')
          }
          description={
            request
              ? t('response.empty.description')
              : t('response.empty.noRequestDesc')
          }
          action={
            request ? (
              <div className="response-idle-action">
                <div className="response-idle-target">
                  <MethodBadge method={request.method} size="xs" />
                  <span title={request.url || undefined}>
                    {request.url || t('response.noUrl')}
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
  const detailsVisible = !windowNarrow || detailsOpen;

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
              {tab === 'body' && jsonEligible ? (
                <>
                  <div
                    className="segmented response-format"
                    role="group"
                    aria-label={t('response.formatAria')}
                  >
                    <button
                      type="button"
                      className={effectivePretty ? 'on' : ''}
                      aria-pressed={effectivePretty}
                      disabled={!prettyUsable}
                      title={
                        prettyUsable
                          ? t('response.prettyTitle')
                          : t('response.prettyUnavailable')
                      }
                      onClick={() => setPretty(true)}
                    >
                      {t('response.pretty')}
                    </button>
                    <button
                      type="button"
                      className={!effectivePretty ? 'on' : ''}
                      aria-pressed={!effectivePretty}
                      onClick={() => setPretty(false)}
                    >
                      {t('response.raw')}
                    </button>
                  </div>
                  <div className="divider-v" aria-hidden="true" />
                </>
              ) : null}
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
          kind={errorKind}
          title={errorTitle}
          message={
            response?.error?.message || t('response.errorBody')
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
        <>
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
            </div>
            <div className="response-tabs-right">
              {tab === 'body' && hasTextBody ? (
                <IconButton
                  size="sm"
                  label={wrap ? t('response.wrapOn') : t('response.wrapOff')}
                  icon={<WrapText size={13} />}
                  active={wrap}
                  aria-pressed={wrap}
                  onClick={() => setWrap((value) => !value)}
                />
              ) : null}
            </div>
          </div>

          <div
            className="response-body"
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
                  wrap={wrap}
                  onSave={() => void handleSave()}
                />
                {detailsVisible ? (
                  <>
                    {windowNarrow ? (
                      <button
                        type="button"
                        className="response-details-scrim"
                        aria-label={t('response.detailsClose')}
                        onClick={() => setDetailsOpen(false)}
                      />
                    ) : null}
                    <ResponseDetails
                      response={response}
                      overlay={windowNarrow}
                      requestHeaders={sentRequest?.headers ?? null}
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
              />
            ) : null}
          </div>
        </>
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
  onRetry,
}: {
  tone: 'danger' | 'neutral';
  icon: ReactNode;
  kind: string;
  title: string;
  message: string;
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
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          <RotateCcw size={13} aria-hidden="true" />
          {t('common.retry')}
        </button>
      </div>
    </div>
  );
}