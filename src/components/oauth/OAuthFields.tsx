import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff } from 'lucide-react';
import type {
  Environment,
  OAuth2Config,
  OAuthClientAuth,
  OAuthGrantType,
} from '../../types';
import { Dropdown } from '../ui';
import {
  VariableInput,
  secretKeysInTemplate,
  setSecretGroupRevealed,
  useVariableContext,
} from '../request/VarRender';
import { useT, type MessageKey } from '../../i18n';

export const OAUTH_GRANT_TYPES: { id: OAuthGrantType; labelKey: MessageKey }[] = [
  { id: 'authorization_code', labelKey: 'oauth.grant.authorization_code' },
  { id: 'client_credentials', labelKey: 'oauth.grant.client_credentials' },
  { id: 'refresh_token', labelKey: 'oauth.grant.refresh_token' },
  { id: 'password', labelKey: 'oauth.grant.password' },
];

/** Password-style input with a single eye that also reveals referenced secrets. */
export function AuthSecretField({
  id,
  label,
  value,
  placeholder,
  env,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  env: Environment | null;
  onChange: (value: string) => void;
}) {
  const t = useT();
  const ctx = useVariableContext(env);
  const [visible, setVisible] = useState(false);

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

/** The OAuth fields shared by request auth and OAuth hooks. */
export function OAuthCoreFields({
  config,
  onChange,
  idPrefix,
  env,
  grants = OAUTH_GRANT_TYPES,
  beforeTokenUrl,
  afterScope,
  hideScope = false,
  renderSecret,
}: {
  config: OAuth2Config;
  onChange: (patch: Partial<OAuth2Config>) => void;
  idPrefix: string;
  env: Environment | null;
  grants?: typeof OAUTH_GRANT_TYPES;
  beforeTokenUrl?: ReactNode;
  afterScope?: ReactNode;
  hideScope?: boolean;
  renderSecret?: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div className="auth-field">
        <span className="auth-label">{t('auth.grantType')}</span>
        <Dropdown
          width={240}
          items={grants.map((item) => ({
            id: item.id,
            label: t(item.labelKey),
            selected: config.grantType === item.id,
            onSelect: () => onChange({ grantType: item.id }),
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
                {t(
                  grants.find((item) => item.id === config.grantType)?.labelKey ??
                    'oauth.grant.authorization_code',
                )}
              </span>
              <ChevronDown size={11} className="chev" />
            </button>
          )}
        />
      </div>

      {beforeTokenUrl}

      <div className="auth-field">
        <label htmlFor={`${idPrefix}-token-url`}>{t('auth.tokenUrl')}</label>
        <input
          id={`${idPrefix}-token-url`}
          className="auth-input"
          value={config.tokenUrl}
          placeholder="https://id.example.com/oauth2/token"
          onChange={(event) => onChange({ tokenUrl: event.target.value })}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>

      <div className="auth-field">
        <label htmlFor={`${idPrefix}-client-id`}>{t('auth.clientId')}</label>
        <input
          id={`${idPrefix}-client-id`}
          className="auth-input"
          value={config.clientId}
          placeholder="client-id"
          onChange={(event) => onChange({ clientId: event.target.value })}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>

      {renderSecret ?? (
        <AuthSecretField
          id={`${idPrefix}-client-secret`}
          label={t('auth.clientSecret')}
          value={config.clientSecret}
          placeholder="{{clientSecret}}"
          env={env}
          onChange={(clientSecret) => onChange({ clientSecret })}
        />
      )}

      {hideScope ? null : (
        <div className="auth-field">
          <label htmlFor={`${idPrefix}-scope`}>{t('auth.scope')}</label>
          <input
            id={`${idPrefix}-scope`}
            className="auth-input"
            value={config.scope}
            placeholder="read write"
            onChange={(event) => onChange({ scope: event.target.value })}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
      )}

      {afterScope}

      <div className="auth-field">
        <span className="auth-label">{t('auth.clientAuth')}</span>
        <Dropdown
          width={200}
          items={(['client_secret_post', 'client_secret_basic'] as OAuthClientAuth[]).map((id) => ({
            id,
            label: id,
            selected: config.clientAuth === id,
            onSelect: () => onChange({ clientAuth: id }),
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
              <span>{config.clientAuth}</span>
              <ChevronDown size={11} className="chev" />
            </button>
          )}
        />
      </div>
    </>
  );
}

/** Response field mapping: empty path = standard top-level key. */
export function OAuthFieldMapping({
  config,
  onChange,
}: {
  config: OAuth2Config;
  onChange: (patch: Partial<OAuth2Config>) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const customCount = [
    config.accessTokenPath,
    config.refreshTokenPath,
    config.tokenTypePath,
    config.expiresInPath,
  ].filter((value) => value.trim()).length;

  const fields: { key: keyof OAuth2Config; labelKey: MessageKey; placeholder: string }[] = [
    { key: 'accessTokenPath', labelKey: 'oauth.field.accessToken', placeholder: 'access_token' },
    { key: 'refreshTokenPath', labelKey: 'oauth.field.refreshToken', placeholder: 'refresh_token' },
    { key: 'tokenTypePath', labelKey: 'oauth.field.tokenType', placeholder: 'token_type' },
    { key: 'expiresInPath', labelKey: 'oauth.field.expiresIn', placeholder: 'expires_in' },
  ];

  return (
    <div className={`oauth-map ${open ? 'open' : ''} ${customCount ? 'custom' : ''}`}>
      <button
        type="button"
        className="oauth-map-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight size={11} className="oauth-map-chev" aria-hidden="true" />
        <span>{t('oauth.fieldMapping')}</span>
        <span className="oauth-map-dot" aria-hidden="true" />
        <span className="oauth-map-sum">
          {customCount
            ? t('oauth.fieldMappingCustom', { count: customCount })
            : t('oauth.fieldMappingStandard')}
        </span>
      </button>
      {open ? (
        <div className="oauth-map-body">
          <div className="oauth-map-grid">
            {fields.map((field) => (
              <label className="auth-field" key={field.key}>
                <span className="auth-label">{t(field.labelKey)}</span>
                <input
                  className="auth-input oauth-map-input"
                  value={String(config[field.key] ?? '')}
                  placeholder={field.placeholder}
                  spellCheck={false}
                  onChange={(event) => onChange({ [field.key]: event.target.value })}
                />
              </label>
            ))}
          </div>
          <p className="oauth-map-foot">{t('oauth.fieldMappingHint')}</p>
        </div>
      ) : null}
    </div>
  );
}
