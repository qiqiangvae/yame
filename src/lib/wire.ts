import type {
  AuthConfig,
  Environment,
  EnvironmentVariable,
  FormField,
  KeyValue,
  OAuth2Config,
  OAuthRequestInput,
  RequestDefaults,
  RequestNode,
  SendRequestInput,
  TempVariable,
  WireBodyInput,
} from '../types';
import { normalizeAuthConfig } from './auth';
import { resolveGenerator } from './generators';
import { t } from '../i18n';

const VAR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

/**
 * The environment as interpolation sees it during a single send: temp
 * variables override same-named environment variables and ignore the
 * environment's enabled flag. Only for display and single-request execution;
 * flow runs keep their environment-only baseline.
 */
export function withTempVariables(
  env: Environment | null | undefined,
  temp: TempVariable[],
): Environment | null {
  if (!temp.length) return env ?? null;
  const overridden = new Set(temp.map((item) => item.key));
  const variables: EnvironmentVariable[] = [
    ...(env?.variables ?? []).filter((item) => !overridden.has(item.key)),
    ...temp.map((item) => ({
      key: item.key,
      value: item.value,
      enabled: true,
      secret: item.secret,
    })),
  ];
  return {
    id: env?.id ?? '',
    name: env?.name ?? '',
    order: env?.order ?? 0,
    variables,
    relPath: env?.relPath ?? '',
  };
}

export function enabledVariables(env: Environment | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!env) return map;
  for (const variable of env.variables) {
    if (!variable.enabled || !variable.key) continue;
    map.set(variable.key, variable.value);
  }
  return map;
}

/** Secret keys that are enabled, i.e. the ones interpolation actually uses. */
export function enabledSecretKeys(env: Environment | null | undefined): Set<string> {
  const keys = new Set<string>();
  if (!env) return keys;
  for (const variable of env.variables) {
    if (!variable.enabled || !variable.key || !variable.secret) continue;
    keys.add(variable.key);
  }
  return keys;
}

/** Every key marked secret in an environment, enabled or not. */
export function secretVariableKeys(
  environment: Environment | null | undefined,
): Set<string> {
  const keys = new Set<string>();
  if (!environment) return keys;
  for (const variable of environment.variables) {
    if (variable.secret && variable.key) keys.add(variable.key);
  }
  return keys;
}

export function interpolate(
  text: string,
  variables: Map<string, string>,
  missing: Set<string>,
): string {
  if (!text) return text;
  return text.replace(VAR_RE, (match, name: string) => {
    if (name.startsWith('$')) {
      const generated = resolveGenerator(name);
      if (generated !== null) return generated;
      missing.add(name);
      return match;
    }
    if (variables.has(name)) return variables.get(name) ?? '';
    missing.add(name);
    return match;
  });
}

export function missingVariables(text: string, env: Environment | null): string[] {
  if (!text) return [];
  const variables = enabledVariables(env);
  const missing = new Set<string>();
  for (const match of text.matchAll(VAR_RE)) {
    const name = match[1];
    if (name.startsWith('$')) {
      if (resolveGenerator(name) === null) missing.add(name);
      continue;
    }
    if (!variables.has(name)) missing.add(name);
  }
  return [...missing];
}

function normalizeUrl(raw: string): string {
  const url = raw.trim();
  if (!url) throw new Error(t('error.enterUrl'));
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) return url;
  if (url.startsWith('{{')) return url;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(url)) return `http://${url}`;
  return `https://${url}`;
}

function appendQuery(url: string, entries: { key: string; value: string }[]): string {
  if (!entries.length) return url;
  const hashIndex = url.indexOf('#');
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const sep = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?';
  const query = entries
    .map(({ key, value }) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${base}${sep}${query}${hash}`;
}

function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function resolveKeyValues(
  list: KeyValue[],
  variables: Map<string, string>,
  missing: Set<string>,
): KeyValue[] {
  return list.map((item) => ({
    ...item,
    key: interpolate(item.key, variables, missing),
    value: interpolate(item.value, variables, missing),
  }));
}

function resolveForm(
  list: FormField[],
  variables: Map<string, string>,
  missing: Set<string>,
): FormField[] {
  return list.map((item) => ({
    ...item,
    key: interpolate(item.key, variables, missing),
    value: interpolate(item.value, variables, missing),
  }));
}

function interpolateOAuth2(
  oauth: OAuth2Config,
  variables: Map<string, string>,
  missing: Set<string>,
): OAuth2Config {
  return {
    ...oauth,
    tokenUrl: interpolate(oauth.tokenUrl, variables, missing),
    authorizationUrl: interpolate(oauth.authorizationUrl, variables, missing),
    clientId: interpolate(oauth.clientId, variables, missing),
    clientSecret: interpolate(oauth.clientSecret, variables, missing),
    scope: interpolate(oauth.scope, variables, missing),
    redirectUri: interpolate(oauth.redirectUri, variables, missing),
  };
}

function resolveAuth(
  auth: AuthConfig,
  variables: Map<string, string>,
  missing: Set<string>,
): AuthConfig {
  const normalized = normalizeAuthConfig(auth);
  const resolved: AuthConfig = {
    ...normalized,
    token: interpolate(normalized.token, variables, missing),
    username: interpolate(normalized.username, variables, missing),
    password: interpolate(normalized.password, variables, missing),
    key: interpolate(normalized.key, variables, missing),
    value: interpolate(normalized.value, variables, missing),
  };
  if (resolved.type === 'oauth2') {
    resolved.oauth2 = interpolateOAuth2(normalized.oauth2, variables, missing);
  }
  return resolved;
}

/** OAuth input for a hook, which owns an OAuth2Config but no username/password. */
export function resolveOAuthConfigInput(
  config: OAuth2Config,
  workspaceId: string,
  variables: Map<string, string>,
): OAuthRequestInput {
  const missing = new Set<string>();
  return {
    workspaceId,
    config: interpolateOAuth2(config, variables, missing),
    username: '',
    password: '',
  };
}

export function resolveOAuthAuthInput(
  auth: AuthConfig,
  env: Environment | null,
  workspaceId: string,
  extra: { flowId?: string; refreshToken?: string } = {},
): OAuthRequestInput {
  const variables = enabledVariables(env);
  const missing = new Set<string>();
  const normalized = normalizeAuthConfig(auth);
  return {
    workspaceId,
    config: interpolateOAuth2(normalized.oauth2, variables, missing),
    username: interpolate(normalized.username, variables, missing),
    password: interpolate(normalized.password, variables, missing),
    flowId: extra.flowId,
    refreshToken: extra.refreshToken,
  };
}

export interface BuiltWireRequest {
  input: SendRequestInput;
  finalUrl: string;
  missing: string[];
}

export interface WireBuildOptions {
  /** Access token resolved by the backend before sending an OAuth 2.0 request. */
  oauthToken?: string | null;
}

export function buildWireRequest(
  request: RequestNode,
  env: Environment | null,
  defaults: RequestDefaults,
  options: WireBuildOptions = {},
): BuiltWireRequest {
  const variables = enabledVariables(env);
  const missing = new Set<string>();

  const url = interpolate(normalizeUrl(request.url), variables, missing);
  const params = resolveKeyValues(request.params, variables, missing).filter(
    (p) => p.enabled && p.key,
  );
  const headers = resolveKeyValues(request.headers, variables, missing).filter(
    (h) => h.enabled && h.key.trim(),
  );
  const auth = resolveAuth(request.auth, variables, missing);

  let finalUrl = appendQuery(
    url,
    params.map(({ key, value }) => ({ key, value })),
  );

  if (auth.type === 'bearer' && auth.token) {
    headers.push({ key: 'Authorization', value: `Bearer ${auth.token}`, enabled: true });
  } else if (auth.type === 'basic') {
    headers.push({
      key: 'Authorization',
      value: `Basic ${utf8ToBase64(`${auth.username}:${auth.password}`)}`,
      enabled: true,
    });
  } else if (auth.type === 'apiKey' && auth.key) {
    if (auth.addTo === 'query') {
      finalUrl = appendQuery(finalUrl, [{ key: auth.key, value: auth.value }]);
    } else {
      headers.push({ key: auth.key, value: auth.value, enabled: true });
    }
  } else if (auth.type === 'oauth2') {
    const token = options.oauthToken?.trim();
    if (token) {
      headers.push({ key: 'Authorization', value: `Bearer ${token}`, enabled: true });
    }
  }

  const raw = interpolate(request.body.raw ?? '', variables, missing);
  const form = resolveForm(request.body.form ?? [], variables, missing);
  const body: WireBodyInput = {
    kind: request.body.type,
    raw,
    form,
    filePath: request.body.filePath,
    fileName: request.body.fileName,
  };

  if (!/^https?:\/\//i.test(finalUrl)) {
    throw new Error(finalUrl.startsWith('{{')
      ? t('error.unresolvedBase')
      : t('error.scheme'));
  }

  return {
    input: {
      requestId: crypto.randomUUID(),
      method: request.method.toUpperCase(),
      url: finalUrl,
      headers,
      body,
      timeoutMs: request.timeoutMs && request.timeoutMs > 0
        ? request.timeoutMs
        : defaults.timeoutMs,
      followRedirects: defaults.followRedirects,
      maxRedirects: defaults.maxRedirects,
      verifyTls: defaults.verifyTls,
      useCookieJar: request.useCookieJar !== false,
    },
    finalUrl,
    missing: [...missing],
  };
}

export function templateWithEnvironment(text: string, env: Environment | null): string {
  const variables = enabledVariables(env);
  const missing = new Set<string>();
  return interpolate(text, variables, missing);
}

export function previewEnvironmentValue(
  env: Environment | null,
  name: string,
): string | null {
  if (!env) return null;
  const variable: EnvironmentVariable | undefined = env.variables.find(
    (item) => item.key === name && item.enabled,
  );
  return variable ? variable.value : null;
}