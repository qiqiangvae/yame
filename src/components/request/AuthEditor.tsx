import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Eye, EyeOff, Info, ShieldOff } from 'lucide-react';
import type { AuthConfig, AuthType, Environment } from '../../types';
import { Dropdown, EmptyState, Segmented } from '../ui';
import {
  VariableInput,
  secretKeysInTemplate,
  setSecretGroupRevealed,
  useVariableContext,
} from './VarRender';
import { t, useT, type MessageKey } from '../../i18n';

const AUTH_TYPES: { id: AuthType; labelKey: MessageKey }[] = [
  { id: 'none', labelKey: 'request.authTypes.none' },
  { id: 'bearer', labelKey: 'request.authTypes.bearer' },
  { id: 'basic', labelKey: 'request.authTypes.basic' },
  { id: 'apiKey', labelKey: 'request.authTypes.apiKey' },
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

  useEffect(() => {
    if (!visible) return;
    setSecretGroupRevealed(ctx, secretKeysInTemplate(value, ctx), true);
  }, [visible, value, ctx]);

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
  if (auth.type === 'apiKey') {
    const key = auth.key || 'X-API-Key';
    return auth.addTo === 'query'
      ? t('auth.note.apiKeyQuery', { key })
      : t('auth.note.apiKeyHeader', { key });
  }
  return t('auth.note.none');
}

interface AuthEditorProps {
  auth: AuthConfig;
  env: Environment | null;
  update: (patch: Partial<AuthConfig>) => void;
}

export function AuthEditor({ auth, env, update }: AuthEditorProps) {
  const t = useT();

  return (
    <div className="auth-editor">
      <Segmented
        value={auth.type}
        options={AUTH_TYPES.map((item) => ({ id: item.id, label: t(item.labelKey) }))}
        onChange={(type) => update({ type })}
        ariaLabel={t('request.authTypeAria')}
      />

      {auth.type === 'none' ? (
        <EmptyState
          compact
          icon={<ShieldOff size={20} />}
          title={t('auth.noAuth.title')}
          description={t('auth.noAuth.desc')}
        />
      ) : (
        <div className="auth-fields">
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

          <p className="auth-note">
            <Info size={12} />
            <span>{authNote(auth)}</span>
          </p>
        </div>
      )}
    </div>
  );
}
