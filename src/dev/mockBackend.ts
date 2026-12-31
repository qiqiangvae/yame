/**
 * Browser preview backend.
 *
 * The real app always talks to Rust through Tauri IPC. For visual QA and quick
 * web previews we can boot the same React app in a browser with this small
 * in-memory mock. It is loaded only when `?mock=1` is present and no Tauri
 * internals exist. It is never used by the packaged app.
 */
import fixtureJson from './fixture.json';
import { defaultOAuth2Config } from '../lib/auth';
import {
  findNode,
  findParentId,
  isDescendant,
  removeNodeFromTree,
  updateNodeInTree,
  walkRequests,
} from '../lib/tree';
import type {
  AppConfig,
  Bootstrap,
  Environment,
  HistoryEntry,
  HistorySnapshot,
  HttpResponse,
  KnownIssue,
  RequestNode,
  SendRequestInput,
  TestRunRecord,
  TreeNode,
  WorkspaceData,
  WorkspaceMeta,
} from '../types';

type Fixture = Bootstrap;

const store = structuredClone(fixtureJson) as unknown as Fixture;
const mockSnapshots = new Map<string, HistorySnapshot>();
/** Test-mode run records per workspace, keyed like Rust's `test-runs/<id>/`. */
const mockTestRuns = new Map<string, TestRunRecord[]>();
/** Same cap the Rust side prunes to. */
const MOCK_TEST_RUN_LIMIT = 20;
/** Known issues per workspace, the preview's stand-in for `known.json`. */
const mockKnownIssues = new Map<string, KnownIssue[]>();
const knownKey = (issue: Pick<KnownIssue, 'scopeId' | 'flowId' | 'caseId' | 'signature'>) =>
  [issue.scopeId, issue.flowId, issue.caseId, issue.signature].join('\u0000');
let mockBranch = 'main';
let mockCliInstalled = false;
let mockSkillInstalled = false;
let mockUpdateDownloaded: string | null = null;
let mockUpdateCancel = false;

/**
 * Mirrors the Rust storage rule: a key that is secret anywhere is secret in
 * every environment. Keys added for the first time inherit the flag from the
 * other environments; existing keys follow the submitted environment.
 */
function syncSecretFlags(
  data: WorkspaceData,
  env: Environment,
  previousKeys: Set<string>,
) {
  const desired = new Map<string, boolean>();
  for (const variable of env.variables) {
    const inherited =
      !previousKeys.has(variable.key) &&
      data.environments.some(
        (other) =>
          other.id !== env.id &&
          other.variables.some((item) => item.key === variable.key && item.secret),
      );
    desired.set(variable.key, variable.secret || inherited);
  }
  env.variables = env.variables.map((variable) => {
    const secret = desired.get(variable.key);
    return secret === undefined ? variable : { ...variable, secret };
  });
  data.environments = data.environments.map((other) =>
    other.id === env.id
      ? other
      : {
          ...other,
          variables: other.variables.map((variable) => {
            const secret = desired.get(variable.key);
            return secret === undefined ? variable : { ...variable, secret };
          }),
        },
  );
}

// Older fixtures predate hooks; keep the demo backend shaped like the Rust one.
if (store.activeWorkspace) {
  store.activeWorkspace.history = (store.activeWorkspace.history ?? []).map((entry) => ({
    ...entry,
    hasSnapshot: true,
  }));
  store.activeWorkspace.hooks = store.activeWorkspace.hooks ?? [];
  for (const { request } of walkRequests(store.activeWorkspace.tree)) {
    request.hooks = request.hooks ?? [];
    request.disabledGlobalHookIds = request.disabledGlobalHookIds ?? [];
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch ?? base) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = isObject(out[key]) && isObject(value) ? merge(out[key], value) : value;
  }
  return out as T;
}

function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(16).slice(2, 10)}`;
}

function now(): string {
  return new Date().toISOString();
}

function activeData(): WorkspaceData {
  if (!store.activeWorkspace) {
    throw new Error('No active workspace in demo fixture');
  }
  return store.activeWorkspace;
}

/** Active environment lives in local config, like the Rust backend. */
function setActiveEnvironment(workspaceId: string, envId: string | null) {
  const map = { ...store.config.ui.activeEnvironmentIds };
  if (envId) map[workspaceId] = envId;
  else delete map[workspaceId];
  store.config.ui.activeEnvironmentIds = map;
  const meta = store.workspaces.find((workspace) => workspace.id === workspaceId);
  if (meta) meta.activeEnvironmentId = envId;
  if (store.activeWorkspace?.workspace.id === workspaceId) {
    store.activeWorkspace.workspace.activeEnvironmentId = envId;
  }
}

/** Fixture history predates snapshots; synthesize one so the demo can open it. */
function snapshotForEntry(entry: HistoryEntry): HistorySnapshot {
  const requestId = entry.requestId ?? 'req_demo';
  return {
    request: {
      requestId,
      method: entry.method,
      url: entry.url,
      headers: [
        { key: 'Accept', value: 'application/json', enabled: true },
        { key: 'User-Agent', value: 'Yame/0.2', enabled: true },
      ],
      body: { kind: 'none', form: [] },
      timeoutMs: 30_000,
      followRedirects: true,
      maxRedirects: 10,
      verifyTls: true,
    },
    response: {
      requestId,
      ok: entry.error === null,
      status: entry.status ?? 0,
      statusText: '',
      httpVersion: 'HTTP/1.1',
      headers: [['content-type', 'application/json']],
      bodyText: JSON.stringify(
        { snapshot: true, method: entry.method, url: entry.url },
        null,
        2,
      ),
      bodyBase64: null,
      contentType: 'application/json',
      size: entry.size ?? 0,
      timeMs: entry.timeMs ?? 0,
      headerTimeMs: 0,
      finalUrl: entry.url,
      truncated: false,
      cookies: [],
      error: entry.error ? { kind: 'network', message: entry.error } : null,
    },
  };
}

function snapshotFor(id: string): HistorySnapshot | null {
  const stored = mockSnapshots.get(id);
  if (stored) return stored;
  const entry = activeData().history.find((item) => item.id === id);
  return entry ? snapshotForEntry(entry) : null;
}

function findRequest(id: string): RequestNode | null {
  if (!store.activeWorkspace) return null;
  const hit = walkRequests(store.activeWorkspace.tree).find(({ request }) => request.id === id);
  return hit?.request ?? null;
}

function defaultRequest(id: string, name: string): RequestNode {
  return {
    type: 'request',
    id,
    name,
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: { type: 'none', raw: '', form: [], filePath: undefined, fileName: undefined },
    auth: {
      type: 'none',
      token: '',
      username: '',
      password: '',
      key: '',
      value: '',
      addTo: 'header',
      oauth2: defaultOAuth2Config(),
    },
    docs: '',
    hooks: [],
    assertions: [],
    disabledGlobalHookIds: [],
    order: 999,
    createdAt: now(),
    relPath: `tree/demo/${id}.req.yaml`,
  };
}

function insertAt<T>(list: T[], item: T, index?: number): T[] {
  const at = index == null ? list.length : Math.max(0, Math.min(index, list.length));
  return [...list.slice(0, at), item, ...list.slice(at)];
}

function insertNode(parentId: string | null, node: TreeNode, index?: number): void {
  const data = activeData();
  if (!parentId) {
    data.tree = insertAt(data.tree, node, index);
    return;
  }
  data.tree = updateNodeInTree(data.tree, parentId, (parent) => {
    if (parent.type === 'request' || parent.type === 'flow') return parent;
    return { ...parent, children: insertAt(parent.children, node, index) };
  });
}

function responseHeaders(extra: [string, string][] = []): [string, string][] {
  return [
    ['content-type', 'application/json; charset=utf-8'],
    ['server', 'BaseHTTP/Python 3.15'],
    ...extra,
  ];
}

function jsonResponse(
  requestId: string,
  url: string,
  status: number,
  statusText: string,
  body: unknown,
  headers: [string, string][] = [],
  cookies: string[] = [],
): HttpResponse {
  const text = JSON.stringify(body, null, 2);
  const allHeaders = responseHeaders(headers);
  const size = new TextEncoder().encode(text).length;
  return {
    requestId,
    ok: status >= 200 && status < 300,
    status,
    statusText,
    httpVersion: 'HTTP/1.1',
    headers: allHeaders,
    bodyText: text,
    bodyBase64: null,
    contentType: 'application/json; charset=utf-8',
    size,
    timeMs: 182,
    headerTimeMs: 138,
    finalUrl: url,
    truncated: false,
    cookies,
    error: null,
  };
}

async function sendRequest(args: { input: any }): Promise<HttpResponse> {
  const input = args.input ?? {};
  const url: string = input.url ?? '';
  const method: string = (input.method ?? 'GET').toUpperCase();
  const requestId: string = input.requestId ?? newId('req');
  await sleep(140);
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    path = '';
  }
  const customer = {
    id: 'cus_N9x2kP',
    object: 'customer',
    email: 'ada@example.com',
    name: 'Ada Lovelace',
    created: 1766102400,
    metadata: { plan: 'pro', seats: 12 },
    livemode: false,
  };
  const headers: [string, string][] = [
    ['request-id', 'req_8f2a91c4e0'],
    ['x-ratelimit-remaining', '97'],
    ['cache-control', 'no-store'],
  ];
  const demoCookie = `${['yame', 'demo'].join('_')}=ok; Path=/; HttpOnly; SameSite=Lax`;
  const cookies = [demoCookie];

  if (path === '/v1/customers' && method === 'POST') {
    return jsonResponse(requestId, url, 201, 'Created', customer, headers, cookies);
  }
  if (path === '/v1/customers') {
    return jsonResponse(
      requestId,
      url,
      200,
      'OK',
      {
        object: 'list',
        data: [
          customer,
          {
            id: 'cus_P1m7Qa',
            object: 'customer',
            email: 'grace@example.com',
            name: 'Grace Hopper',
            created: 1766098800,
            metadata: { plan: 'team', seats: 42 },
            livemode: false,
          },
        ],
        has_more: false,
        url: '/v1/customers',
      },
      headers,
      cookies,
    );
  }
  if (path === '/v1/payments') {
    return jsonResponse(
      requestId,
      url,
      200,
      'OK',
      {
        object: 'list',
        data: [
          {
            id: 'pi_3Nk2f',
            object: 'payment_intent',
            amount: 4200,
            currency: 'usd',
            status: 'succeeded',
            customer: 'cus_N9x2kP',
          },
        ],
        has_more: false,
      },
      headers,
      cookies,
    );
  }
  if (path === '/v1/health') {
    return jsonResponse(
      requestId,
      url,
      200,
      'OK',
      { status: 'ok', service: 'acme-pay', version: '1.4.2', region: 'us-east-1' },
      headers,
      cookies,
    );
  }
  return jsonResponse(
    requestId,
    url,
    200,
    'OK',
    {
      method,
      path,
      headers: input.headers ?? [],
      body: input.body ?? null,
    },
    headers,
    cookies,
  );
}

function mockVersionChanges() {
  return [
    {
      id: 'request:tree/acme-pay/payments/list-payments.req.yaml',
      level: 'request',
      kind: 'mod',
      name: 'List payments',
      container: 'Payments',
      method: 'GET',
      detail: null,
      cascade: [],
      stableId: 'req_list_payments',
      path: 'workspaces/demo/tree/acme-pay/payments/list-payments.req.yaml',
      oldPath: null,
    },
    {
      id: 'request:tree/acme-pay/customers/create-customer.req.yaml',
      level: 'request',
      kind: 'add',
      name: 'Create customer',
      container: 'Customers',
      method: 'POST',
      detail: null,
      cascade: [],
      stableId: 'req_create_customer',
      path: 'workspaces/demo/tree/acme-pay/customers/create-customer.req.yaml',
      oldPath: null,
    },
    {
      id: 'folder:tree/acme-pay',
      level: 'folder',
      kind: 'mod',
      name: 'Acme Pay API',
      container: null,
      method: null,
      detail: null,
      cascade: [],
      stableId: 'dir_acme_pay',
      path: 'workspaces/demo/tree/acme-pay/folder.yaml',
      oldPath: null,
    },
    {
      id: 'project:environments/staging.yaml',
      level: 'project',
      kind: 'mod',
      name: 'Staging',
      container: null,
      method: null,
      detail: 'environment',
      cascade: [],
      stableId: 'env_staging',
      path: 'workspaces/demo/environments/staging.yaml',
      oldPath: null,
    },
  ];
}

function mockVersionFindings() {
  return [
    {
      id: 'header-token:list-payments:Authorization',
      level: 'request',
      name: 'List payments',
      container: 'Payments',
      requestId: 'req_list_payments',
      field: 'Authorization',
      code: 'header-token',
      path: 'workspaces/demo/tree/acme-pay/payments/list-payments.req.yaml',
    },
    {
      id: 'unmarked-secret:staging:API_KEY',
      level: 'project',
      name: 'Staging',
      container: null,
      requestId: null,
      field: 'API_KEY',
      code: 'unmarked-secret',
      path: 'workspaces/demo/environments/staging.yaml',
    },
  ];
}

function mockVersionSnapshots(path?: string) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const all = [
    {
      hash: 'a1b2c3d4e5f6',
      shortHash: 'a1b2c3d',
      subject: '新增退款接口与示例数据',
      author: 'Yame',
      date: '3 hours ago',
      timestamp: nowSeconds - 3 * 60 * 60,
    },
    {
      hash: 'b2c3d4e5f6a7',
      shortHash: 'b2c3d4e',
      subject: '更新 Staging 环境地址',
      author: 'Yame',
      date: '6 hours ago',
      timestamp: nowSeconds - 6 * 60 * 60,
    },
    {
      hash: 'c3d4e5f6a7b8',
      shortHash: 'c3d4e5f',
      subject: '重命名支付列表接口',
      author: 'Yame',
      date: 'yesterday',
      timestamp: nowSeconds - 26 * 60 * 60,
    },
    {
      hash: 'd4e5f6a7b8c9',
      shortHash: 'd4e5f6a',
      subject: '补充 webhook 签名说明',
      author: 'Yame',
      date: '2 days ago',
      timestamp: nowSeconds - 50 * 60 * 60,
    },
  ];
  if (path?.includes('list-payments')) return all.filter((_, index) => index !== 1);
  return all;
}

function mockEntityDiff(entityId: string) {
  if (entityId.includes('staging')) {
    return {
      summary: '2 处变化',
      sections: [
        {
          title: '环境变量',
          rows: [
            {
              kind: 'chg',
              key: 'baseUrl',
              old: 'https://api.acme.com/v1',
              new: 'https://api.acme.com/v2',
              text: null,
              sensitive: false,
            },
            {
              kind: 'chg',
              key: 'API_KEY',
              old: '••••',
              new: '••••',
              text: null,
              sensitive: true,
            },
          ],
        },
      ],
    };
  }
  if (entityId.startsWith('folder:')) {
    return {
      summary: '1 处变化',
      sections: [
        {
          title: '文件夹信息',
          rows: [
            {
              kind: 'chg',
              key: '说明',
              old: '支付相关接口',
              new: '支付、退款与订阅接口',
              text: null,
              sensitive: false,
            },
          ],
        },
      ],
    };
  }
  return {
    summary: '5 处变化',
    sections: [
      {
        title: '请求地址',
        rows: [
          {
            kind: 'del',
            key: null,
            old: null,
            new: null,
            text: '{{baseUrl}}/v1/payments?limit=20',
            sensitive: false,
          },
          {
            kind: 'add',
            key: null,
            old: null,
            new: null,
            text: '{{baseUrl}}/v1/payments?limit=50&status=paid',
            sensitive: false,
          },
        ],
      },
      {
        title: '查询参数',
        rows: [
          {
            kind: 'chg',
            key: 'limit',
            old: '20',
            new: '50',
            text: null,
            sensitive: false,
          },
          {
            kind: 'add',
            key: null,
            old: null,
            new: null,
            text: 'status: paid',
            sensitive: false,
          },
        ],
      },
      {
        title: '请求头',
        rows: [
          {
            kind: 'add',
            key: null,
            old: null,
            new: null,
            text: 'X-Trace-Id: {{traceId}}',
            sensitive: false,
          },
          {
            kind: 'del',
            key: null,
            old: null,
            new: null,
            text: 'X-Debug: 1',
            sensitive: false,
          },
        ],
      },
    ],
  };
}

async function invoke(command: string, args: any = {}): Promise<any> {
  switch (command) {
    case 'dev_flags': {
      const params = new URLSearchParams(window.location.search);
      return {
        state: params.get('state'),
        autosend: params.has('autosend') ? '1' : null,
        theme: params.get('theme'),
        request: params.get('request'),
        layout: params.get('layout'),
        export: null,
        sidebar: params.get('sidebar'),
        settingsSection: params.get('settingsSection'),
        workspaceSection: params.get('workspaceSection'),
        helpSection: params.get('helpSection'),
      };
    }
    case 'bootstrap': {
      return clone({
        root: store.root,
        config: store.config,
        workspaces: store.workspaces,
        activeWorkspace: store.activeWorkspace,
        platform: store.platform,
        gitAvailable: store.gitAvailable,
      });
    }
    case 'patch_config': {
      store.config = merge(store.config, args.patch) as AppConfig;
      return clone(store.config);
    }
    case 'set_app_icon': {
      return null;
    }
    case 'load_workspace': {
      if (!store.activeWorkspace) return null;
      const meta =
        store.workspaces.find((workspace) => workspace.id === args.workspaceId) ??
        store.activeWorkspace.workspace;
      return clone({ ...store.activeWorkspace, workspace: meta });
    }
    case 'create_workspace': {
      const meta: WorkspaceMeta = {
        id: newId('ws'),
        name: args.name || 'New workspace',
        slug: (args.name || 'new-workspace').toLowerCase().replace(/\s+/g, '-'),
        createdAt: now(),
        activeEnvironmentId: null,
        color: ['violet', 'mint', 'amber', 'ocean', 'rose'][store.workspaces.length % 5],
      };
      store.workspaces = [...store.workspaces, meta];
      return clone(meta);
    }
    case 'rename_workspace': {
      const meta = store.workspaces.find((workspace) => workspace.id === args.workspaceId);
      if (!meta) throw new Error('Workspace not found');
      meta.name = args.name;
      if (store.activeWorkspace && store.activeWorkspace.workspace.id === meta.id) {
        store.activeWorkspace.workspace.name = args.name;
      }
      return clone(meta);
    }
    case 'update_workspace_style': {
      const meta = store.workspaces.find((workspace) => workspace.id === args.workspaceId);
      if (!meta) throw new Error('Workspace not found');
      if (typeof args.mark === 'string') meta.mark = args.mark;
      if (typeof args.color === 'string') meta.color = args.color;
      const active = store.activeWorkspace?.workspace;
      if (active && active.id === meta.id) {
        active.mark = meta.mark;
        active.color = meta.color;
      }
      return clone(meta);
    }
    case 'delete_workspace': {
      store.workspaces = store.workspaces.filter((workspace) => workspace.id !== args.workspaceId);
      delete store.config.ui.activeEnvironmentIds[args.workspaceId];
      return null;
    }
    case 'save_workspace_hooks': {
      const data = activeData();
      data.hooks = args.input.hooks ?? [];
      return clone(data.hooks);
    }
    case 'move_workspace': {
      const from = store.workspaces.findIndex((workspace) => workspace.id === args.workspaceId);
      if (from < 0) throw new Error('Workspace not found');
      const [moved] = store.workspaces.splice(from, 1);
      const at = Math.max(0, Math.min(args.index ?? store.workspaces.length, store.workspaces.length));
      store.workspaces.splice(at, 0, moved);
      return null;
    }
    case 'set_active_workspace': {
      const meta = store.workspaces.find((workspace) => workspace.id === args.workspaceId);
      if (!meta) throw new Error('Workspace not found');
      store.config.activeWorkspaceId = meta.id;
      if (store.activeWorkspace) store.activeWorkspace.workspace = meta;
      return clone(meta);
    }
    case 'create_node': {
      const input = args.input;
      const id = newId('req');
      const name = input.name || 'New request';
      let node: TreeNode;
      if (input.type === 'folder') {
        node = { type: 'folder', id, name, description: '', order: 999, relPath: '', children: [] };
      } else {
        node = defaultRequest(id, name);
      }
      insertNode(input.parentId ?? null, node);
      return clone(node);
    }
    case 'update_request': {
      // Set from the console or a browser test to exercise the save-conflict
      // dialog without a second process racing the file.
      const conflict = window as unknown as Record<string, unknown>;
      if (conflict.__YAME_CONFLICT_NEXT_UPDATE__) {
        conflict.__YAME_CONFLICT_NEXT_UPDATE__ = false;
        throw 'write-conflict: tree/examples/list-posts.req.yaml was changed by another process since it was read';
      }
      const request = findRequest(args.requestId);
      if (!request || !store.activeWorkspace) throw new Error('Request not found');
      const updated = { ...request, ...args.patch };
      store.activeWorkspace.tree = updateNodeInTree(
        store.activeWorkspace.tree,
        request.id,
        () => updated as TreeNode,
      );
      return clone(updated);
    }
    case 'rename_node': {
      if (!store.activeWorkspace) throw new Error('No workspace');
      let renamed: TreeNode | null = null;
      store.activeWorkspace.tree = updateNodeInTree(
        store.activeWorkspace.tree,
        args.nodeId,
        (node) => {
          renamed = { ...node, name: args.name } as TreeNode;
          return renamed;
        },
      );
      return clone(renamed);
    }
    case 'delete_node': {
      if (!store.activeWorkspace) throw new Error('No workspace');
      store.activeWorkspace.tree = removeNodeFromTree(store.activeWorkspace.tree, args.nodeId);
      return null;
    }
    case 'move_node': {
      const input = args.input;
      const data = activeData();
      const node = findNode(data.tree, input.nodeId);
      if (!node) throw new Error('Node not found');
      if (!input.parentId) {
        const rest = removeNodeFromTree(data.tree, node.id);
        data.tree = insertAt(rest, node, input.index);
        return null;
      }
      const parent = findNode(data.tree, input.parentId);
      if (!parent || parent.type !== 'folder') throw new Error('Choose a destination folder');
      if (
        node.type === 'folder' &&
        (parent.id === node.id || isDescendant(data.tree, node.id, parent.id))
      ) {
        throw new Error('Cannot move a folder into itself or one of its children');
      }
      data.tree = removeNodeFromTree(data.tree, node.id);
      insertNode(parent.id, node, input.index);
      return null;
    }
    case 'duplicate_request': {
      const data = activeData();
      const source = findRequest(args.requestId);
      if (!source) throw new Error('Request not found');
      const copy: RequestNode = {
        ...structuredClone(source),
        id: newId('req'),
        name: args.name || `${source.name} copy`,
        createdAt: now(),
        relPath: source.relPath.replace(/\.req\.yaml$/, `-${newId('copy')}.req.yaml`),
      };
      const insertAfterSource = (children: TreeNode[]) => {
        const index = children.findIndex((node) => node.id === source.id);
        return insertAt(children, copy, index + 1);
      };
      const parentId = findParentId(data.tree, source.id);
      if (!parentId) {
        data.tree = insertAfterSource(data.tree);
      } else {
        data.tree = updateNodeInTree(data.tree, parentId, (parent) =>
          parent.type === 'request' || parent.type === 'flow'
            ? parent
            : ({ ...parent, children: insertAfterSource(parent.children) } as TreeNode),
        );
      }
      return clone(copy);
    }
    case 'duplicate_flow': {
      const data = activeData();
      const source = findNode(data.tree, args.flowId);
      if (!source || source.type !== 'flow') throw new Error('Flow not found');
      const copy: TreeNode = {
        ...structuredClone(source),
        id: newId('flow'),
        name: args.name || `${source.name} copy`,
        createdAt: now(),
        relPath: source.relPath.replace(/\.flow\.yaml$/, `-${newId('copy')}.flow.yaml`),
      };
      const insertAfterSource = (children: TreeNode[]) => {
        const index = children.findIndex((node) => node.id === source.id);
        return insertAt(children, copy, index + 1);
      };
      const parentId = findParentId(data.tree, source.id);
      if (!parentId) {
        data.tree = insertAfterSource(data.tree);
      } else {
        data.tree = updateNodeInTree(data.tree, parentId, (parent) =>
          parent.type === 'request' || parent.type === 'flow'
            ? parent
            : ({ ...parent, children: insertAfterSource(parent.children) } as TreeNode),
        );
      }
      return clone(copy);
    }
    case 'save_environment': {
      const envInput = args.input.env;
      const data = activeData();
      const existing = envInput.id
        ? data.environments.find((environment) => environment.id === envInput.id)
        : null;
      const previousKeys = new Set(
        existing?.variables.map((variable) => variable.key) ?? [],
      );
      const env: Environment = {
        id: existing?.id ?? newId('env'),
        name: envInput.name || 'New environment',
        order: existing?.order ?? data.environments.length + 1,
        variables: envInput.variables ?? [],
        relPath: existing?.relPath ?? 'environments/mock.yaml',
      };
      if (existing) {
        data.environments = data.environments.map((item) => (item.id === env.id ? env : item));
      } else {
        data.environments = [...data.environments, env];
      }
      syncSecretFlags(data, env, previousKeys);
      if (envInput.makeActive || !data.workspace.activeEnvironmentId) {
        setActiveEnvironment(data.workspace.id, env.id);
      }
      return clone(env);
    }
    case 'delete_environment': {
      const data = activeData();
      data.environments = data.environments.filter((env) => env.id !== args.envId);
      if (data.workspace.activeEnvironmentId === args.envId) {
        setActiveEnvironment(data.workspace.id, data.environments[0]?.id ?? null);
      }
      return data.workspace.activeEnvironmentId;
    }
    case 'set_active_environment': {
      const data = activeData();
      setActiveEnvironment(data.workspace.id, args.envId ?? null);
      return null;
    }
    case 'set_environment_variables': {
      const data = activeData();
      const env = data.environments.find(
        (environment) => environment.id === args.input.envId,
      );
      if (!env) throw new Error('Environment not found');
      const previousKeys = new Set(env.variables.map((variable) => variable.key));
      for (const update of args.input.updates ?? []) {
        if (update.remove) {
          env.variables = env.variables.filter((variable) => variable.key !== update.key);
          continue;
        }
        const existing = env.variables.find((variable) => variable.key === update.key);
        if (existing) {
          existing.value = update.value;
          existing.enabled = update.enabled ?? true;
          existing.secret = update.secret ?? false;
        } else {
          env.variables.push({
            key: update.key,
            value: update.value,
            enabled: update.enabled ?? true,
            secret: update.secret ?? false,
          });
        }
      }
      syncSecretFlags(data, env, previousKeys);
      return clone(env);
    }
    case 'add_history': {
      const entry: HistoryEntry = {
        id: newId('hist'),
        at: now(),
        method: args.entry.method,
        url: args.entry.url,
        status: args.entry.status ?? null,
        timeMs: args.entry.timeMs ?? null,
        size: args.entry.size ?? null,
        requestId: args.entry.requestId ?? null,
        requestName: args.entry.requestName ?? null,
        error: args.entry.error ?? null,
        environmentName: args.entry.environmentName,
        hasSnapshot: false,
      };
      activeData().history = [entry, ...activeData().history].slice(
        0,
        Math.max(1, Math.min(1000, store.config.history.limit)),
      );
      return clone(entry);
    }
    case 'read_history_snapshot':
      return snapshotFor(args.id);
    case 'clear_history':
      activeData().history = [];
      mockSnapshots.clear();
      return null;
    // Test-mode run records: the preview keeps them like Rust keeps the files,
    // per workspace and pruned to the newest 20, so baseline behaviour can be
    // exercised without the packaged app.
    case 'save_test_run_cmd': {
      const record = args.record as TestRunRecord;
      const saved = [
        record,
        ...(mockTestRuns.get(args.workspaceId) ?? []).filter((entry) => entry.id !== record.id),
      ]
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, MOCK_TEST_RUN_LIMIT);
      mockTestRuns.set(args.workspaceId, saved);
      return clone(saved);
    }
    case 'list_test_runs_cmd':
      return clone(mockTestRuns.get(args.workspaceId) ?? []);
    case 'clear_test_runs_cmd':
      mockTestRuns.delete(args.workspaceId);
      return null;
    // Known issues are not run history: clearing the runs keeps them, exactly
    // like the Rust side.
    case 'list_known_issues_cmd':
      return clone(mockKnownIssues.get(args.workspaceId) ?? []);
    case 'save_known_issue_cmd': {
      const issue = args.issue as KnownIssue;
      const issues = (mockKnownIssues.get(args.workspaceId) ?? []).filter(
        (entry) => knownKey(entry) !== knownKey(issue),
      );
      issues.push(issue);
      mockKnownIssues.set(args.workspaceId, issues);
      return clone(issues);
    }
    case 'remove_known_issue_cmd': {
      const key = knownKey({
        scopeId: args.scopeId,
        flowId: args.flowId,
        caseId: args.caseId,
        signature: args.signature,
      });
      const issues = (mockKnownIssues.get(args.workspaceId) ?? []).filter(
        (entry) => knownKey(entry) !== key,
      );
      mockKnownIssues.set(args.workspaceId, issues);
      return clone(issues);
    }
    case 'send_request': {
      const response = await sendRequest(args);
      const input = args.input as SendRequestInput;
      if (!args.workspaceId) return { response, history: null };
      const entry: HistoryEntry = {
        id: newId('hist'),
        at: now(),
        method: input.method ?? 'GET',
        url: response.finalUrl,
        status: response.status || null,
        timeMs: response.timeMs || null,
        size: response.size || null,
        requestId: input.requestId ?? null,
        requestName: args.requestName ?? null,
        error: response.error?.message ?? null,
        environmentName: args.environmentName ?? null,
        hasSnapshot: true,
      };
      mockSnapshots.set(entry.id, { request: clone(input), response: clone(response) });
      activeData().history = [entry, ...activeData().history].slice(
        0,
        Math.max(1, Math.min(1000, store.config.history.limit)),
      );
      return { response, history: clone(entry) };
    }
    case 'cancel_request':
      return null;
    case 'oauth_token_status':
      return null;
    case 'oauth_authorize':
    case 'oauth_exchange':
    case 'oauth_refresh':
    case 'oauth_ensure_token':
      return {
        accessToken: 'mock-access-token',
        refreshToken: 'mock-refresh-token',
        tokenType: 'Bearer',
        expiresAt: Date.now() + 3_600_000,
        scope: null,
      };
    case 'oauth_cancel':
      return null;
    case 'save_export_file':
      return true;
    case 'write_dev_export':
      return true;
    case 'version_changes':
      return clone(mockVersionChanges());
    case 'version_sensitive':
      return clone(mockVersionFindings());
    case 'version_snapshots':
      return clone(mockVersionSnapshots(args.path));
    case 'version_snapshot_detail':
      return clone(mockVersionChanges());
    case 'version_entity_diff':
      return clone(mockEntityDiff(args.entityId));
    case 'version_restore_preview':
      return clone({
        snapshot: mockVersionSnapshots()[0],
        entities: mockVersionChanges(),
        findings: mockVersionFindings(),
      });
    case 'version_remote_status':
      return {
        configured: true,
        remote: 'origin',
        remoteUrl: 'github.com/acme/api-backup',
        branch: mockBranch,
        upstream: `origin/${mockBranch}`,
        ahead: 2,
        behind: 0,
        lastBackup: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        error: null,
      };
    case 'version_set_remote':
      return {
        configured: true,
        remote: 'origin',
        remoteUrl: String(args.url || 'github.com/acme/api-backup'),
        branch: mockBranch,
        upstream: `origin/${mockBranch}`,
        ahead: 2,
        behind: 0,
        lastBackup: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        error: null,
      };
    case 'version_commit':
      if (!args.force) {
        return {
          committed: false,
          commit: null,
          blocked: true,
          findings: mockVersionFindings(),
          message: 'Sensitive values detected',
        };
      }
      return {
        committed: true,
        commit: {
          hash: 'a1b2c3d',
          subject: args.message || 'Snapshot',
          author: 'Yame',
          date: 'just now',
        },
        blocked: false,
        findings: [],
        message: 'Committed',
      };
    case 'version_restore':
    case 'version_restore_file':
      return {
        restored: true,
        blocked: false,
        findings: [],
        backupCommit: {
          hash: 'b2c3d4e',
          subject: '恢复前自动保存',
          author: 'Yame',
          date: 'just now',
        },
        commit: {
          hash: 'c3d4e5f',
          subject: '恢复至 a1b2c3d',
          author: 'Yame',
          date: 'just now',
        },
        message: 'Restored',
      };
    case 'version_branches':
      return [
        { name: 'main', current: mockBranch === 'main', remote: false },
        { name: 'staging', current: mockBranch === 'staging', remote: false },
        { name: 'file', current: mockBranch === 'file', remote: true },
        { name: 'playground', current: mockBranch === 'playground', remote: true },
      ];
    case 'version_switch_branch':
      mockBranch = args.branch;
      return {
        switched: true,
        blocked: false,
        findings: [],
        branch: mockBranch,
        message: 'Switched',
      };
    case 'version_push':
      return {
        pushed: true,
        ahead: 2,
        behind: 0,
        message: 'Pushed',
      };
    case 'version_update_preview':
      return {
        available: 0,
        upstream: 'origin/main',
        entities: [],
        conflicts: [],
        error: null,
      };
    case 'version_apply_update':
      return { updated: false, commit: null, message: 'Already up to date' };
    case 'import_background':
      return 'backgrounds/mock.png';
    case 'read_background':
      throw new Error('Background images are unavailable in the browser preview');
    case 'remove_background':
      return null;
    case 'update_check': {
      // A real-looking release so the settings row and the rail can be
      // reviewed in the browser preview.
      mockUpdateDownloaded = mockUpdateDownloaded ? '~/Library/Caches/yame/updates/0.8.4/Yame_0.8.4_aarch64.dmg' : null;
      return {
        currentVersion: __APP_VERSION__,
        latestVersion: '0.8.4',
        available: true,
        assetName: 'Yame_0.8.4_aarch64.dmg',
        assetUrl: 'https://example.com/Yame_0.8.4_aarch64.dmg',
        downloadedPath: mockUpdateDownloaded,
        notes: MOCK_RELEASE_NOTES,
      };
    }
    case 'update_download': {
      const total = 8_800_000;
      mockUpdateCancel = false;
      for (let step = 1; step <= 8; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 260));
        if (mockUpdateCancel) throw new Error('update cancelled');
        emitMockEvent('yame://update-progress', {
          downloaded: Math.round((total * step) / 8),
          total,
        });
      }
      mockUpdateDownloaded = '~/Library/Caches/yame/updates/0.8.4/Yame_0.8.4_aarch64.dmg';
      return mockUpdateDownloaded;
    }
    case 'update_cancel':
      mockUpdateCancel = true;
      return null;
    case 'update_notes':
      return MOCK_RELEASE_NOTES;
    case 'update_menu_state':
      return null;
    case 'update_install':
      return { installed: false };
    case 'update_restart':
      return null;
    case 'plugin:dialog|open':
      return args?.options?.filters ? '/Users/demo/Kun-AI.apifox.json' : null;
    case 'import_project':
      return {
        format: 'Apifox',
        project: 'Kun-AI',
        containers: 15,
        requests: 290,
        environments: 13,
      };
    case 'plugin:dialog|save':
      return null;
    case 'plugin:opener|reveal_item_in_dir':
      return null;
    case 'agent_status': {
      const dir = args.skillsDir || '~/.agents/skills';
      return {
        cli: {
          installed: mockCliInstalled,
          path: '~/.local/bin/yame-cli',
          target: mockCliInstalled
            ? '/Applications/Yame.app/Contents/Resources/resources/yame-cli'
            : null,
          version: __APP_VERSION__,
        },
        skill: {
          installed: mockSkillInstalled,
          upToDate: mockSkillInstalled,
          path: `${dir}/yame-cli/SKILL.md`,
        },
      };
    }
    case 'install_cli':
      mockCliInstalled = true;
      return {
        installed: true,
        path: '~/.local/bin/yame-cli',
        target: '/Applications/Yame.app/Contents/Resources/resources/yame-cli',
        version: __APP_VERSION__,
      };
    case 'uninstall_cli':
      mockCliInstalled = false;
      return {
        installed: false,
        path: '~/.local/bin/yame-cli',
        target: null,
        version: __APP_VERSION__,
      };
    case 'install_skill':
      mockSkillInstalled = true;
      return {
        installed: true,
        upToDate: true,
        path: `${args.skillsDir}/yame-cli/SKILL.md`,
      };
    case 'uninstall_skill':
      mockSkillInstalled = false;
      return {
        installed: false,
        upToDate: false,
        path: `${args.skillsDir}/yame-cli/SKILL.md`,
      };
    default:
      console.warn('[yame mock] unhandled command', command, args);
      return null;
  }
}


const MOCK_RELEASE_NOTES = [
  '这一版把更新流程从头做了一遍：下载有进度，安装一次点击。',
  '',
  '## 新功能',
  '- 标签页键盘导航：`⌃Tab` 循环、`⌘1`–`⌘9` 直达',
  '- yame-cli 可以新建、改名、复制环境，并从 `.env` 导入',
  '- **更新日志面板**：更新后首次启动自动弹出，按三节分组',
  '',
  '## 优化',
  '- 长流程的步骤列表在面板内滚动，不再顶破面板',
  '- 更新：下载显示进度，超过 10 秒没有新数据会转琥珀色',
  '',
  '## 修复',
  '- 界面和 CLI 同时改一条请求时，不再丢掉后写入的那份',
  '',
  '## 安装',
  '把 `Yame.app` 拖进 Applications。',
  '',
].join('\n');

/** Tauri emits through an internal IPC; the preview keeps a local registry. */
function emitMockEvent(event: string, payload: unknown) {
  const handlers = mockEventHandlers.get(event);
  if (!handlers) return;
  for (const handler of handlers) handler({ event, payload, id: 0 });
}

const mockEventHandlers = new Map<string, ((event: unknown) => void)[]>();

export function installMockBackend(): void {
  const global = window as unknown as {
    __YAME_BROWSER_MOCK__?: boolean;
    __TAURI_INTERNALS__?: unknown;
  };
  global.__YAME_BROWSER_MOCK__ = true;
  global.__TAURI_INTERNALS__ = {
    invoke,
    // Minimal event bus: the app's `listen()` calls land here so mock commands
    // can emit `yame://update-progress` the way Rust does.
    event: {
      listen: async (event: string, handler: (payload: unknown) => void) => {
        const list = mockEventHandlers.get(event) ?? [];
        list.push(handler);
        mockEventHandlers.set(event, list);
        return Math.floor(Math.random() * 1_000_000);
      },
      unlisten: async (event: string, id: number) => {
        void event;
        void id;
      },
      emit: async (event: string, payload: unknown) => {
        emitMockEvent(event, payload);
      },
    },
    transformCallback: (callback: unknown) => {
      const id = Math.floor(Math.random() * 1_000_000);
      (window as unknown as Record<string, unknown>)[`_${id}`] = callback;
      return id;
    },
    unregisterCallback: () => undefined,
  };
}