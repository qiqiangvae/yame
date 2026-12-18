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

type EditorTab = 'params' | 'headers' | 'body' | 'auth' | 'docs';

const BODY_TYPES: { id: BodyType; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'json', label: 'JSON' },
  { id: 'text', label: 'Text' },
  { id: 'xml', label: 'XML' },
  { id: 'x-www-form-urlencoded', label: 'Form URL-encoded' },
  { id: 'form-data', label: 'Form Data' },
  { id: 'binary', label: 'Binary' },
];

const AUTH_TYPES: { id: AuthType; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'bearer', label: 'Bearer' },
  { id: 'basic', label: 'Basic' },
  { id: 'apiKey', label: 'API Key' },
];

function countRows(rows: KeyValue[]): number {
  return rows.filter((row) => row.enabled && row.key.trim()).length;
}

export function RequestPanel() {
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
      title: 'Delete request?',
      message: `"${request.name}" will be permanently deleted from this workspace.`,
      confirmLabel: 'Delete request',
      danger: true,
    });
    if (confirmed) await deleteNode(request.id);
  };

  const formatBody = () => {
    if (!request) return;
    const result = prettyJson(request.body.raw);
    if (!result.ok) {
      toast('error', 'Could not format JSON. Fix the syntax and try again.');
      return;
    }
    patch({ body: { ...request.body, raw: result.text } });
  };

  if (!request) {
    return (
      <section className="request-panel content-card request-empty">
        <EmptyState
          icon={<Send size={22} />}
          title="Open a request or press ⌘T"
          description="Choose a request from the sidebar, or start a new one."
          action={
            <button type="button" className="btn btn-primary" onClick={() => void newRequest()}>
              <Plus size={13} />
              New request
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
  const bodyTypeLabel =
    BODY_TYPES.find((item) => item.id === request.body.type)?.label ?? 'None';
  const authTypeLabel =
    AUTH_TYPES.find((item) => item.id === request.auth.type)?.label ?? 'None';
  const isCodeBody = request.body.type === 'json' || request.body.type === 'text' || request.body.type === 'xml';
  const binaryMissing = request.body.type === 'binary' && !request.body.filePath;
  const saveState = saving ? 'saving' : dirty ? 'dirty' : 'saved';
  const savedAgo = relativeTime(request.updatedAt);
  const saveLabel = saving ? 'Saving…' : dirty ? 'Unsaved' : `Saved ${savedAgo || 'just now'}`;

  const bodyTypeItems: DropdownItem[] = BODY_TYPES.map((item) => ({
    id: item.id,
    label: item.label,
    selected: request.body.type === item.id,
    onSelect: () => patch({ body: { ...request.body, type: item.id } }),
  }));

  const authTypeItems: DropdownItem[] = AUTH_TYPES.map((item) => ({
    id: item.id,
    label: item.label,
    selected: request.auth.type === item.id,
    onSelect: () => patch({ auth: { ...request.auth, type: item.id } }),
  }));

  const tabs: { id: EditorTab; label: string; count?: number; dot?: boolean }[] = [
    { id: 'params', label: 'Params', count: paramsCount },
    { id: 'headers', label: 'Headers', count: headersCount },
    { id: 'body', label: 'Body', dot: request.body.type !== 'none' },
    { id: 'auth', label: 'Auth', dot: request.auth.type !== 'none' },
    { id: 'docs', label: 'Docs' },
  ];

  return (
    <section className="request-panel content-card" aria-label="Request builder">
      <header className="request-head">
        <div className="request-title">
          <input
            ref={nameRef}
            className="request-name-input"
            style={{ width: `${Math.min(Math.max(request.name.length + 1, 7), 40)}ch` }}
            value={request.name}
            onChange={(event) => patch({ name: event.target.value })}
            placeholder="Request name"
            spellCheck={false}
            aria-label="Request name"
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
            title={dirty ? 'Changes save automatically' : 'All changes saved'}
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
                label: 'Delete request',
                icon: <Trash2 size={13} />,
                danger: true,
                onSelect: () => void handleDelete(),
              },
            ]}
            trigger={({ open, toggle }) => (
              <IconButton
                label="Request options"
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
            aria-label="Save request"
            title="Save request (⌘S)"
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
                ? 'Choose a binary file before sending'
                : sending
                  ? 'Cancel request'
                  : 'Send request (⌘↵)'
            }
            aria-label={sending ? 'Cancel request' : 'Send request'}
            onClick={() => {
              if (sending) cancelRequest(request.id);
              else void sendRequest(request.id);
            }}
          >
            {sending ? (
              <>
                <Spinner size={13} />
                <span>Cancel</span>
              </>
            ) : (
              <>
                <Send size={14} />
                <span>Send</span>
              </>
            )}
          </button>
        </div>
      </div>

      {missing.length ? (
        <div className="request-url-warning" role="status">
          <AlertTriangle size={11} />
          <span>
            Unknown variable{missing.length > 1 ? 's' : ''}{' '}
            {missing.map((name, index) => (
              <span key={name}>
                {index > 0 ? ', ' : ''}
                <code>&quot;{name}&quot;</code>
              </span>
            ))}
          </span>
        </div>
      ) : null}

      <div className="request-subtabs" role="tablist" aria-label="Request sections">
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
            {tab.dot ? <span className="request-dot" aria-label="Configured" /> : null}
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
              Add param
            </button>
          ) : null}

          {editorTab === 'headers' ? (
            <button
              type="button"
              className="request-ghost-btn"
              onClick={() => setHeaderAddVersion((value) => value + 1)}
            >
              <Plus size={11} />
              Add header
            </button>
          ) : null}

          {editorTab === 'body' ? (
            <>
              {isCodeBody ? (
                <IconButton
                  size="sm"
                  active={wrap}
                  label={wrap ? 'Disable word wrap' : 'Enable word wrap'}
                  icon={<WrapText size={13} />}
                  onClick={() => setWrap((value) => !value)}
                />
              ) : null}
              {request.body.type === 'json' ? (
                <button
                  type="button"
                  className="request-ghost-btn"
                  onClick={formatBody}
                  title="Format JSON"
                >
                  <Wand2 size={11} />
                  Format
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
                    aria-label={`Request body type: ${bodyTypeLabel}`}
                    title="Change body type"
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
                  aria-label={`Authentication type: ${authTypeLabel}`}
                  title="Change authentication type"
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
            noun="param"
            emptyLabel="No params yet. Add one below."
            addVersion={paramAddVersion}
          />
        ) : null}

        {editorTab === 'headers' ? (
          <KeyValueTable<KeyValue>
            rows={request.headers}
            onChange={(headers) => patch({ headers })}
            makeRow={() => ({ key: '', value: '', enabled: true })}
            noun="header"
            emptyLabel="No headers yet. Add one below."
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
            placeholder="Describe this request — its purpose, parameters, and any notes for your team…"
            aria-label="Request documentation"
            spellCheck
          />
        ) : null}
      </div>
    </section>
  );
}