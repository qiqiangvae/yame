import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ClipboardPaste,
  Clock,
  History,
  MoreHorizontal,
  Plus,
  Send,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { BodyType, KeyValue, RequestPatch } from '../../types';
import { activeEnvironmentOf, useApp } from '../../store';
import { findRequest, nodePathNames } from '../../lib/tree';
import { buildWireRequest, missingVariables, withTempVariables } from '../../lib/wire';
import { buildCurlCommand } from '../../lib/curl';
import { copyToClipboard } from '../../lib/clipboard';
import {
  Dropdown,
  EmptyState,
  IconButton,
  PinButton,
  Segmented,
  Spinner,
  TabGroup,
} from '../ui';
import { MethodSelect } from './MethodSelect';
import { UrlField } from './UrlField';
import { KeyValueTable } from './KeyValueTable';
import { BodyEditor } from './BodyEditor';
import { AuthEditor } from './AuthEditor';
import { REQUEST_AUTH_FOCUS_EVENT, REQUEST_NAME_FOCUS_EVENT } from './events';
import { HooksPanel } from '../hooks/HooksPanel';
import { AssertionsPanel } from '../assertions/AssertionsPanel';
import { HistoryRequestPanel } from './HistoryRequestPanel';
import { CookieJarBar } from './CookieJarBar';
import { useT, type MessageKey } from '../../i18n';

type EditorTab = 'params' | 'headers' | 'body' | 'auth' | 'docs' | 'hooks' | 'assertions';

const BODY_TYPES: { id: BodyType; labelKey: MessageKey }[] = [
  { id: 'none', labelKey: 'request.bodyTypes.none' },
  { id: 'json', labelKey: 'request.bodyTypes.json' },
  { id: 'text', labelKey: 'request.bodyTypes.text' },
  { id: 'xml', labelKey: 'request.bodyTypes.xml' },
  { id: 'x-www-form-urlencoded', labelKey: 'request.bodyTypes.formUrlEncoded' },
  { id: 'form-data', labelKey: 'request.bodyTypes.formData' },
  { id: 'binary', labelKey: 'request.bodyTypes.binary' },
];

function countRows(rows: KeyValue[]): number {
  return rows.filter((row) => row.enabled && row.key.trim()).length;
}

/**
 * Width of the title field in `ch`. A CJK glyph is roughly 1.8 of those units,
 * so counting characters alone clips every Chinese request name.
 */
const WIDE_GLYPH =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;
function nameUnits(name: string): number {
  let units = 1;
  for (const char of name) units += WIDE_GLYPH.test(char) ? 1.8 : 1;
  return units;
}

export function RequestPanel() {
  const t = useT();
  const data = useApp((state) => state.data);
  const activeTabId = useApp((state) => state.activeTabId);
  const historyEntry = useApp((state) =>
    state.activeTabId ? state.historyTabs[state.activeTabId] : undefined,
  );
  const snapshotRequest = useApp((state) =>
    state.activeTabId ? state.snapshotRequests[state.activeTabId] : undefined,
  );
  const sending = useApp((state) =>
    state.activeTabId ? Boolean(state.sending[state.activeTabId]) : false,
  );
  const env = useApp((state) => activeEnvironmentOf(state));
  const globalTimeoutSeconds = Math.round(
    useApp((state) => state.config.request.timeoutMs) / 1000,
  );
  const updateRequest = useApp((state) => state.updateRequest);
  const sendRequest = useApp((state) => state.sendRequest);
  const cancelRequest = useApp((state) => state.cancelRequest);
  const deleteNode = useApp((state) => state.deleteNode);
  const askConfirm = useApp((state) => state.askConfirm);
  const newRequest = useApp((state) => state.newRequest);
  const openCurlPaste = useApp((state) => state.openCurlPaste);
  const setSidebarMode = useApp((state) => state.setSidebarMode);
  const setHistoryOnlyCurrent = useApp((state) => state.setHistoryOnlyCurrent);
  const historyOnlyCurrent = useApp((state) => state.historyOnlyCurrent);
  const sidebarMode = useApp((state) => state.sidebarMode);
  const sidebarCollapsed = useApp((state) => state.config.ui.sidebarCollapsed);
  const patchConfig = useApp((state) => state.patchConfig);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);
  const toast = useApp((state) => state.toast);
  const defaults = useApp((state) => state.config.request);
  const cookieJar = useApp((state) =>
    state.activeTabId
      ? (state.responses[state.activeTabId]?.response?.cookieJar ?? null)
      : null,
  );

  const request = data ? findRequest(data.tree, activeTabId) : null;

  const tempVariables = useApp((state) => state.tempVariables);
  const effectiveEnv = useMemo(
    () => withTempVariables(env, tempVariables),
    [env, tempVariables],
  );

  const missing = useMemo(
    () => missingVariables(request?.url ?? '', effectiveEnv),
    [request?.url, effectiveEnv],
  );

  const [editorTabByRequest, setEditorTabByRequest] = useState<Record<string, EditorTab>>({});
  const nameRef = useRef<HTMLInputElement>(null);
  // The name field is as wide as its text, but it is only re-measured when
  // editing ends: growing on every keystroke would shift the breadcrumb beside it.
  const [frozenNameWidth, setFrozenNameWidth] = useState<number | null>(null);
  const nameWidth = Math.min(Math.max(nameUnits(request?.name ?? ''), 16), 40);

  useEffect(() => {
    const onFocusName = () => {
      window.setTimeout(() => {
        const input = nameRef.current;
        if (!input) return;
        input.focus();
        input.select();
      }, 30);
    };
    window.addEventListener(REQUEST_NAME_FOCUS_EVENT, onFocusName);
    return () => window.removeEventListener(REQUEST_NAME_FOCUS_EVENT, onFocusName);
  }, []);

  useEffect(() => {
    if (!request) return;
    const onFocusAuth = () => {
      setEditorTabByRequest((current) => ({ ...current, [request.id]: 'auth' }));
      window.setTimeout(() => {
        document
          .getElementById('auth-oauth-status')
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 40);
    };
    window.addEventListener(REQUEST_AUTH_FOCUS_EVENT, onFocusAuth);
    return () => window.removeEventListener(REQUEST_AUTH_FOCUS_EVENT, onFocusAuth);
  }, [request]);

  const patch = (next: RequestPatch) => {
    if (!request) return;
    updateRequest(request.id, next);
  };

  // The request as it would leave right now: variables resolved against the
  // active environment. Hooks never run here, and the jar only contributes the
  // cookies a previous send of this same request already collected.
  const copyCurl = async () => {
    if (!request) return;
    const built = buildWireRequest(request, effectiveEnv, defaults);
    const jarCookie = cookieJar && cookieJar.scope !== 'off' ? cookieJar.sent : null;
    try {
      await copyToClipboard(buildCurlCommand(built.input, jarCookie));
    } catch (error) {
      toast('error', t('response.copyFailed', { error: String(error) }));
      return;
    }
    if (built.missing.length) {
      toast(
        'info',
        t('request.curlMissing', {
          names: built.missing.map((name) => `"${name}"`).join(', '),
        }),
      );
    } else if (request.auth.type === 'oauth2') {
      toast('info', t('request.curlOAuth'));
    } else {
      toast('success', t('request.curlCopied'));
    }
  };

  const handleDelete = async () => {
    if (!request) return;
    const confirmed = await askConfirm({
      title: t('request.deleteTitle'),
      message: t('request.deleteMessage', { name: request.name }),
      confirmLabel: t('request.deleteConfirm'),
      danger: true,
    });
    if (confirmed) await deleteNode(request.id);
  };

  if (historyEntry) {
    return <HistoryRequestPanel entry={historyEntry} request={snapshotRequest} />;
  }

  if (!request) {
    return (
      <section className="request-panel content-card request-empty">
        <EmptyState
          icon={<Send size={22} />}
          title={t('request.empty.title')}
          description={t('request.empty.desc')}
          action={
            <>
              <button type="button" className="btn btn-primary" onClick={() => void newRequest()}>
                <Plus size={13} />
                {t('request.empty.new')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => openCurlPaste(null)}
              >
                <ClipboardPaste size={13} />
                {t('curl.paste')}
              </button>
            </>
          }
        />
      </section>
    );
  }

  // Default to Body for requests that send one; otherwise Params is the most
  // useful first view. Per-request choices are remembered while the app runs.
  const defaultEditorTab: EditorTab = request.body.type !== 'none' ? 'body' : 'params';
  const editorTab = editorTabByRequest[request.id] ?? defaultEditorTab;
  const selectEditorTab = (tab: EditorTab) => {
    setEditorTabByRequest((current) => ({ ...current, [request.id]: tab }));
  };

  const path = data ? nodePathNames(data.tree, request.id).join(' / ') : '';
  const paramsCount = countRows(request.params);
  const headersCount = countRows(request.headers);
  const binaryMissing = request.body.type === 'binary' && !request.body.filePath;
  const timeoutSeconds =
    request.timeoutMs && request.timeoutMs > 0
      ? Math.round(request.timeoutMs / 1000)
      : '';

  const bodyTypeOptions = BODY_TYPES.map((item) => ({ id: item.id, label: t(item.labelKey) }));

  const globalHooks = data?.hooks ?? [];
  const disabledGlobalHooks = new Set(request.disabledGlobalHookIds ?? []);
  const inheritedCount = globalHooks.filter((hook) => !disabledGlobalHooks.has(hook.id)).length;
  const hooksCount = (request.hooks ?? []).length + inheritedCount;
  const assertionsCount = (request.assertions ?? []).length;

  const tabs: { id: EditorTab; label: string; count?: number; dot?: boolean }[] = [
    { id: 'params', label: t('request.tab.params'), count: paramsCount },
    { id: 'headers', label: t('request.tab.headers'), count: headersCount },
    { id: 'body', label: t('request.tab.body'), dot: request.body.type !== 'none' },
    { id: 'auth', label: t('request.tab.auth'), dot: request.auth.type !== 'none' },
    { id: 'hooks', label: t('request.tab.hooks'), count: hooksCount },
    { id: 'assertions', label: t('request.tab.assertions'), count: assertionsCount },
    { id: 'docs', label: t('request.tab.docs') },
  ];

  return (
    <section className="request-panel content-card" aria-label={t('request.builder')}>
      <header className="request-head">
        <div className="request-title">
          <input
            ref={nameRef}
            className="request-name-input"
            style={{ width: `${frozenNameWidth ?? nameWidth}ch` }}
            value={request.name}
            onChange={(event) => patch({ name: event.target.value })}
            onFocus={() => setFrozenNameWidth(nameWidth)}
            onBlur={() => setFrozenNameWidth(null)}
            placeholder={t('request.namePlaceholder')}
            spellCheck={false}
            aria-label={t('request.nameAria')}
          />
          {path ? (
            <span className="request-path" title={path}>
              {path}
            </span>
          ) : null}
        </div>
        <div className="request-head-right">
          <label
            className={`timeout-field${timeoutSeconds ? ' explicit' : ''}`}
            title={t('request.timeoutTitle', { seconds: globalTimeoutSeconds })}
          >
            <Clock size={11} />
            <input
              type="number"
              min={1}
              max={300}
              step={1}
              value={timeoutSeconds}
              placeholder={String(globalTimeoutSeconds)}
              aria-label={t('request.timeoutAria')}
              onChange={(event) => {
                const seconds = Number(event.target.value);
                patch({
                  timeoutMs:
                    event.target.value === '' || !Number.isFinite(seconds) || seconds <= 0
                      ? null
                      : Math.round(seconds) * 1000,
                });
              }}
            />
            <span className="unit">s</span>
          </label>
          <IconButton
            label={t('request.history')}
            active={historyOnlyCurrent && sidebarMode === 'history'}
            icon={<History size={14} />}
            onClick={() => {
              if (sidebarCollapsed) {
                void patchConfig({ ui: { sidebarCollapsed: false } });
              }
              setHistoryOnlyCurrent(true);
              setSidebarMode('history');
            }}
          />
          <IconButton
            label={t('request.copyCurl')}
            title={hooksCount ? t('request.copyCurlNoHooks') : t('request.copyCurl')}
            icon={<Terminal size={14} />}
            onClick={() => void copyCurl()}
          />
          <PinButton id={request.id} />
          <Dropdown
            align="right"
            width={186}
            items={[
              {
                id: 'delete',
                label: t('request.deleteAction'),
                icon: <Trash2 size={13} />,
                danger: true,
                onSelect: () => void handleDelete(),
              },
            ]}
            trigger={({ open, toggle }) => (
              <IconButton
                label={t('request.options')}
                icon={<MoreHorizontal size={15} />}
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
              />
            )}
          />
        </div>
      </header>

      <div className="request-url-row">
        <MethodSelect method={request.method} onChange={(method) => patch({ method })} />
        <UrlField
          value={request.url}
          env={env}
          onChange={(url) => patch({ url })}
          onSplitPaste={(url, params) =>
            patch({ url, params: [...request.params, ...params] })
          }
          onEnter={() => void sendRequest(request.id)}
        />
        <div className="url-actions">
          <button
            type="button"
            className={`send-btn ${sending ? 'cancel' : ''}`}
            disabled={!sending && binaryMissing}
            title={
              binaryMissing && !sending
                ? t('request.binaryMissing')
                : sending
                  ? t('request.cancelTitle')
                  : t('request.sendTitle')
            }
            aria-label={sending ? t('request.cancelAria') : t('request.sendAria')}
            onClick={() => {
              if (sending) cancelRequest(request.id);
              else void sendRequest(request.id);
            }}
          >
            {/* Keyed so Send ⇄ Cancel fades the new label in instead of
                swapping the icon and text in one frame. */}
            <span className="send-btn-content" key={sending ? 'cancel' : 'send'}>
              {sending ? (
                <>
                  <Spinner size={13} />
                  <span>{t('request.cancel')}</span>
                </>
              ) : (
                <>
                  <Send size={14} />
                  <span>{t('request.send')}</span>
                </>
              )}
            </span>
          </button>
        </div>
      </div>

      <TabGroup
        className="request-subtabs"
        ariaLabel={t('request.sections')}
        value={editorTab}
        onChange={(id) => selectEditorTab(id as EditorTab)}
        items={tabs.map((tab) => ({
          id: tab.id,
          label: tab.label,
          count: tab.count,
          dot: tab.dot ? 'accent' : undefined,
          dotLabel: tab.dot ? t('request.configured') : undefined,
        }))}
      />

      <div className="request-content" role="tabpanel">
        {/* Floats over the tab content like the JSON warning floats over the
            code, so a variable left unresolved never shifts the layout. */}
        {missing.length ? (
          <div className="request-url-warning" role="status">
            <AlertTriangle size={11} />
            <span>
              {t('request.unknownVariable', {
                count: missing.length,
                names: missing.map((name) => `"${name}"`).join(', '),
              })}
            </span>
          </div>
        ) : null}
        {editorTab === 'params' ? (
          <KeyValueTable<KeyValue>
            rows={request.params}
            onChange={(params) => patch({ params })}
            makeRow={() => ({ key: '', value: '', enabled: true })}
            noun={t('kv.noun.param')}
            emptyLabel={t('request.paramsEmpty')}
            env={env}
          />
        ) : null}

        {editorTab === 'headers' ? (
          <>
            <CookieJarBar
              request={request}
              onManage={() => openWorkspaceSettings('cookies')}
            />
            <KeyValueTable<KeyValue>
              rows={request.headers}
              onChange={(headers) => patch({ headers })}
              makeRow={() => ({ key: '', value: '', enabled: true })}
              noun={t('kv.noun.header')}
              emptyLabel={t('request.headersEmpty')}
              env={env}
            />
          </>

        ) : null}

        {editorTab === 'body' ? (
          <div className="body-panel">
            <div className="body-toolbar">
              <Segmented
                value={request.body.type}
                options={bodyTypeOptions}
                onChange={(type) => patch({ body: { ...request.body, type } })}
                ariaLabel={t('request.bodyTypeAria')}
                scroll
              />
            </div>
            <BodyEditor
              request={request}
              env={env}
              updateBody={(body) => patch({ body })}
            />
          </div>
        ) : null}

        {editorTab === 'auth' ? (
          <AuthEditor
            auth={request.auth}
            env={env}
            update={(authPatch) => patch({ auth: { ...request.auth, ...authPatch } })}
            workspaceId={data?.workspace.id ?? ''}
          />
        ) : null}

        {editorTab === 'docs' ? (
          <textarea
            className="docs-area"
            value={request.docs}
            onChange={(event) => patch({ docs: event.target.value })}
            placeholder={t('request.docsPlaceholder')}
            aria-label={t('request.docsAria')}
            spellCheck
          />
        ) : null}

        {editorTab === 'hooks' && data ? (
          <HooksPanel
            request={request}
            globalHooks={globalHooks}
            tree={data.tree}
            workspaceName={data.workspace.name}
            onPatch={patch}
            onOpenWorkspaceHooks={() => openWorkspaceSettings('hooks')}
          />
        ) : null}

        {editorTab === 'assertions' ? (
          <AssertionsPanel request={request} onPatch={patch} />
        ) : null}
      </div>
    </section>
  );
}