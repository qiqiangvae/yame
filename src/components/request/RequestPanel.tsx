import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Braces,
  Check,
  ChevronDown,
  Cloud,
  KeyRound,
  MoreHorizontal,
  Plus,
  Save,
  Send,
  Trash2,
  Wand2,
  WrapText,
} from 'lucide-react';
import type { AuthType, BodyType, KeyValue, RequestPatch } from '../../types';
import { activeEnvironmentOf, useApp } from '../../store';
import { findRequest, nodePathNames } from '../../lib/tree';
import { missingVariables } from '../../lib/wire';
import { prettyJson, relativeTime } from '../../lib/format';
import { Dropdown, EmptyState, IconButton, Spinner, type DropdownItem } from '../ui';
import { MethodSelect } from './MethodSelect';
import { UrlField } from './UrlField';
import { KeyValueTable } from './KeyValueTable';
import { BodyEditor } from './BodyEditor';
import { AuthEditor } from './AuthEditor';
import { REQUEST_NAME_FOCUS_EVENT } from './events';
import { HooksPanel } from '../hooks/HooksPanel';
import { useT, type MessageKey } from '../../i18n';

type EditorTab = 'params' | 'headers' | 'body' | 'auth' | 'docs' | 'hooks';

const BODY_TYPES: { id: BodyType; labelKey: MessageKey }[] = [
  { id: 'none', labelKey: 'request.bodyTypes.none' },
  { id: 'json', labelKey: 'request.bodyTypes.json' },
  { id: 'text', labelKey: 'request.bodyTypes.text' },
  { id: 'xml', labelKey: 'request.bodyTypes.xml' },
  { id: 'x-www-form-urlencoded', labelKey: 'request.bodyTypes.formUrlEncoded' },
  { id: 'form-data', labelKey: 'request.bodyTypes.formData' },
  { id: 'binary', labelKey: 'request.bodyTypes.binary' },
];

const AUTH_TYPES: { id: AuthType; labelKey: MessageKey }[] = [
  { id: 'none', labelKey: 'request.authTypes.none' },
  { id: 'bearer', labelKey: 'request.authTypes.bearer' },
  { id: 'basic', labelKey: 'request.authTypes.basic' },
  { id: 'apiKey', labelKey: 'request.authTypes.apiKey' },
];

function countRows(rows: KeyValue[]): number {
  return rows.filter((row) => row.enabled && row.key.trim()).length;
}

export function RequestPanel() {
  const t = useT();
  const data = useApp((state) => state.data);
  const activeTabId = useApp((state) => state.activeTabId);
  const dirty = useApp((state) =>
    state.activeTabId ? Boolean(state.dirty[state.activeTabId]) : false,
  );
  const saving = useApp((state) =>
    state.activeTabId ? Boolean(state.saving[state.activeTabId]) : false,
  );
  const sending = useApp((state) =>
    state.activeTabId ? Boolean(state.sending[state.activeTabId]) : false,
  );
  const env = useApp((state) => activeEnvironmentOf(state));
  const updateRequest = useApp((state) => state.updateRequest);
  const saveRequestNow = useApp((state) => state.saveRequestNow);
  const sendRequest = useApp((state) => state.sendRequest);
  const cancelRequest = useApp((state) => state.cancelRequest);
  const deleteNode = useApp((state) => state.deleteNode);
  const askConfirm = useApp((state) => state.askConfirm);
  const newRequest = useApp((state) => state.newRequest);
  const toast = useApp((state) => state.toast);
  const openWorkspaceSettings = useApp((state) => state.openWorkspaceSettings);

  const request = data ? findRequest(data.tree, activeTabId) : null;

  const [editorTabByRequest, setEditorTabByRequest] = useState<Record<string, EditorTab>>({});
  const [wrap, setWrap] = useState(false);
  const [paramAddVersion, setParamAddVersion] = useState(0);
  const [headerAddVersion, setHeaderAddVersion] = useState(0);
  const nameRef = useRef<HTMLInputElement>(null);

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

  const missing = useMemo(
    () => missingVariables(request?.url ?? '', env),
    [request?.url, env],
  );

  const patch = (next: RequestPatch) => {
    if (!request) return;
    updateRequest(request.id, next);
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

  const formatBody = () => {
    if (!request) return;
    const result = prettyJson(request.body.raw);
    if (!result.ok) {
      toast('error', t('request.formatError'));
      return;
    }
    patch({ body: { ...request.body, raw: result.text } });
  };

  if (!request) {
    return (
      <section className="request-panel content-card request-empty">
        <EmptyState
          icon={<Send size={22} />}
          title={t('request.empty.title')}
          description={t('request.empty.desc')}
          action={
            <button type="button" className="btn btn-primary" onClick={() => void newRequest()}>
              <Plus size={13} />
              {t('request.empty.new')}
            </button>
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
  const bodyTypeLabel = request.body.type
    ? t(BODY_TYPES.find((item) => item.id === request.body.type)?.labelKey ?? 'request.bodyTypes.none')
    : t('request.bodyTypes.none');
  const authTypeLabel = request.auth.type
    ? t(AUTH_TYPES.find((item) => item.id === request.auth.type)?.labelKey ?? 'request.authTypes.none')
    : t('request.authTypes.none');
  const isCodeBody = request.body.type === 'json' || request.body.type === 'text' || request.body.type === 'xml';
  const binaryMissing = request.body.type === 'binary' && !request.body.filePath;
  const saveState = saving ? 'saving' : dirty ? 'dirty' : 'saved';
  const savedAgo = relativeTime(request.updatedAt);
  const saveLabel = saving
    ? t('request.saving')
    : dirty
      ? t('request.unsaved')
      : t('request.saved', { ago: savedAgo || t('time.justNow') });

  const bodyTypeItems: DropdownItem[] = BODY_TYPES.map((item) => ({
    id: item.id,
    label: t(item.labelKey),
    selected: request.body.type === item.id,
    onSelect: () => patch({ body: { ...request.body, type: item.id } }),
  }));

  const authTypeItems: DropdownItem[] = AUTH_TYPES.map((item) => ({
    id: item.id,
    label: t(item.labelKey),
    selected: request.auth.type === item.id,
    onSelect: () => patch({ auth: { ...request.auth, type: item.id } }),
  }));

  const globalHooks = data?.hooks ?? [];
  const disabledGlobalHooks = new Set(request.disabledGlobalHookIds ?? []);
  const inheritedCount = globalHooks.filter((hook) => !disabledGlobalHooks.has(hook.id)).length;
  const hooksCount = (request.hooks ?? []).length + inheritedCount;

  const tabs: { id: EditorTab; label: string; count?: number; dot?: boolean }[] = [
    { id: 'params', label: t('request.tab.params'), count: paramsCount },
    { id: 'headers', label: t('request.tab.headers'), count: headersCount },
    { id: 'body', label: t('request.tab.body'), dot: request.body.type !== 'none' },
    { id: 'auth', label: t('request.tab.auth'), dot: request.auth.type !== 'none' },
    { id: 'docs', label: t('request.tab.docs') },
    { id: 'hooks', label: t('request.tab.hooks'), count: hooksCount },
  ];

  return (
    <section className="request-panel content-card" aria-label={t('request.builder')}>
      <header className="request-head">
        <div className="request-title">
          <input
            ref={nameRef}
            className="request-name-input"
            style={{ width: `${Math.min(Math.max(request.name.length + 1, 7), 40)}ch` }}
            value={request.name}
            onChange={(event) => patch({ name: event.target.value })}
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
          <span
            className={`save-status ${saveState}`}
            role="status"
            title={dirty ? t('request.dirtyTitle') : t('request.savedTitle')}
          >
            {saving ? (
              <Spinner size={11} />
            ) : dirty ? (
              <Cloud size={12} />
            ) : (
              <Check size={12} />
            )}
            <span>{saveLabel}</span>
          </span>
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
          onEnter={() => void sendRequest(request.id)}
        />
        <div className="url-actions">
          <button
            type="button"
            className={`url-save ${dirty ? 'dirty' : ''}`}
            aria-label={t('request.saveAria')}
            title={t('request.saveTitle')}
            disabled={saving}
            onClick={() => void saveRequestNow(request.id)}
          >
            {saving ? <Spinner size={13} /> : <Save size={14} />}
          </button>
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
          </button>
        </div>
      </div>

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

      <div className="request-subtabs" role="tablist" aria-label={t('request.sections')}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={editorTab === tab.id}
            className={`request-subtab ${editorTab === tab.id ? 'on' : ''}`}
            onClick={() => selectEditorTab(tab.id)}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' ? (
              <span className="request-count">{tab.count}</span>
            ) : null}
            {tab.dot ? <span className="request-dot" aria-label={t('request.configured')} /> : null}
            {editorTab === tab.id ? (
              <motion.span
                layoutId="request-subtab-underline"
                className="request-subtab-underline"
                transition={{ type: 'spring', stiffness: 520, damping: 38 }}
              />
            ) : null}
          </button>
        ))}

        <div className="request-subtabs-right">
          {editorTab === 'params' ? (
            <button
              type="button"
              className="request-ghost-btn"
              onClick={() => setParamAddVersion((value) => value + 1)}
            >
              <Plus size={11} />
              {t('request.addParam')}
            </button>
          ) : null}

          {editorTab === 'headers' ? (
            <button
              type="button"
              className="request-ghost-btn"
              onClick={() => setHeaderAddVersion((value) => value + 1)}
            >
              <Plus size={11} />
              {t('request.addHeader')}
            </button>
          ) : null}

          {editorTab === 'body' ? (
            <>
              {isCodeBody ? (
                <IconButton
                  size="sm"
                  active={wrap}
                  label={wrap ? t('request.wrapOn') : t('request.wrapOff')}
                  icon={<WrapText size={13} />}
                  onClick={() => setWrap((value) => !value)}
                />
              ) : null}
              {request.body.type === 'json' ? (
                <button
                  type="button"
                  className="request-ghost-btn"
                  onClick={formatBody}
                  title={t('request.formatTitle')}
                >
                  <Wand2 size={11} />
                  {t('request.format')}
                </button>
              ) : null}
              <Dropdown
                align="right"
                width={208}
                items={bodyTypeItems}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className="request-type-btn"
                    onClick={toggle}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    aria-label={t('request.bodyTypeAria', { type: bodyTypeLabel })}
                    title={t('request.changeBodyType')}
                  >
                    <Braces size={11} />
                    <span>{bodyTypeLabel}</span>
                    <ChevronDown size={10} className="chev" />
                  </button>
                )}
              />
            </>
          ) : null}

          {editorTab === 'auth' ? (
            <Dropdown
              align="right"
              width={172}
              items={authTypeItems}
              trigger={({ open, toggle }) => (
                <button
                  type="button"
                  className="request-type-btn"
                  onClick={toggle}
                  aria-haspopup="menu"
                  aria-expanded={open}
                  aria-label={t('request.authTypeAria', { type: authTypeLabel })}
                  title={t('request.changeAuthType')}
                >
                  <KeyRound size={11} />
                  <span>{authTypeLabel}</span>
                  <ChevronDown size={10} className="chev" />
                </button>
              )}
            />
          ) : null}
        </div>
      </div>

      <div className="request-content" role="tabpanel">
        {editorTab === 'params' ? (
          <KeyValueTable<KeyValue>
            rows={request.params}
            onChange={(params) => patch({ params })}
            makeRow={() => ({ key: '', value: '', enabled: true })}
            noun={t('kv.noun.param')}
            emptyLabel={t('request.paramsEmpty')}
            addVersion={paramAddVersion}
          />
        ) : null}

        {editorTab === 'headers' ? (
          <KeyValueTable<KeyValue>
            rows={request.headers}
            onChange={(headers) => patch({ headers })}
            makeRow={() => ({ key: '', value: '', enabled: true })}
            noun={t('kv.noun.header')}
            emptyLabel={t('request.headersEmpty')}
            addVersion={headerAddVersion}
          />
        ) : null}

        {editorTab === 'body' ? (
          <BodyEditor
            request={request}
            wrap={wrap}
            updateBody={(body) => patch({ body })}
          />
        ) : null}

        {editorTab === 'auth' ? (
          <AuthEditor
            auth={request.auth}
            update={(authPatch) => patch({ auth: { ...request.auth, ...authPatch } })}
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
      </div>
    </section>
  );
}