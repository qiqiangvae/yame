import type {
  AuthConfig,
  AuthType,
  OAuth2Config,
  OAuthClientAuth,
  OAuthGrantType,
  TreeNode,
  WorkspaceData,
} from '../types';

export const DEFAULT_OAUTH_REDIRECT_PORT = 53682;

const GRANT_TYPES: OAuthGrantType[] = [
  'authorization_code',
  'client_credentials',
  'refresh_token',
  'password',
];

export function defaultOAuthRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}/callback`;
}

export function defaultOAuth2Config(port = DEFAULT_OAUTH_REDIRECT_PORT): OAuth2Config {
  return {
    grantType: 'authorization_code',
    tokenUrl: '',
    authorizationUrl: '',
    clientId: '',
    clientSecret: '',
    scope: '',
    redirectUri: defaultOAuthRedirectUri(port),
    redirectPort: port,
    clientAuth: 'client_secret_post',
    accessTokenPath: '',
    refreshTokenPath: '',
    tokenTypePath: '',
    expiresInPath: '',
  };
}

export function normalizeOAuth2Config(input: Partial<OAuth2Config> | undefined): OAuth2Config {
  const rawPort = Number(input?.redirectPort);
  const redirectPort =
    Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
      ? rawPort
      : DEFAULT_OAUTH_REDIRECT_PORT;
  const rawGrant = String(input?.grantType ?? '').trim().toLowerCase();
  const grantType = GRANT_TYPES.includes(rawGrant as OAuthGrantType)
    ? (rawGrant as OAuthGrantType)
    : 'authorization_code';
  const clientAuth: OAuthClientAuth = String(input?.clientAuth ?? '')
    .trim()
    .toLowerCase() === 'client_secret_basic'
    ? 'client_secret_basic'
    : 'client_secret_post';
  const redirectUri =
    typeof input?.redirectUri === 'string' && input.redirectUri.trim()
      ? input.redirectUri
      : defaultOAuthRedirectUri(redirectPort);
  return {
    grantType,
    tokenUrl: input?.tokenUrl ?? '',
    authorizationUrl: input?.authorizationUrl ?? '',
    clientId: input?.clientId ?? '',
    clientSecret: input?.clientSecret ?? '',
    scope: input?.scope ?? '',
    redirectUri,
    redirectPort,
    clientAuth,
    accessTokenPath: input?.accessTokenPath ?? '',
    refreshTokenPath: input?.refreshTokenPath ?? '',
    tokenTypePath: input?.tokenTypePath ?? '',
    expiresInPath: input?.expiresInPath ?? '',
  };
}

export function normalizeAuthConfig(raw: Partial<AuthConfig> | undefined): AuthConfig {
  const rawType = String(raw?.type ?? '').trim().toLowerCase();
  let type: AuthType = 'none';
  if (rawType === 'bearer') type = 'bearer';
  else if (rawType === 'basic') type = 'basic';
  else if (rawType === 'apikey') type = 'apiKey';
  else if (rawType === 'oauth2') type = 'oauth2';
  return {
    type,
    token: raw?.token ?? '',
    username: raw?.username ?? '',
    password: raw?.password ?? '',
    key: raw?.key ?? '',
    value: raw?.value ?? '',
    addTo: raw?.addTo === 'query' ? 'query' : 'header',
    oauth2: normalizeOAuth2Config(raw?.oauth2),
  };
}

function normalizeTree(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((node) => {
    if (node.type === 'request') {
      return { ...node, auth: normalizeAuthConfig(node.auth) };
    }
    if (node.type === 'collection' || node.type === 'folder') {
      return { ...node, children: normalizeTree(node.children) };
    }
    return node;
  });
}

/** Fills auth fields missing from older workspace YAML without touching the rest of the data. */
export function normalizeWorkspaceAuth(data: WorkspaceData): WorkspaceData {
  return { ...data, tree: normalizeTree(data.tree) };
}
