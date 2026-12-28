import type {
  FlowNode,
  FolderNode,
  RequestNode,
  TreeNode,
} from '../types';

/** Folders hold children; requests and flows are leaves. */
export function isContainer(node: TreeNode): node is FolderNode {
  return node.type === 'folder';
}

export function isLeaf(node: TreeNode): node is RequestNode | FlowNode {
  return !isContainer(node);
}

export function findNode(tree: TreeNode[], id: string | null): TreeNode | null {
  if (!id) return null;
  for (const node of tree) {
    if (node.id === id) return node;
    if (isContainer(node)) {
      const found = findNode(node.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function findRequest(tree: TreeNode[], id: string | null): RequestNode | null {
  const node = findNode(tree, id);
  return node && node.type === 'request' ? node : null;
}

export function findFlow(tree: TreeNode[], id: string | null): FlowNode | null {
  const node = findNode(tree, id);
  return node && node.type === 'flow' ? node : null;
}

export function findParentId(tree: TreeNode[], id: string): string | null {
  for (const node of tree) {
    if (!isContainer(node)) continue;
    if (node.children.some((child) => child.id === id)) return node.id;
    const found = findParentId(node.children, id);
    if (found) return found;
  }
  return null;
}

export function walkRequests(
  tree: TreeNode[],
  path: string[] = [],
): { request: RequestNode; path: string[] }[] {
  const out: { request: RequestNode; path: string[] }[] = [];
  for (const node of tree) {
    if (node.type === 'request') {
      out.push({ request: node, path });
    } else if (isContainer(node)) {
      out.push(...walkRequests(node.children, [...path, node.name]));
    }
  }
  return out;
}

export function walkFlows(
  tree: TreeNode[],
  path: string[] = [],
): { flow: FlowNode; path: string[] }[] {
  const out: { flow: FlowNode; path: string[] }[] = [];
  for (const node of tree) {
    if (node.type === 'flow') {
      out.push({ flow: node, path });
    } else if (isContainer(node)) {
      out.push(...walkFlows(node.children, [...path, node.name]));
    }
  }
  return out;
}

export function collectRequestIds(node: TreeNode): string[] {
  if (node.type === 'request') return [node.id];
  if (node.type === 'flow') return [];
  return node.children.flatMap(collectRequestIds);
}

/** Root-level folders; the tree array is itself the container list. */
export function rootFolders(tree: TreeNode[]): FolderNode[] {
  return tree.filter((node): node is FolderNode => node.type === 'folder');
}

export function firstRequest(tree: TreeNode[]): RequestNode | null {
  return walkRequests(tree)[0]?.request ?? null;
}

export interface HiddenCaseState {
  /** Folders whose requests are hidden, including folders under a hidden ancestor. */
  effectiveFolders: Set<string>;
  /** Hidden request count under each folder, including descendants. */
  hiddenCounts: Map<string, number>;
}

/** Resolve recursive request hiding for a tree given the flagged folder ids. */
export function resolveHiddenCases(
  tree: TreeNode[],
  flaggedIds: Set<string>,
): HiddenCaseState {
  const effectiveFolders = new Set<string>();
  const hiddenCounts = new Map<string, number>();

  const visit = (nodes: TreeNode[], inheritedHidden: boolean): number => {
    let hidden = 0;
    for (const node of nodes) {
      if (node.type === 'request') {
        if (inheritedHidden) hidden += 1;
        continue;
      }
      if (node.type === 'flow') continue;
      const folderHidden = inheritedHidden || flaggedIds.has(node.id);
      if (folderHidden) effectiveFolders.add(node.id);
      const childHidden = visit(node.children, folderHidden);
      hiddenCounts.set(node.id, childHidden);
      hidden += childHidden;
    }
    return hidden;
  };

  visit(tree, false);
  return { effectiveFolders, hiddenCounts };
}

export function nodePathNames(tree: TreeNode[], id: string, trail: string[] = []): string[] {
  for (const node of tree) {
    if (node.id === id) return trail;
    if (isContainer(node)) {
      const found = nodePathNames(node.children, id, [...trail, node.name]);
      if (found.length || node.children.some((c) => c.id === id)) return found;
    }
  }
  return [];
}

export function countRequests(node: TreeNode): number {
  if (node.type === 'request') return 1;
  if (node.type === 'flow') return 0;
  return node.children.reduce((sum, child) => sum + countRequests(child), 0);
}

export function updateNodeInTree(
  tree: TreeNode[],
  id: string,
  updater: (node: TreeNode) => TreeNode,
): TreeNode[] {
  let changed = false;
  const next = tree.map((node) => {
    if (node.id === id) {
      const updated = updater(node);
      if (updated !== node) changed = true;
      return updated;
    }
    if (!isContainer(node)) return node;
    const children = updateNodeInTree(node.children, id, updater);
    if (children === node.children) return node;
    changed = true;
    return { ...node, children };
  });
  // Returning the original array keeps untouched branches referentially stable
  // (one keystroke should not clone the whole tree).
  return changed ? next : tree;
}

export function removeNodeFromTree(tree: TreeNode[], id: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of tree) {
    if (node.id === id) continue;
    if (!isContainer(node)) out.push(node);
    else out.push({ ...node, children: removeNodeFromTree(node.children, id) } as TreeNode);
  }
  return out;
}

export function findContainer(tree: TreeNode[], id: string | null): FolderNode | null {
  if (!id) return null;
  const node = findNode(tree, id);
  return node && isContainer(node) ? node : null;
}

export function allRequestIds(tree: TreeNode[]): Set<string> {
  return new Set(walkRequests(tree).map(({ request }) => request.id));
}

/** Every node id in the tree, leaves included; used to validate saved tabs. */
export function allNodeIds(tree: TreeNode[]): Set<string> {
  const ids = new Set<string>();
  const visit = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      ids.add(node.id);
      if (isContainer(node)) visit(node.children);
    }
  };
  visit(tree);
  return ids;
}

export function isDescendant(tree: TreeNode[], ancestorId: string, nodeId: string): boolean {
  const ancestor = findNode(tree, ancestorId);
  if (!ancestor || !isContainer(ancestor)) return false;
  return collectRequestIds(ancestor).includes(nodeId) || findNode(ancestor.children, nodeId) !== null;
}

/** Structural equality for the plain JSON values the workspace is made of. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJson(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(
    (key) => Object.prototype.hasOwnProperty.call(right, key) && sameJson(left[key], right[key]),
  );
}

/**
 * Takes a workspace as read from disk and keeps every node object that did not
 * change, so an external reload only touches what it has to: memoized tree rows
 * skip re-rendering and the panel the user is looking at keeps its identity.
 * Nodes in `keep` (requests with unsaved local edits) stay as the local copy.
 */
export function mergeTree(
  current: TreeNode[],
  next: TreeNode[],
  keep: ReadonlySet<string>,
): TreeNode[] {
  const previous = new Map<string, TreeNode>();
  const index = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      previous.set(node.id, node);
      if (isContainer(node)) index(node.children);
    }
  };
  index(current);

  function mergeNode(old: TreeNode | undefined, node: TreeNode): TreeNode {
    if (old && keep.has(node.id)) return old;
    if (node.type === 'folder') {
      const oldFolder = old?.type === 'folder' ? old : undefined;
      const children = mergeNodes(oldFolder?.children ?? [], node.children);
      if (
        oldFolder &&
        children === oldFolder.children &&
        oldFolder.name === node.name &&
        oldFolder.description === node.description &&
        oldFolder.order === node.order &&
        oldFolder.relPath === node.relPath
      ) {
        return oldFolder;
      }
      return children === node.children ? node : { ...node, children };
    }
    return old && sameJson(old, node) ? old : node;
  }

  function mergeNodes(oldNodes: TreeNode[], newNodes: TreeNode[]): TreeNode[] {
    const merged = newNodes.map((node) => mergeNode(previous.get(node.id), node));
    return merged.length === oldNodes.length && merged.every((node, i) => node === oldNodes[i])
      ? oldNodes
      : merged;
  }

  return mergeNodes(current, next);
}

export function getMethodClass(method: string): string {
  const m = method.toUpperCase();
  if (m === 'GET') return 'get';
  if (m === 'POST') return 'post';
  if (m === 'PUT') return 'put';
  if (m === 'PATCH') return 'patch';
  if (m === 'DELETE') return 'delete';
  return 'other';
}