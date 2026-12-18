import { useState, type ReactNode } from 'react';
import { ChevronDown, Eye, EyeOff, ShieldOff } from 'lucide-react';
import type { AuthConfig } from '../../types';
import { Dropdown, EmptyState } from '../ui';

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}

function SecretField({ id, label, value, placeholder, onChange }: SecretFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <div className="auth-secret">
        <input
          id={id}
          className="auth-input"
          type={visible ? 'text' : 'password'}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <button
          type="button"
          className="auth-eye"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          title={visible ? 'Hide value' : 'Show value'}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      </div>
    </div>
  );
}

function authNote(auth: AuthConfig): ReactNode {
  if (auth.type === 'bearer') {
    return (
      <>
        Sends the token in the <code>Authorization</code> header as <code>Bearer &lt;token&gt;</code>.
      </>
    );
  }
  if (auth.type === 'basic') {
    return (
      <>
        Sends <code>Authorization: Basic …</code> with the base64-encoded username and password.
      </>
    );
  }
  if (auth.type === 'apiKey') {
    const key = auth.key || 'X-API-Key';
    if (auth.addTo === 'query') {
      return (
        <>
          Appends <code>{key}</code> as a query parameter on the final request URL.
        </>
      );
    }
    return (
      <>
        Adds a <code>{key}</code> request header. Choose “Query parameter” to append it to the URL
        instead.
      </>
    );
  }
  return 'No credentials are added to this request.';
}

interface AuthEditorProps {
  auth: AuthConfig;
  update: (patch: Partial<AuthConfig>) => void;
}

export function AuthEditor({ auth, update }: AuthEditorProps) {
  if (auth.type === 'none') {
    return (
      <div className="auth-editor auth-none">
        <EmptyState
          compact
          icon={<ShieldOff size={20} />}
          title="No authentication"
          description="Requests are sent without credentials. Pick an auth type above to add one."
        />
      </div>
    );
  }

  return (
    <div className="auth-editor">
      <div className="auth-layout">
        <div className="auth-fields">
          {auth.type === 'bearer' ? (
            <SecretField
              id="auth-bearer-token"
              label="Token"
              value={auth.token}
              placeholder="{{token}}"
              onChange={(token) => update({ token })}
            />
          ) : null}

          {auth.type === 'basic' ? (
            <>
              <div className="auth-field">
                <label htmlFor="auth-basic-username">Username</label>
                <input
                  id="auth-basic-username"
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
                id="auth-basic-password"
                label="Password"
                value={auth.password}
                placeholder="{{password}}"
                onChange={(password) => update({ password })}
              />
            </>
          ) : null}

          {auth.type === 'apiKey' ? (
            <>
              <div className="auth-field">
                <label htmlFor="auth-api-key">Key</label>
                <input
                  id="auth-api-key"
                  className="auth-input"
                  value={auth.key}
                  placeholder="X-API-Key"
                  onChange={(event) => update({ key: event.target.value })}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </div>
              <div className="auth-field-row">
                <SecretField
                  id="auth-api-value"
                  label="Value"
                  value={auth.value}
                  placeholder="{{apiKey}}"
                  onChange={(value) => update({ value })}
                />
                <div className="auth-field auth-addto-field">
                  <span className="auth-label">Add to</span>
                  <Dropdown
                    width={168}
                    items={[
                      {
                        id: 'header',
                        label: 'Header',
                        selected: auth.addTo === 'header',
                        onSelect: () => update({ addTo: 'header' }),
                      },
                      {
                        id: 'query',
                        label: 'Query parameter',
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
                        aria-label="Add API key to"
                        title="Where to add the API key"
                      >
                        <span>{auth.addTo === 'header' ? 'Header' : 'Query parameter'}</span>
                        <ChevronDown size={11} className="chev" />
                      </button>
                    )}
                  />
                </div>
              </div>
            </>
          ) : null}
        </div>

        <aside className="auth-note">
          <h4>How this is applied</h4>
          <p>{authNote(auth)}</p>
        </aside>
      </div>
    </div>
  );
}