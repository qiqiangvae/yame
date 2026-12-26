import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  RefreshCw,
  ShieldOff,
} from 'lucide-react';
import type {
  AuthConfig,
  AuthType,
  Environment,
  OAuth2Config,
  OAuthClientAuth,
  OAuthGrantType,
  OAuthToken,
} from '../../types';
import { api } from '../../api';
import { useApp } from '../../store';
import { Dropdown, EmptyState, Segmented, Spinner } from '../ui';
import { defaultOAuth2Config, defaultOAuthRedirectUri } from '../../lib/auth';
import { resolveOAuthAuthInput } from '../../lib/wire';
import {
  VariableInput,
  secretKeysInTemplate,
  setSecretGroupRevealed,
  useVariableContext,
} from './VarRender';
import { getLanguageTag, t, useT, type MessageKey } from '../../i18n';

const AUTH_TYPES: { id: AuthType; labelKey: MessageKey }[] = [
  { id: 'none', labelKey: 'request.authTypes.none' },
  { id: 'bearer', labelKey: 'request.authTypes.bearer' },
  { id: 'basic', labelKey: 'request.authTypes.basic' },
  { id: 'apiKey', labelKey: 'request.authTypes.apiKey' },
  { id: 'oauth2', labelKey: 'request.authTypes.oauth2' },
];

const GRANT_TYPES: { id: OAuthGrantType; labelKey: MessageKey }[] = [
  { id: 'authorization_code', labelKey: 'oauth.grant.authorization_code' },
  { id: 'client_credentials', labelKey: 'oauth.grant.client_credentials' },
  { id: 'refresh_token', labelKey: 'oauth.grant.refresh_token' },
  { id: 'password', labelKey: 'oauth.grant.password' },
];

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  env: Environment | null;
  onChange: (value: string) => void;
}

function SecretField({ id, label, value, placeholder, env, onChange }: SecretFieldProps) {
  const t = useT();
  const ctx = useVariableContext(env);
  const [visible, setVisible] = useState(false);

  // The field has one eye: revealing it also reveals the secret variables it
  // references, so a token is never left half-hidden behind a second button.
  const toggleVisible = () => {
    const next = !visible;
    setVisible(next);
    setSecretGroupRevealed(ctx, secretKeysInTemplate(value, ctx), next);
  };

  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <div className="auth-secret">
        {visible ? (
          <VariableInput
            className="auth"
            inputId={id}
            value={value}
            env={env}
            onChange={onChange}
            ariaLabel={label}
            showEye={false}
          />
        ) : (
          <input
            id={id}
            className="auth-input"
            type="password"
            value={value}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        )}
        <button
          type="button"
          className="auth-eye"
          aria-label={
            visible
              ? t('auth.hide', { label: label.toLowerCase() })
              : t('auth.show', { label: label.toLowerCase() })
          }
          title={visible ? t('auth.hideValue') : t('auth.showValue')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleVisible}
        >
          {visible ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      </div>
    </div>
  );
}

function authNote(auth: AuthConfig): ReactNode {
  if (auth.type === 'bearer') return t('auth.note.bearer');
  if (auth.type === 'basic') return t('auth.note.basic');
  if (auth.type === 'oauth2') return t('auth.note.oauth2');
  if (auth.type === 'apiKey') {
    const key = auth.key || 'X-API-Key';
    return auth.addTo === 'query'
      ? t('auth.note.apiKeyQuery', { key })
      : t('auth.note.apiKeyHeader', { key });
  }
  return t('auth.note.none');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m ${seconds}s`;
}

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(getLanguageTag(), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

type OAuthBusy = 'idle' | 'authorizing' | 'exchanging' | 'refreshing';

interface OAuthPanelProps {
  auth: AuthConfig;
  update: (patch: Partial<AuthConfig>) => void;
  workspaceId: string;
  environment: Environment | null;
}

function OAuthPanel({ auth, update, workspaceId, environment }: OAuthPanelProps) {
  const t = useT();
  const toast = useApp((state) => state.toast);
  const oauth = auth.oauth2 ?? defaultOAuth2Config();
  const [token, setToken] = useState<OAuthToken | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<OAuthBusy>('idle');
  const [error, setError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [activeFlowId, setActiveFlowId] = useState<string | null>(null);
  const [manualRefreshToken, setManualRefreshToken] = useState('');
  const fetchSeq = useRef(0);
  const flowRef = useRef<string | null>(null);

  const oauthInput = useMemo(
    () => resolveOAuthAuthInput(auth, environment, workspaceId),
    [auth, environment, workspaceId],
  );

  const updateOAuth = (patch: Partial<OAuth2Config>) =>
    update({ oauth2: { ...oauth, ...patch } });

  const grant = oauth.grantType;
  const isAuthCode = grant === 'authorization_code';
  const isClientCredentials = grant === 'client_credentials';
  const isPassword = grant === 'password';
  const isRefreshGrant = grant === 'refresh_token';

  useEffect(() => {
    if (auth.type !== 'oauth2') {
      setToken(null);
      setError(null);
      setCancelled(false);
      setBusy('idle');
      return;
    }
    fetchSeq.current += 1;
    const seq = fetchSeq.current;
    setError(null);
    setCancelled(false);
    const timer = window.setTimeout(() => {
      if (seq !== fetchSeq.current) return;
      api
        .oauthTokenStatus(oauthInput)
        .then((next) => {
          if (seq === fetchSeq.current) setToken(next);
        })
        .catch(() => {
          if (seq === fetchSeq.current) setToken(null);
        });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [auth.type, oauthInput]);

  useEffect(() => {
    if (!token?.expiresAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [token?.expiresAt]);

  useEffect(
    () => () => {
      if (flowRef.current) void api.oauthCancel(flowRef.current).catch(() => {});
    },
    [],
  );

  const begin = (nextBusy: OAuthBusy) => {
    fetchSeq.current += 1;
    setError(null);
    setCancelled(false);
    setBusy(nextBusy);
  };

  const finish = () => {
    setBusy('idle');
    setActiveFlowId(null);
    flowRef.current = null;
  };

  const handleGetToken = async () => {
    if (busy !== 'idle') return;
    if (isAuthCode) {
      begin('authorizing');
      const flowId = crypto.randomUUID();
      setActiveFlowId(flowId);
      flowRef.current = flowId;
      try {
        const next = await api.oauthAuthorize({
          ...oauthInput,
          flowId,
        });
        if (flowRef.current === flowId) setToken(next);
        toast('success', t('oauth.toast.got'));
      } catch (caught) {
        if (flowRef.current === flowId) {
          const message = errorMessage(caught);
          setError(message);
          toast('error', t('oauth.toast.failed', { error: message }));
        }
      } finally {
        if (flowRef.current === flowId) finish();
      }
      return;
    }
    begin('exchanging');
    try {
      const next = await api.oauthExchange({
        ...oauthInput,
        refreshToken: isRefreshGrant ? manualRefreshToken.trim() || undefined : undefined,
      });
      setToken(next);
      setManualRefreshToken('');
      toast('success', t('oauth.toast.got'));
    } catch (caught) {
      const message = errorMessage(caught);
      setError(message);
      toast('error', t('oauth.toast.failed', { error: message }));
    } finally {
      finish();
    }
  };

  const handleRefresh = async () => {
    if (busy !== 'idle') return;
    begin('refreshing');
    try {
      const next = await api.oauthRefresh({
        ...oauthInput,
        refreshToken: isRefreshGrant ? manualRefreshToken.trim() || undefined : undefined,
      });
      setToken(next);
      setManualRefreshToken('');
      toast('success', t('oauth.toast.refreshed'));
    } catch (caught) {
      const message = errorMessage(caught);
      setError(message);
      toast('error', t('oauth.toast.failed', { error: message }));
    } finally {
      finish();
    }
  };

  const handleCancel = () => {
    const flowId = activeFlowId;
    if (!flowId) return;
    flowRef.current = null;
    void api.oauthCancel(flowId).catch(() => {});
    setCancelled(true);
    toast('info', t('oauth.toast.cancelled'));
    finish();
  };

  const expiresAt = token?.expiresAt ?? null;
  const remainingMs = expiresAt !== null ? expiresAt - now : null;
  const expired = remainingMs !== null && remainingMs <= 0;

  const status = (() => {
    if (busy === 'authorizing') {
      return {
        kind: 'wait',
        title: t('oauth.status.waiting'),
        pill: t('oauth.status.pill.listening'),
        detail: t('oauth.waitingDetail', { uri: oauth.redirectUri }),
        spinner: true,
      };
    }
    if (busy === 'exchanging') {
      return {
        kind: 'wait',
        title: t('oauth.status.exchanging'),
        pill: t('oauth.status.pill.listening'),
        detail: t('oauth.exchangingDetail', { url: oauth.tokenUrl || '—' }),
        spinner: true,
      };
    }
    if (busy === 'refreshing') {
      return {
        kind: 'wait',
        title: t('oauth.status.refreshing'),
        pill: t('oauth.status.pill.listening'),
        detail: t('oauth.refreshingDetail', { url: oauth.tokenUrl || '—' }),
        spinner: true,
      };
    }
    if (error) {
      return {
        kind: 'err',
        title: t('oauth.status.failed'),
        pill: t('oauth.status.pill.failed'),
        detail: `${error} · ${t('oauth.errorHint')}`,
        spinner: false,
      };
    }
    if (cancelled) {
      return {
        kind: 'empty',
        title: t('oauth.status.cancelled'),
        pill: null,
        detail: t('oauth.cancelledDetail'),
        spinner: false,
      };
    }
    if (!token) {
      return {
        kind: 'empty',
        title: t('oauth.status.empty'),
        pill: null,
        detail: t('oauth.emptyDetail'),
        spinner: false,
      };
    }
    if (expired) {
      return {
        kind: 'err',
        title: t('oauth.status.expired'),
        pill: t('oauth.status.pill.expired'),
        detail: expiresAt !== null
          ? t('oauth.expiredDetail', { time: formatDateTime(expiresAt) })
          : t('oauth.noExpiry'),
        spinner: false,
      };
    }
    return {
      kind: 'ok',
      title: t('oauth.status.valid'),
      pill: t('oauth.status.pill.valid'),
      detail: expiresAt !== null
        ? t('oauth.expiresAt', { time: formatDateTime(expiresAt) })
        : t('oauth.noExpiry'),
      spinner: false,
    };
  })();

  const canRefresh = !isClientCredentials;
  const primaryAction =
    busy !== 'idle'
      ? null
      : error
        ? { kind: 'get' as const, label: t('oauth.regetToken'), run: handleGetToken }
        : !token || cancelled
          ? { kind: 'get' as const, label: t('oauth.getToken'), run: handleGetToken }
          : expired
            ? canRefresh
              ? { kind: 'refresh' as const, label: t('oauth.refresh'), run: handleRefresh }
              : { kind: 'get' as const, label: t('oauth.getToken'), run: handleGetToken }
            : null;

  return (
    <>
      <div className="auth-field">
        <span className="auth-label">{t('auth.grantType')}</span>
        <Dropdown
          width={240}
          items={GRANT_TYPES.map((item) => ({
            id: item.id,
            label: t(item.labelKey),
            selected: grant === item.id,
            onSelect: () => updateOAuth({ grantType: item.id }),
          }))}
          trigger={({ open, toggle }) => (
            <button
              type="button"
              className="request-type-btn oauth-dropdown-btn"
              onClick={toggle}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={t('oauth.grantTypeAria')}
              title={t('oauth.grantTypeAria')}
            >
              <span>
                {t(GRANT_TYPES.find((item) => item.id === grant)?.labelKey ?? 'oauth.grant.authorization_code')}
              </span>
              <ChevronDown size={11} className="chev" />
            </button>
          )}
        />
      </div>

      {isAuthCode ? (
        <div className="auth-field">
          <label htmlFor="auth-oauth-authorization-url">{t('auth.authorizationUrl')}</label>
          <input
            id="auth-oauth-authorization-url"
            className="auth-input"
            value={oauth.authorizationUrl}
            placeholder="https://id.example.com/oauth2/authorize"
            onChange={(event) => updateOAuth({ authorizationUrl: event.target.value })}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
      ) : null}

      <div className="auth-field">
        <label htmlFor="auth-oauth-token-url">{t('auth.tokenUrl')}</label>
        <input
          id="auth-oauth-token-url"
          className="auth-input"
          value={oauth.tokenUrl}
          placeholder="https://id.example.com/oauth2/token"
          onChange={(event) => updateOAuth({ tokenUrl: event.target.value })}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>

      <div className="auth-field">
        <label htmlFor="auth-oauth-client-id">{t('auth.clientId')}</label>
        <input
          id="auth-oauth-client-id"
          className="auth-input"
          value={oauth.clientId}
          placeholder="client-id"
          onChange={(event) => updateOAuth({ clientId: event.target.value })}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>

      <SecretField
        id="auth-oauth-client-secret"
        label={t('auth.clientSecret')}
        value={oauth.clientSecret}
        placeholder="{{clientSecret}}"
        env={environment}
        onChange={(clientSecret) => updateOAuth({ clientSecret })}
      />

      {isPassword ? (
        <>
          <div className="auth-field">
            <label htmlFor="auth-oauth-username">{t('auth.username')}</label>
            <input
              id="auth-oauth-username"
              className="auth-input"
              value={auth.username}
              placeholder="username"
              onChange={(event) => update({ username: event.target.value })}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
          </div>
          <SecretField
            id="auth-oauth-password"
            label={t('auth.password')}
            value={auth.password}
            placeholder="{{password}}"
            env={environment}
            onChange={(password) => update({ password })}
          />
        </>
      ) : null}

      {!isRefreshGrant ? (
        <div className="auth-field">
          <label htmlFor="auth-oauth-scope">{t('auth.scope')}</label>
          <input
            id="auth-oauth-scope"
            className="auth-input"
            value={oauth.scope}
            placeholder="read write"
            onChange={(event) => updateOAuth({ scope: event.target.value })}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
      ) : (
        <SecretField
          id="auth-oauth-refresh-token"
          label={t('auth.refreshToken')}
          value={manualRefreshToken}
          placeholder={t('auth.refreshTokenPlaceholder')}
          env={environment}
          onChange={setManualRefreshToken}
        />
      )}

      {isAuthCode ? (
        <div className="auth-field-row">
          <div className="auth-field">
            <label htmlFor="auth-oauth-redirect-uri">{t('auth.redirectUri')}</label>
            <input
              id="auth-oauth-redirect-uri"
              className="auth-input"
              value={oauth.redirectUri}
              placeholder={defaultOAuthRedirectUri(oauth.redirectPort)}
              onChange={(event) => updateOAuth({ redirectUri: event.target.value })}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
          </div>
          <div className="auth-field oauth-port-field">
            <label htmlFor="auth-oauth-redirect-port">{t('auth.redirectPort')}</label>
            <input
              id="auth-oauth-redirect-port"
              className="auth-input"
              type="number"
              min={1}
              max={65535}
              value={oauth.redirectPort}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (!Number.isInteger(next) || next < 1 || next > 65535) return;
                const isLoopback =
                  !oauth.redirectUri.trim() ||
                  /^http:\/\/(127\.0\.0\.1|localhost):\d+\//i.test(oauth.redirectUri);
                updateOAuth({
                  redirectPort: next,
                  ...(isLoopback ? { redirectUri: defaultOAuthRedirectUri(next) } : {}),
                });
              }}
            />
          </div>
        </div>
      ) : null}

      <div className="auth-field">
        <span className="auth-label">{t('auth.clientAuth')}</span>
        <Dropdown
          width={200}
          items={(['client_secret_post', 'client_secret_basic'] as OAuthClientAuth[]).map((id) => ({
            id,
            label: id,
            selected: oauth.clientAuth === id,
            onSelect: () => updateOAuth({ clientAuth: id }),
          }))}
          trigger={({ open, toggle }) => (
            <button
              type="button"
              className="request-type-btn oauth-dropdown-btn oauth-client-auth-btn"
              onClick={toggle}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={t('oauth.clientAuthAria')}
              title={t('oauth.clientAuthAria')}
            >
              <span>{oauth.clientAuth}</span>
              <ChevronDown size={11} className="chev" />
            </button>
          )}
        />
      </div>

      <div className="oauth-actions">
        {busy === 'idle' ? (
          primaryAction ? (
            <>
              {primaryAction.kind === 'refresh' ? (
                <button type="button" className="oauth-btn" onClick={() => void handleGetToken()}>
                  <KeyRound size={12} />
                  <span>{t('oauth.regetToken')}</span>
                </button>
              ) : null}
              {primaryAction.kind === 'get' && error && canRefresh ? (
                <button type="button" className="oauth-btn" onClick={() => void handleRefresh()}>
                  <RefreshCw size={12} />
                  <span>{t('oauth.retryRefresh')}</span>
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button
                type="button"
                className="oauth-btn primary"
                onClick={() => void handleGetToken()}
              >
                <KeyRound size={12} />
                <span>{token ? t('oauth.regetToken') : t('oauth.getToken')}</span>
              </button>
              {canRefresh ? (
                <button type="button" className="oauth-btn" onClick={() => void handleRefresh()}>
                  <RefreshCw size={12} />
                  <span>{t('oauth.refresh')}</span>
                </button>
              ) : null}
            </>
          )
        ) : null}
        {activeFlowId ? (
          <button type="button" className="oauth-btn danger" onClick={handleCancel}>
            {t('oauth.cancel')}
          </button>
        ) : null}
      </div>

      <div
        className={`oauth-status ${status.kind}`}
        id="auth-oauth-status"
        role="status"
        aria-live="polite"
      >
        {status.spinner ? <Spinner size={12} /> : <span className="oauth-status-dot" />}
        <div className="oauth-status-main">
          <div className="oauth-status-title">
            <span>{status.title}</span>
            {status.pill ? <span className="oauth-pill">{status.pill}</span> : null}
            {status.kind === 'ok' && remainingMs !== null ? (
              <span className="oauth-remaining">
                {t('oauth.remaining', { time: formatRemaining(remainingMs) })}
              </span>
            ) : null}
          </div>
          <div className="oauth-status-detail">{status.detail}</div>
        </div>
        {primaryAction ? (
          <button
            type="button"
            className="oauth-btn primary oauth-status-action"
            onClick={() => void primaryAction.run()}
          >
            {primaryAction.kind === 'refresh' ? <RefreshCw size={12} /> : <KeyRound size={12} />}
            <span>{primaryAction.label}</span>
          </button>
        ) : null}
      </div>
    </>
  );
}

interface AuthEditorProps {
  auth: AuthConfig;
  env: Environment | null;
  update: (patch: Partial<AuthConfig>) => void;
  workspaceId: string;
}

export function AuthEditor({ auth, env, update, workspaceId }: AuthEditorProps) {
  const t = useT();
  const scrollRef = useRef<HTMLDivElement>(null);

  // Switching the auth type swaps in a panel of a different height; without
  // this the browser keeps the old scroll offset and the type switch scrolls
  // out of sight, which reads as "can't switch back".
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = 0;
    // Scroll anchoring can re-apply the old offset after the new panel lays
    // out, so pin it once more on the next frame.
    const frame = window.requestAnimationFrame(() => {
      el.scrollTop = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [auth.type]);

  return (
    <div className="auth-editor" ref={scrollRef}>
      <Segmented
        value={auth.type}
        options={AUTH_TYPES.map((item) => ({ id: item.id, label: t(item.labelKey) }))}
        onChange={(type) => update({ type })}
        ariaLabel={t('request.authTypeAria')}
        scroll
      />

      {auth.type === 'none' ? (
        <EmptyState
          compact
          icon={<ShieldOff size={20} />}
          title={t('auth.noAuth.title')}
          description={t('auth.noAuth.desc')}
        />
      ) : (
        <div className={`auth-fields ${auth.type === 'oauth2' ? 'oauth-fields' : ''}`}>
          {auth.type === 'bearer' ? (
            <SecretField
              id="auth-bearer-token"
              label={t('auth.token')}
              value={auth.token}
              placeholder="{{token}}"
              env={env}
              onChange={(token) => update({ token })}
            />
          ) : null}

          {auth.type === 'basic' ? (
            <>
              <div className="auth-field">
                <label htmlFor="auth-basic-username">{t('auth.username')}</label>
                <VariableInput
                  className="auth"
                  inputId="auth-basic-username"
                  value={auth.username}
                  env={env}
                  onChange={(username) => update({ username })}
                  placeholder="username"
                  ariaLabel={t('auth.username')}
                />
              </div>
              <SecretField
                id="auth-basic-password"
                label={t('auth.password')}
                value={auth.password}
                placeholder="{{password}}"
                env={env}
                onChange={(password) => update({ password })}
              />
            </>
          ) : null}

          {auth.type === 'apiKey' ? (
            <>
              <div className="auth-field">
                <label htmlFor="auth-api-key">{t('auth.key')}</label>
                <VariableInput
                  className="auth"
                  inputId="auth-api-key"
                  value={auth.key}
                  env={env}
                  onChange={(key) => update({ key })}
                  placeholder="X-API-Key"
                  ariaLabel={t('auth.key')}
                />
              </div>
              <div className="auth-field-row">
                <SecretField
                  id="auth-api-value"
                  label={t('auth.value')}
                  value={auth.value}
                  placeholder="{{apiKey}}"
                  env={env}
                  onChange={(value) => update({ value })}
                />
                <div className="auth-field auth-addto-field">
                  <span className="auth-label">{t('auth.addTo')}</span>
                  <Dropdown
                    width={168}
                    items={[
                      {
                        id: 'header',
                        label: t('auth.header'),
                        selected: auth.addTo === 'header',
                        onSelect: () => update({ addTo: 'header' }),
                      },
                      {
                        id: 'query',
                        label: t('auth.query'),
                        selected: auth.addTo === 'query',
                        onSelect: () => update({ addTo: 'query' }),
                      },
                    ]}
                    trigger={({ open, toggle }) => (
                      <button
                        type="button"
                        className="request-type-btn auth-addto-btn"
                        onClick={toggle}
                        aria-haspopup="menu"
                        aria-expanded={open}
                        aria-label={t('auth.addToAria')}
                        title={t('auth.addToTitle')}
                      >
                        <span>{auth.addTo === 'header' ? t('auth.header') : t('auth.query')}</span>
                        <ChevronDown size={11} className="chev" />
                      </button>
                    )}
                  />
                </div>
              </div>
            </>
          ) : null}

          {auth.type === 'oauth2' ? (
            <OAuthPanel
              auth={auth}
              update={update}
              workspaceId={workspaceId}
              environment={env}
            />
          ) : null}

          <p className="auth-note">
            <Info size={12} />
            <span>{authNote(auth)}</span>
          </p>
        </div>
      )}
    </div>
  );
}
