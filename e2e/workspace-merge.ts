import assert from 'node:assert/strict';
import { mergeTree } from '../src/lib/tree';
import type { FolderNode, RequestNode, TreeNode } from '../src/types';

function request(id: string, patch: Partial<RequestNode> = {}): RequestNode {
  return {
    type: 'request',
    id,
    name: `Request ${id}`,
    method: 'GET',
    url: 'https://api.example.com/items',
    params: [],
    headers: [],
    body: { type: 'none', raw: '', form: [] },
    auth: {
      type: 'none',
      token: '',
      username: '',
      password: '',
      key: '',
      value: '',
      addTo: 'header',
      oauth2: {
        grantType: 'client_credentials',
        tokenUrl: '',
        authorizationUrl: '',
        clientId: '',
        clientSecret: '',
        scope: '',
        redirectUri: '',
        redirectPort: 0,
        clientAuth: 'client_secret_post',
        accessTokenPath: '',
        refreshTokenPath: '',
        tokenTypePath: '',
        expiresInPath: '',
      },
    },
    docs: '',
    hooks: [],
    assertions: [],
    disabledGlobalHookIds: [],
    useCookieJar: true,
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    relPath: `tree/${id}.req.yaml`,
    ...patch,
  };
}

function folder(id: string, children: TreeNode[], patch: Partial<FolderNode> = {}): FolderNode {
  return {
    type: 'folder',
    id,
    name: `Folder ${id}`,
    description: '',
    order: 0,
    relPath: `tree/${id}/folder.yaml`,
    children,
    ...patch,
  };
}

/** What `load_workspace` returns: same content, fresh objects. */
const fromDisk = (tree: TreeNode[]) => structuredClone(tree);

// ---- an identical reload keeps every object as it was ------------------------

{
  const current = [folder('f1', [request('r1'), request('r2')])];
  const merged = mergeTree(current, fromDisk(current), new Set());
  assert.equal(merged, current, 'an identical reload keeps the tree array');
  assert.equal(merged[0], current[0], 'an identical reload keeps the folder');
  assert.equal(
    (merged[0] as FolderNode).children[0],
    (current[0] as FolderNode).children[0],
    'an identical reload keeps the request',
  );
}

// ---- an edit on disk replaces only the edited request ------------------------

{
  const current = [folder('f1', [request('r1'), request('r2')])];
  const next = fromDisk(current);
  (next[0] as FolderNode).children[1] = request('r2', { name: 'Edited on disk' });
  const merged = mergeTree(current, next, new Set());
  const oldFolder = current[0] as FolderNode;
  const mergedFolder = merged[0] as FolderNode;
  assert.notEqual(merged, current);
  assert.notEqual(mergedFolder, oldFolder, 'the folder is rebuilt around the change');
  assert.equal(
    mergedFolder.children[0],
    oldFolder.children[0],
    'the untouched request keeps its object',
  );
  assert.equal(mergedFolder.children[1].name, 'Edited on disk');
  assert.notEqual(mergedFolder.children[1], oldFolder.children[1]);
}

// ---- additions and removals land without touching the rest -------------------

{
  const current = [folder('f1', [request('r1')])];
  const next = fromDisk(current);
  (next[0] as FolderNode).children.push(request('r2'));
  const merged = mergeTree(current, next, new Set());
  const oldFolder = current[0] as FolderNode;
  const mergedFolder = merged[0] as FolderNode;
  assert.deepEqual(
    mergedFolder.children.map((node) => node.id),
    ['r1', 'r2'],
  );
  assert.equal(mergedFolder.children[0], oldFolder.children[0]);
}

{
  const current = [folder('f1', [request('r1'), request('r2')])];
  const next = fromDisk(current);
  (next[0] as FolderNode).children = [(next[0] as FolderNode).children[1]];
  const merged = mergeTree(current, next, new Set());
  const mergedFolder = merged[0] as FolderNode;
  assert.deepEqual(
    mergedFolder.children.map((node) => node.id),
    ['r2'],
  );
  assert.equal(mergedFolder.children[0], (current[0] as FolderNode).children[1]);
}

// ---- a request with unsaved local edits stays local --------------------------

{
  const current = [folder('f1', [request('r1', { name: 'Typing here' }), request('r2')])];
  const next = [
    folder('f1', [
      request('r1', { name: 'From disk' }),
      request('r2', { name: 'From disk too' }),
    ]),
  ];
  const merged = mergeTree(current, next, new Set(['r1']));
  const oldFolder = current[0] as FolderNode;
  const mergedFolder = merged[0] as FolderNode;
  assert.equal(mergedFolder.children[0], oldFolder.children[0], 'the edited request keeps its object');
  assert.equal(mergedFolder.children[0].name, 'Typing here');
  assert.equal(mergedFolder.children[1].name, 'From disk too', 'the rest still follows the disk');
}

// ---- folder renames and nested edits keep untouched siblings ----------------

{
  const current = [folder('f1', [folder('f2', [request('r1')])], { name: 'Old' })];
  const next = fromDisk(current);
  (next[0] as FolderNode).name = 'Renamed';
  const merged = mergeTree(current, next, new Set());
  const oldFolder = current[0] as FolderNode;
  const mergedFolder = merged[0] as FolderNode;
  assert.equal(mergedFolder.name, 'Renamed');
  assert.notEqual(mergedFolder, oldFolder);
  assert.equal(
    mergedFolder.children[0],
    oldFolder.children[0],
    'a child folder that did not change keeps its object',
  );
}

{
  const current = [
    folder('f1', [folder('f2', [request('r1')])]),
    folder('f3', [request('r2')]),
  ];
  const next = fromDisk(current);
  ((next[0] as FolderNode).children[0] as FolderNode).children[0] = request('r1', {
    url: 'https://api.example.com/v2',
  });
  const merged = mergeTree(current, next, new Set());
  assert.notEqual(merged[0], current[0], 'the changed branch is rebuilt');
  assert.notEqual(
    (merged[0] as FolderNode).children[0],
    (current[0] as FolderNode).children[0],
    'the folder holding the changed request is rebuilt',
  );
  assert.equal(merged[1], current[1], 'the other root folder keeps its object');
}

console.log('workspace merge tests passed');
