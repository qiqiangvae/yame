import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Folder,
  FolderInput,
  FolderPlus,
  Inbox,
  Layers,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../store';
import { countRequests, findNode, isDescendant } from '../../lib/tree';
import type { CollectionNode, FolderNode, RequestNode, TreeNode } from '../../types';
import { EmptyState, MethodBadge } from '../ui';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './ContextMenu';
import { MoveDialog } from './MoveDialog';
import { useT } from '../../i18n';

type ContainerNode = CollectionNode | FolderNode;

interface SearchHit {
  request: RequestNode;
  path: string[];
}

interface EditingState {
  id: string;
  draft: string;
}

const EMPTY_COLLAPSED = new Set<string>();

function findAncestorIds(
  tree: TreeNode[],
  targetId: string,
  trail: string[] = [],
): string[] | null {
  for (const node of tree) {
    if (node.id === targetId) return trail;
    if (node.type !== 'request') {
      const found = findAncestorIds(node.children, targetId, [...trail, node.id]);
      if (found) return found;
    }
  }
  return null;
}

/** Flat search results, including a path breadcrumb for each match. */
function collectSearchHits(tree: TreeNode[], needle: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const visit = (nodes: TreeNode[], trail: string[], ancestorMatched: boolean) => {
    for (const node of nodes) {
      if (node.type === 'request') {
        const selfMatched =
          node.name.toLowerCase().includes(needle) ||
          node.url.toLowerCase().includes(needle);
        if (selfMatched || ancestorMatched) hits.push({ request: node, path: trail });
      } else {
        visit(
          node.children,
          [...trail, node.name],
          ancestorMatched || node.name.toLowerCase().includes(needle),
        );
      }
    }
  };
  visit(tree, [], false);
  return hits;
}

function InlineNameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [value, setValue] = useState(initial);
  const finishedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const finish = (commit: boolean) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const name = value.trim();
    if (commit && name && name !== initial) onCommit(name);
    else onCancel();
  };

  return (
    <input
      ref={inputRef}
      className="tree-rename"
      value={value}
      aria-label={t('tree.renameAria')}
      spellCheck={false}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onDragStart={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
    />
  );
}

export function Tree({ active = true }: { active?: boolean }) {
  const t = useT();
  const data = useApp((state) => state.data);
  const searchQuery = useApp((state) => state.searchQuery);
  const setSearchQuery = useApp((state) => state.setSearchQuery);
  const activeTabId = useApp((state) => state.activeTabId);
  const openRequest = useApp((state) => state.openRequest);
  const createNode = useApp((state) => state.createNode);
  const renameNode = useApp((state) => state.renameNode);
  const deleteNode = useApp((state) => state.deleteNode);
  const moveNode = useApp((state) => state.moveNode);
  const askConfirm = useApp((state) => state.askConfirm);
  const dragNodeId = useApp((state) => state.dragNodeId);
  const setDragNode = useApp((state) => state.setDragNode);
  const setNewWorkspaceOpen = useApp((state) => state.setNewWorkspaceOpen);

  const workspaceId = data?.workspace.id ?? '';
  const tree = data?.tree;
  const hasTree = Boolean(tree);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Track collapsed ids (not expanded ids) so every container is expanded by
  // default, including containers that arrive after the workspace loads.
  const [collapsedByWorkspace, setCollapsedByWorkspace] = useState<
    Record<string, Set<string>>
  >({});
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [movingNode, setMovingNode] = useState<TreeNode | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const lastClickToggle = useRef<{ id: string; open: boolean } | null>(null);

  const collapsed = collapsedByWorkspace[workspaceId] ?? EMPTY_COLLAPSED;

  const query = searchQuery.trim();
  const searchMode = query.length > 0;
  const searchHits = useMemo(
    () => (tree && searchMode ? collectSearchHits(tree, query.toLowerCase()) : []),
    [tree, query, searchMode],
  );
  const collections = useMemo(
    () =>
      (tree ?? []).filter(
        (node): node is CollectionNode => node.type === 'collection',
      ),
    [tree],
  );

  const setNodeOpen = useCallback(
    (id: string, open: boolean) => {
      if (!workspaceId) return;
      setCollapsedByWorkspace((previous) => {
        const base = previous[workspaceId] ?? EMPTY_COLLAPSED;
        const isCollapsed = base.has(id);
        if (open === !isCollapsed) return previous;
        const next = new Set(base);
        if (open) next.delete(id);
        else next.add(id);
        return { ...previous, [workspaceId]: next };
      });
    },
    [workspaceId],
  );

  // Expansion state is component memory, scoped per workspace.
  useEffect(() => {
    setEditing(null);
    setMenu(null);
    setMovingNode(null);
    setDropTargetId(null);
  }, [workspaceId]);

  // Close transient UI when the pane is hidden, but keep collapse state alive.
  useEffect(() => {
    if (active) return;
    setEditing(null);
    setMenu(null);
    setMovingNode(null);
    setDropTargetId(null);
  }, [active]);

  // Reveal the active request when it is opened from a tab, search, history,
  // or the palette. Ancestors are removed from the collapsed set.
  useEffect(() => {
    if (!workspaceId || !activeTabId) return;
    const current = useApp.getState().data;
    if (!current || current.workspace.id !== workspaceId) return;
    const ancestors = findAncestorIds(current.tree, activeTabId);
    if (!ancestors || ancestors.length === 0) return;
    setCollapsedByWorkspace((previous) => {
      const base = previous[workspaceId];
      if (!base || ancestors.every((id) => !base.has(id))) return previous;
      const next = new Set(base);
      for (const id of ancestors) next.delete(id);
      return { ...previous, [workspaceId]: next };
    });
  }, [activeTabId, workspaceId]);

  // Keep the active row visible after expanding and scrolling the list.
  useEffect(() => {
    if (!activeTabId) return;
    const frame = window.requestAnimationFrame(() => {
      const id = window.CSS?.escape ? window.CSS.escape(activeTabId) : activeTabId;
      const row = scrollRef.current?.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
      row?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTabId, workspaceId, searchMode, collapsedByWorkspace, hasTree]);

  const beginCreate = async (
    parentId: string | null,
    type: 'collection' | 'folder' | 'request',
  ) => {
    const node = await createNode(parentId, type);
    if (!node) return;
    if (parentId) setNodeOpen(parentId, true);
    setEditing({ id: node.id, draft: node.name });
  };

  // The sidebar `+` sits next to the tabs; it asks the tree to start a new
  // collection here, where the inline editing state lives.
  const newCollectionSignal = useApp((state) => state.newCollectionSignal);
  const seenCollectionSignal = useRef(newCollectionSignal);
  useEffect(() => {
    if (newCollectionSignal === seenCollectionSignal.current) return;
    seenCollectionSignal.current = newCollectionSignal;
    void beginCreate(null, 'collection');
  }, [newCollectionSignal]);

  const startRename = (node: TreeNode) => {
    setMenu(null);
    setEditing({ id: node.id, draft: node.name });
  };

  const startMove = (node: TreeNode) => {
    setMenu(null);
    setMovingNode(node);
  };

  const commitRename = (id: string, name: string) => {
    setEditing(null);
    void renameNode(id, name);
  };

  const removeNode = async (node: TreeNode) => {
    const isRequest = node.type === 'request';
    const ok = await askConfirm({
      title: isRequest
        ? t('tree.deleteRequestTitle', { name: node.name })
        : t('tree.deleteNodeTitle', {
            name: node.name,
            type: node.type === 'folder' ? t('common.folder') : t('common.collection'),
          }),
      message: isRequest ? t('tree.deleteRequestBody') : t('tree.deleteNodeBody'),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    if (editing?.id === node.id) setEditing(null);
    await deleteNode(node.id);
  };

  const buildMenu = (node: TreeNode): ContextMenuItem[] => {
    if (node.type === 'request') {
      return [
        {
          id: 'rename',
          label: t('tree.rename'),
          icon: <Pencil size={14} />,
          hint: 'F2',
          onSelect: () => startRename(node),
        },
        {
          id: 'move',
          label: t('tree.moveTo'),
          icon: <FolderInput size={14} />,
          onSelect: () => startMove(node),
        },
        {
          id: 'delete',
          label: t('tree.delete'),
          icon: <Trash2 size={14} />,
          danger: true,
          separator: true,
          onSelect: () => void removeNode(node),
        },
      ];
    }
    return [
      {
        id: 'new-request',
        label: t('tree.newRequest'),
        icon: <FilePlus2 size={14} />,
        onSelect: () => void beginCreate(node.id, 'request'),
      },
      {
        id: 'new-folder',
        label: t('tree.newFolder'),
        icon: <FolderPlus size={14} />,
        onSelect: () => void beginCreate(node.id, 'folder'),
      },
      {
        id: 'rename',
        label: t('tree.rename'),
        icon: <Pencil size={14} />,
        hint: 'F2',
        separator: true,
        onSelect: () => startRename(node),
      },
      ...(node.type === 'folder'
        ? [
            {
              id: 'move',
              label: t('tree.moveTo'),
              icon: <FolderInput size={14} />,
              onSelect: () => startMove(node),
            },
          ]
        : []),
      {
        id: 'delete',
        label: t('tree.delete'),
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => void removeNode(node),
      },
    ];
  };

  const openRowMenu = (event: MouseEvent<HTMLElement>, node: TreeNode) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, items: buildMenu(node) });
  };

  const openMoreMenu = (event: MouseEvent<HTMLButtonElement>, node: TreeNode) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({
      x: rect.right - 4,
      y: rect.bottom + 4,
      items: buildMenu(node),
    });
  };

  const focusRelativeRow = (current: HTMLElement, delta: number) => {
    const rows = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>('[data-tree-row]') ?? [],
    );
    const index = rows.indexOf(current);
    if (index < 0) return;
    const next = rows[Math.max(0, Math.min(rows.length - 1, index + delta))];
    next?.focus();
  };

  const handleRowKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    node: TreeNode,
    open = false,
  ) => {
    if (event.target !== event.currentTarget) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRelativeRow(event.currentTarget, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRelativeRow(event.currentTarget, -1);
        break;
      case 'ArrowRight':
        if (node.type !== 'request') {
          event.preventDefault();
          setNodeOpen(node.id, true);
        }
        break;
      case 'ArrowLeft':
        if (node.type !== 'request') {
          event.preventDefault();
          setNodeOpen(node.id, false);
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (node.type === 'request') openRequest(node.id);
        else setNodeOpen(node.id, !open);
        break;
      case 'F2':
        event.preventDefault();
        startRename(node);
        break;
      case 'ContextMenu':
        event.preventDefault();
        {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({
            x: rect.left + 24,
            y: rect.bottom,
            items: buildMenu(node),
          });
        }
        break;
      case 'F10':
        if (event.shiftKey) {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({
            x: rect.left + 24,
            y: rect.bottom,
            items: buildMenu(node),
          });
        }
        break;
      default:
        break;
    }
  };

  const canDropOn = (target: TreeNode): boolean => {
    if (!dragNodeId || !tree || target.type === 'request') return false;
    if (target.id === dragNodeId) return false;
    const dragged = findNode(tree, dragNodeId);
    if (!dragged || dragged.type === 'collection') return false;
    if (dragged.type === 'folder' && isDescendant(tree, dragged.id, target.id)) {
      return false;
    }
    return true;
  };

  const handleDragStart = (event: DragEvent<HTMLDivElement>, node: TreeNode) => {
    if (node.type === 'collection' || editing?.id === node.id) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', node.id);
    setDragNode(node.id);
    setMenu(null);
  };

  const handleDragEnd = () => {
    setDragNode(null);
    setDropTargetId(null);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, node: ContainerNode) => {
    if (!canDropOn(node)) {
      if (dropTargetId) setDropTargetId(null);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (dropTargetId !== node.id) setDropTargetId(node.id);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>, node: ContainerNode) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDropTargetId((current) => (current === node.id ? null : current));
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, node: ContainerNode) => {
    event.preventDefault();
    event.stopPropagation();
    const dragged = dragNodeId ?? event.dataTransfer.getData('text/plain');
    setDropTargetId(null);
    setDragNode(null);
    if (!dragged || !canDropOn(node)) return;
    setNodeOpen(node.id, true);
    void moveNode(dragged, node.id);
  };

  const renderMoreButton = (node: TreeNode) => (
    <button
      type="button"
      className="tree-more"
      aria-label={t('tree.actionsFor', { name: node.name })}
      title={t('tree.moreActions')}
      draggable={false}
      onClick={(event) => openMoreMenu(event, node)}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <MoreHorizontal size={13} />
    </button>
  );

  const renderContainer = (node: ContainerNode, depth: number, colorIndex = 0) => {
    const open = !collapsed.has(node.id);
    const isEditing = editing?.id === node.id;
    const isDropTarget = dropTargetId === node.id && canDropOn(node);
    return (
      <Fragment key={node.id}>
        <div
          className={`tree-row ${node.type} ${
            dragNodeId === node.id ? 'is-dragging' : ''
          } ${isDropTarget ? 'is-drop-target' : ''}`}
          style={{ '--depth': depth } as CSSProperties}
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={open}
          tabIndex={0}
          data-tree-row
          data-node-id={node.id}
          title={node.name}
          draggable={node.type === 'folder' && !isEditing}
          onClick={(event) => {
            // Ignore the second click of a double-click, which starts a rename.
            if (isEditing || event.detail > 1) return;
            lastClickToggle.current = { id: node.id, open };
            setNodeOpen(node.id, !open);
          }}
          onContextMenu={(event) => openRowMenu(event, node)}
          onKeyDown={(event) => handleRowKeyDown(event, node, open)}
          onDragStart={(event) => handleDragStart(event, node)}
          onDragEnd={handleDragEnd}
          onDragOver={(event) => handleDragOver(event, node)}
          onDragLeave={(event) => handleDragLeave(event, node)}
          onDrop={(event) => handleDrop(event, node)}
        >
          <span className="tree-chevron" aria-hidden="true">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
          {node.type === 'collection' ? (
            <Layers
              size={14}
              className={`tree-node-icon tree-collection-icon c${colorIndex % 5}`}
              aria-hidden="true"
            />
          ) : (
            <Folder size={14} className="tree-node-icon tree-folder-icon" aria-hidden="true" />
          )}
          {isEditing ? (
            <InlineNameInput
              initial={editing.draft}
              onCommit={(name) => commitRename(node.id, name)}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <span
              className="tree-name"
              onDoubleClick={(event) => {
                event.stopPropagation();
                const last = lastClickToggle.current;
                if (last?.id === node.id) {
                  setNodeOpen(node.id, last.open);
                  lastClickToggle.current = null;
                }
                startRename(node);
              }}
            >
              {node.name}
            </span>
          )}
          <span className="tree-meta">{countRequests(node)}</span>
          {renderMoreButton(node)}
        </div>
        {open ? (
          node.children.length ? (
            <div className="tree-children" role="group">
              {node.children.map((child) =>
                child.type === 'request'
                  ? renderRequest(child, depth + 1)
                  : renderContainer(child, depth + 1),
              )}
            </div>
          ) : (
            <div
              className="tree-hint"
              style={{ '--depth': depth + 1 } as CSSProperties}
            >
              {t('tree.noRequests')}
            </div>
          )
        ) : null}
      </Fragment>
    );
  };

  const renderRequest = (node: RequestNode, depth: number) => {
    const active = node.id === activeTabId;
    const isEditing = editing?.id === node.id;
    return (
      <div
        key={node.id}
        className={`tree-row request ${active ? 'is-active' : ''} ${
          dragNodeId === node.id ? 'is-dragging' : ''
        }`}
        style={{ '--depth': depth } as CSSProperties}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={active}
        tabIndex={0}
        data-tree-row
        data-node-id={node.id}
        title={node.name}
        draggable={!isEditing}
        onClick={() => {
          if (!isEditing) openRequest(node.id);
        }}
        onContextMenu={(event) => openRowMenu(event, node)}
        onKeyDown={(event) => handleRowKeyDown(event, node)}
        onDragStart={(event) => handleDragStart(event, node)}
        onDragEnd={handleDragEnd}
      >
        <MethodBadge method={node.method} size="xs" className="tree-method" />
        {isEditing ? (
          <InlineNameInput
            initial={editing.draft}
            onCommit={(name) => commitRename(node.id, name)}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <span
            className="tree-name"
            onDoubleClick={(event) => {
              event.stopPropagation();
              startRename(node);
            }}
          >
            {node.name}
          </span>
        )}
        {renderMoreButton(node)}
      </div>
    );
  };

  const renderSearchRow = (hit: SearchHit) => {
    const { request, path } = hit;
    const active = request.id === activeTabId;
    const isEditing = editing?.id === request.id;
    return (
      <div
        key={request.id}
        className={`tree-row request search-row ${active ? 'is-active' : ''}`}
        style={{ '--depth': 0 } as CSSProperties}
        role="treeitem"
        aria-level={1}
        aria-selected={active}
        tabIndex={0}
        data-tree-row
        data-node-id={request.id}
        title={path.length ? `${request.name} — ${path.join(' / ')}` : request.name}
        onClick={() => {
          if (!isEditing) openRequest(request.id);
        }}
        onContextMenu={(event) => openRowMenu(event, request)}
        onKeyDown={(event) => handleRowKeyDown(event, request)}
      >
        <MethodBadge method={request.method} size="xs" className="tree-method" />
        <span className="tree-search-main">
          {isEditing ? (
            <InlineNameInput
              initial={editing.draft}
              onCommit={(name) => commitRename(request.id, name)}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <span
              className="tree-name"
              onDoubleClick={(event) => {
                event.stopPropagation();
                startRename(request);
              }}
            >
              {request.name}
            </span>
          )}
          {path.length ? <span className="tree-path">{path.join(' / ')}</span> : null}
        </span>
        {renderMoreButton(request)}
      </div>
    );
  };

  if (!data) {
    return (
      <EmptyState
        icon={<Inbox size={19} />}
        title={t('tree.empty.noWorkspace')}
        description={t('tree.empty.noWorkspaceDesc')}
        action={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setNewWorkspaceOpen(true)}
          >
            {t('tree.empty.newWorkspace')}
          </button>
        }
      />
    );
  }

  if (searchMode && searchHits.length === 0) {
    return (
      <EmptyState
        icon={<Search size={18} />}
        title={t('tree.empty.noMatches')}
        description={t('tree.empty.noMatchesDesc', { query })}
        action={
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setSearchQuery('')}
          >
            {t('tree.empty.clearSearch')}
          </button>
        }
      />
    );
  }

  if (!searchMode && collections.length === 0) {
    return (
      <EmptyState
        icon={<FolderPlus size={19} />}
        title={t('tree.empty.noCollections')}
        description={t('tree.empty.noCollectionsDesc')}
        action={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void beginCreate(null, 'collection')}
          >
            {t('tree.empty.newCollection')}
          </button>
        }
      />
    );
  }

  return (
    <>
      <div className="tree-scroll" ref={scrollRef}>
        {searchMode ? (
          <div className="tree" role="tree" aria-label={t('tree.searchResults')}>
            <div className="tree-label">
              <span>{t('tree.results')}</span>
              <span className="tree-count">{searchHits.length}</span>
            </div>
            {searchHits.map(renderSearchRow)}
          </div>
        ) : (
          <div className="tree" role="tree" aria-label={t('tree.collections')}>
            {collections.map((node, index) => renderContainer(node, 0, index))}
          </div>
        )}
      </div>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      {movingNode ? (
        <MoveDialog node={movingNode} onClose={() => setMovingNode(null)} />
      ) : null}
    </>
  );
}