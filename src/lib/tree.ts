import type { CollectionNode, FolderNode, RequestNode, TreeNode } from '../types';

export function findNode(tree: TreeNode[], id: string | null): TreeNode | null {
  if (!id) return null;
  for (const node of tree) {
    if (node.id === id) return node;
    if (node.type !== 'request') {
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

export function findParentId(tree: TreeNode[], id: string): string | null {
  for (const node of tree) {
    if (node.type === 'request') continue;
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
    } else {
      out.push(...walkRequests(node.children, [...path, node.name]));
    }
  }
  return out;
}

export function collectRequestIds(node: TreeNode): string[] {
  if (node.type === 'request') return [node.id];
  return node.children.flatMap(collectRequestIds);
}

export function collectCollections(tree: TreeNode[]): CollectionNode[] {
  return tree.filter((node): node is CollectionNode => node.type === 'collection');
}

export function firstRequest(tree: TreeNode[]): RequestNode | null {
  return walkRequests(tree)[0]?.request ?? null;
}

export function nodePathNames(tree: TreeNode[], id: string, trail: string[] = []): string[] {
  for (const node of tree) {
    if (node.id === id) return trail;
    if (node.type !== 'request') {
      const found = nodePathNames(node.children, id, [...trail, node.name]);
      if (found.length || node.children.some((c) => c.id === id)) return found;
    }
  }
  return [];
}

export function countRequests(node: TreeNode): number {
  if (node.type === 'request') return 1;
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
    if (node.type === 'request') return node;
    const children = updateNodeInTree(node.children, id, updater);
    if (children === node.children) return node;
    changed = true;
    return { ...node, children } as FolderNode | CollectionNode;
  });
  // Returning the original array keeps untouched branches referentially stable
  // (one keystroke should not clone the whole tree).
  return changed ? next : tree;
}

export function removeNodeFromTree(tree: TreeNode[], id: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of tree) {
    if (node.id === id) continue;
    if (node.type === 'request') out.push(node);
    else out.push({ ...node, children: removeNodeFromTree(node.children, id) } as TreeNode);
  }
  return out;
}

export function findContainer(tree: TreeNode[], id: string | null): CollectionNode | FolderNode | null {
  if (!id) return null;
  const node = findNode(tree, id);
  return node && node.type !== 'request' ? node : null;
}

export function allRequestIds(tree: TreeNode[]): Set<string> {
  return new Set(walkRequests(tree).map(({ request }) => request.id));
}

export function isDescendant(tree: TreeNode[], ancestorId: string, nodeId: string): boolean {
  const ancestor = findNode(tree, ancestorId);
  if (!ancestor || ancestor.type === 'request') return false;
  return collectRequestIds(ancestor).includes(nodeId) || findNode(ancestor.children, nodeId) !== null;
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