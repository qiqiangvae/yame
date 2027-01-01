import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  ChevronRight,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  Folder,
  FolderInput,
  FolderPlus,
  Inbox,
  History,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Workflow,
} from 'lucide-react';
import { useApp } from '../../store';
import {
  findContainer,
  findFlow,
  findNode,
  findParentId,
  isContainer,
  isDescendant,
  resolveHiddenCases,
  rootFolders,
  type HiddenCaseState,
} from '../../lib/tree';
import { countFlowsByFolder, latestRunForScope, pruneToCases } from '../../lib/testMode';
import type { FlowNode, FolderNode, RequestNode, TreeNode } from '../../types';
import { EmptyState, MethodBadge } from '../ui';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from './ContextMenu';
import { MoveDialog } from './MoveDialog';
import { useExitPresence } from '../../hooks/useExitPresence';
import { motionMs } from '../../lib/motion';
import { useT } from '../../i18n';

/** Matches `--dur-fast`, the length of the tree-children track transition. */
const TREE_GROUP_MS = 150;

/**
 * A container's children stay in the tree for the length of the collapse, so
 * the 0fr → 1fr track transition has rows to clip; they mount on the first
 * expand and are dropped again once the fold is finished (a closed subtree
 * costs nothing).
 */
function useTreeGroupRows(open: boolean, hasRows: boolean): boolean {
  const [render, setRender] = useState(open && hasRows);
  useEffect(() => {
    if (open) {
      if (hasRows) setRender(true);
      return;
    }
    if (!render) return;
    const ms = motionMs(TREE_GROUP_MS);
    if (ms <= 0) {
      setRender(false);
      return;
    }
    const timer = window.setTimeout(() => setRender(false), ms);
    return () => window.clearTimeout(timer);
  }, [open, hasRows, render]);
  return open ? render || hasRows : render;
}

function TreeGroup({
  open,
  hasRows,
  children,
}: {
  open: boolean;
  hasRows: boolean;
  children: ReactNode;
}) {
  const render = useTreeGroupRows(open, hasRows);
  return (
    <div
      className={`tree-children ${open ? 'is-open' : ''}`}
      role="group"
      inert={open ? undefined : true}
    >
      {render ? <div className="tree-children-inner">{children}</div> : null}
    </div>
  );
}

type ContainerNode = FolderNode;

interface SearchHit {
  node: RequestNode | FlowNode;
  path: string[];
}

/** A pinned node with the folder trail it lives in, for the row breadcrumb. */
type PinnedHit = SearchHit;

interface EditingState {
  id: string;
  draft: string;
}

type DropPosition = 'before' | 'after' | 'inside';

interface DropTarget {
  id: string;
  position: DropPosition;
}

interface DropPlan extends DropTarget {
  draggedId: string;
  parentId: string | null;
  index: number;
  openId?: string;
}

const EMPTY_IDS: string[] = [];

function findAncestorIds(
  tree: TreeNode[],
  targetId: string,
  trail: string[] = [],
): string[] | null {
  for (const node of tree) {
    if (node.id === targetId) return trail;
    if (isContainer(node)) {
      const found = findAncestorIds(node.children, targetId, [...trail, node.id]);
      if (found) return found;
    }
  }
  return null;
}

/** Flat search results for requests and flows, with a path breadcrumb. */
function collectSearchHits(tree: TreeNode[], needle: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const visit = (nodes: TreeNode[], trail: string[], ancestorMatched: boolean) => {
    for (const node of nodes) {
      if (node.type === 'request' || node.type === 'flow') {
        const selfMatched =
          node.name.toLowerCase().includes(needle) ||
          (node.type === 'request' && node.url.toLowerCase().includes(needle));
        if (selfMatched || ancestorMatched) hits.push({ node, path: trail });
      } else if (isContainer(node)) {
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

/**
 * Pinned nodes in the order they were pinned. Ids that no longer resolve — a
 * deleted request, a folder that somehow got pinned — are dropped silently;
 * the config keeps them until the next toggle rewrites the list.
 */
function collectPinnedHits(tree: TreeNode[], ids: string[]): PinnedHit[] {
  if (ids.length === 0) return [];
  const found = new Map<string, PinnedHit>();
  const visit = (nodes: TreeNode[], trail: string[]) => {
    for (const node of nodes) {
      if (node.type === 'request' || node.type === 'flow') {
        found.set(node.id, { node, path: trail });
      } else if (isContainer(node)) {
        visit(node.children, [...trail, node.name]);
      }
    }
  };
  visit(tree, []);
  const hits: PinnedHit[] = [];
  for (const id of ids) {
    const hit = found.get(id);
    if (hit) hits.push(hit);
  }
  return hits;
}

/** Request totals per container, computed once per tree instead of per row. */
function collectRequestCounts(tree: TreeNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (nodes: TreeNode[]): number => {
    let total = 0;
    for (const node of nodes) {
      if (node.type === 'request') {
        total += 1;
        continue;
      }
      if (node.type === 'flow') continue;
      const children = visit(node.children);
      counts.set(node.id, children);
      total += children;
    }
    return total;
  };
  visit(tree);
  return counts;
}

/** Flow totals per container at any depth, for the batch-run menu items. */
function collectFlowCounts(tree: TreeNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (nodes: TreeNode[]): number => {
    let total = 0;
    for (const node of nodes) {
      if (node.type === 'flow') {
        total += 1;
        continue;
      }
      if (!isContainer(node)) continue;
      const children = visit(node.children);
      counts.set(node.id, children);
      total += children;
    }
    return total;
  };
  visit(tree);
  return counts;
}

function siblingsOf(tree: TreeNode[], parentId: string | null): TreeNode[] {
  if (!parentId) return tree;
  const parent = findNode(tree, parentId);
  return parent && isContainer(parent) ? parent.children : [];
}

/**
 * Any node can nest in a container except the dragged folder itself and the
 * folders below it, which would make a cycle.
 */
function canDropInside(tree: TreeNode[], dragged: TreeNode, target: TreeNode): boolean {
  if (!isContainer(target)) return false;
  if (target.id === dragged.id) return false;
  return !(dragged.type === 'folder' && isDescendant(tree, dragged.id, target.id));
}

function siblingIndex(
  tree: TreeNode[],
  parentId: string | null,
  target: TreeNode,
  position: DropPosition,
  dragged: TreeNode,
): number | null {
  const siblings = siblingsOf(tree, parentId);
  const targetIndex = siblings.findIndex((node) => node.id === target.id);
  if (targetIndex < 0) return null;
  let index = position === 'after' ? targetIndex + 1 : targetIndex;
  // The scanned list still holds the dragged node when it stays in this parent.
  const draggedIndex = siblings.findIndex((node) => node.id === dragged.id);
  if (draggedIndex >= 0 && draggedIndex < index) index -= 1;
  return index;
}

function planDrop(
  tree: TreeNode[],
  dragged: TreeNode,
  target: TreeNode,
  position: DropPosition,
): DropPlan | null {
  if (target.id === dragged.id) return null;
  if (position === 'inside') {
    if (!canDropInside(tree, dragged, target) || !isContainer(target)) return null;
    let index = target.children.length;
    const draggedIndex = target.children.findIndex((node) => node.id === dragged.id);
    if (draggedIndex >= 0 && draggedIndex < index) index -= 1;
    return {
      draggedId: dragged.id,
      id: target.id,
      position,
      parentId: target.id,
      index,
      openId: target.id,
    };
  }
  const parentId = findParentId(tree, target.id);
  if (
    dragged.type === 'folder' &&
    (parentId === dragged.id ||
      (parentId !== null && isDescendant(tree, dragged.id, parentId)))
  ) {
    return null;
  }
  const index = siblingIndex(tree, parentId, target, position, dragged);
  return index == null
    ? null
    : { draggedId: dragged.id, id: target.id, position, parentId, index };
}

function dropPositionFor(
  event: DragEvent<HTMLDivElement>,
  tree: TreeNode[],
  dragged: TreeNode,
  target: TreeNode,
): DropPosition {
  const rect = event.currentTarget.getBoundingClientRect();
  const ratio = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;
  if (canDropInside(tree, dragged, target)) {
    if (ratio < 0.3) return 'before';
    if (ratio > 0.7) return 'after';
    return 'inside';
  }
  return ratio < 0.5 ? 'before' : 'after';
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

interface TreeCallbacks {
  openRequest: (id: string) => void;
  toggleNode: (id: string, open: boolean) => void;
  showHiddenCases: (folderId: string) => void;
  startRename: (node: TreeNode) => void;
  commitRename: (id: string, name: string) => void;
  cancelRename: () => void;
  openRowMenu: (event: MouseEvent<HTMLElement>, node: TreeNode) => void;
  openMoreMenu: (event: MouseEvent<HTMLButtonElement>, node: TreeNode) => void;
  rowKeyDown: (
    event: KeyboardEvent<HTMLDivElement>,
    node: TreeNode,
    open?: boolean,
  ) => void;
  dragStart: (event: DragEvent<HTMLDivElement>, node: TreeNode) => void;
  dragEnd: () => void;
  dragOver: (event: DragEvent<HTMLDivElement>, node: TreeNode) => void;
  drop: (event: DragEvent<HTMLDivElement>) => void;
  containerClick: (
    event: MouseEvent<HTMLDivElement>,
    node: ContainerNode,
    open: boolean,
  ) => void;
  containerNameDoubleClick: (
    event: MouseEvent<HTMLSpanElement>,
    node: ContainerNode,
  ) => void;
}

interface TreeContextValue {
  callbacks: TreeCallbacks;
  /** The single row allowed to sit in the tab order (roving tabindex). */
  rovingTarget: string | null;
  /**
   * True while the pinned block is on screen. A pinned node then has two rows,
   * and only the top one holds the tab stop.
   */
  pinnedVisible: boolean;
  setRoving: (id: string) => void;
  activeTabId: string | null;
  editing: EditingState | null;
  dragNodeId: string | null;
  dropTarget: DropTarget | null;
  expanded: Set<string>;
  counts: Map<string, number>;
  hidden: HiddenCaseState;
  pinned: Set<string>;
  /** Test mode: rows are cases, so requests are gone and drag is off. */
  testMode: boolean;
  scopeId: string | null;
}

function MoreButton({
  node,
  onMore,
}: {
  node: TreeNode;
  onMore: TreeCallbacks['openMoreMenu'];
}) {
  const t = useT();
  return (
    <button
      type="button"
      className="tree-more"
      aria-label={t('tree.actionsFor', { name: node.name })}
      title={t('tree.moreActions')}
      draggable={false}
      onClick={(event) => onMore(event, node)}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <MoreHorizontal size={13} />
    </button>
  );
}

interface ContainerRowProps {
  node: ContainerNode;
  depth: number;
  ctx: TreeContextValue;
}

const ContainerRow = memo(function ContainerRow({
  node,
  depth,
  ctx,
}: ContainerRowProps) {
  const t = useT();
  const open = ctx.expanded.has(node.id);
  const isEditing = ctx.editing?.id === node.id;
  const drop =
    ctx.dropTarget?.id === node.id ? ctx.dropTarget.position : null;
  const hiddenCount = ctx.hidden.hiddenCounts.get(node.id) ?? 0;
  const hideRequests = ctx.hidden.effectiveFolders.has(node.id);
  const hiddenDirect = hideRequests
    ? node.children.filter((child) => child.type === 'request').length
    : 0;
  const visibleChildren = hideRequests
    ? node.children.filter((child) => child.type !== 'request')
    : node.children;
  const testMode = ctx.testMode;
  const flowCount = ctx.counts.get(node.id) ?? 0;
  return (
    <Fragment>
      <div
        className={`tree-row ${node.type} ${
          ctx.dragNodeId === node.id ? 'is-dragging' : ''
        } ${drop === 'inside' ? 'is-drop-target' : ''} ${
          drop === 'before' ? 'is-drop-before' : ''
        } ${drop === 'after' ? 'is-drop-after' : ''} ${
          testMode && ctx.scopeId === node.id ? 'is-scope' : ''
        }`}
        style={{ '--depth': depth } as CSSProperties}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={open}
        tabIndex={node.id === ctx.rovingTarget ? 0 : -1}
        onFocus={() => ctx.setRoving(node.id)}
        data-tree-row
        data-node-id={node.id}
        title={node.name}
        draggable={!isEditing && !testMode}
        onClick={(event) => ctx.callbacks.containerClick(event, node, open)}
        onContextMenu={(event) => ctx.callbacks.openRowMenu(event, node)}
        onKeyDown={(event) => ctx.callbacks.rowKeyDown(event, node, open)}
        onDragStart={testMode ? undefined : (event) => ctx.callbacks.dragStart(event, node)}
        onDragEnd={testMode ? undefined : ctx.callbacks.dragEnd}
        onDragOver={testMode ? undefined : (event) => ctx.callbacks.dragOver(event, node)}
        onDrop={testMode ? undefined : ctx.callbacks.drop}
      >
        <span className="tree-chevron" aria-hidden="true">
          {/* One icon rotating into place: it also turns *while* the children slide. */}
          <ChevronRight size={12} />
        </span>
        <Folder size={14} className="tree-node-icon tree-folder-icon" aria-hidden="true" />
        {isEditing ? (
          <InlineNameInput
            initial={ctx.editing?.draft ?? node.name}
            onCommit={(name) => ctx.callbacks.commitRename(node.id, name)}
            onCancel={ctx.callbacks.cancelRename}
          />
        ) : (
          <span
            className="tree-name"
            onDoubleClick={(event) => ctx.callbacks.containerNameDoubleClick(event, node)}
          >
            {node.name}
          </span>
        )}
        {testMode ? (
          flowCount ? (
            <span
              className="tree-meta tree-case-count"
              title={t('testMode.folderCases', { count: flowCount })}
            >
              {flowCount}
            </span>
          ) : null
        ) : hideRequests ? null : (
          <span className="tree-meta">{ctx.counts.get(node.id) ?? 0}</span>
        )}
        {!testMode && hiddenCount > 0 ? (
          <span
            className="tree-hidden-badge"
            role="img"
            title={t('tree.hiddenCasesCount', { count: hiddenCount })}
            aria-label={t('tree.hiddenCasesCount', { count: hiddenCount })}
          >
            <EyeOff size={11} aria-hidden="true" />
          </span>
        ) : null}
        <MoreButton node={node} onMore={ctx.callbacks.openMoreMenu} />
      </div>
      <TreeGroup
        open={open}
        hasRows={visibleChildren.length > 0 || (!testMode && hiddenDirect > 0)}
      >
        {visibleChildren.length || (!testMode && hiddenDirect > 0) ? (
          <>
            {visibleChildren.map((child) =>
              child.type === 'request' ? (
                <RequestRow key={child.id} node={child} depth={depth + 1} ctx={ctx} />
              ) : child.type === 'flow' ? (
                <FlowRow key={child.id} node={child} depth={depth + 1} ctx={ctx} />
              ) : (
                <ContainerRow key={child.id} node={child} depth={depth + 1} ctx={ctx} />
              ),
            )}
            {!testMode && hiddenDirect > 0 ? (
              <div
                className="tree-hidden-hint"
                style={{ '--depth': depth + 1 } as CSSProperties}
              >
                <button
                  type="button"
                  className="tree-hidden-eye"
                  title={t('tree.showHiddenCases')}
                  aria-label={t('tree.showHiddenCases')}
                  onClick={(event) => {
                    event.stopPropagation();
                    ctx.callbacks.showHiddenCases(node.id);
                  }}
                >
                  <EyeOff size={11} aria-hidden="true" />
                </button>
                <span>{t('tree.hiddenCasesCount', { count: hiddenDirect })}</span>
              </div>
            ) : null}
          </>
        ) : (
          <div
            className="tree-hint"
            style={{ '--depth': depth + 1 } as CSSProperties}
          >
            {t('tree.noRequests')}
          </div>
        )}
      </TreeGroup>
    </Fragment>
  );
});

interface RequestRowProps {
  node: RequestNode;
  depth: number;
  ctx: TreeContextValue;
}

const RequestRow = memo(function RequestRow({ node, depth, ctx }: RequestRowProps) {
  const t = useT();
  const active = node.id === ctx.activeTabId;
  const isEditing = ctx.editing?.id === node.id;
  const drop =
    ctx.dropTarget?.id === node.id ? ctx.dropTarget.position : null;
  return (
    <div
      className={`tree-row request ${active ? 'is-active' : ''} ${
        ctx.dragNodeId === node.id ? 'is-dragging' : ''
      } ${drop === 'before' ? 'is-drop-before' : ''} ${
        drop === 'after' ? 'is-drop-after' : ''
      }`}
      style={{ '--depth': depth } as CSSProperties}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={active}
      tabIndex={
        node.id === ctx.rovingTarget && !(ctx.pinnedVisible && ctx.pinned.has(node.id))
          ? 0
          : -1
      }
      onFocus={() => ctx.setRoving(node.id)}
      data-tree-row
      data-node-id={node.id}
      title={node.name}
      draggable={!isEditing}
      onClick={() => {
        if (!isEditing) ctx.callbacks.openRequest(node.id);
      }}
      onContextMenu={(event) => ctx.callbacks.openRowMenu(event, node)}
      onKeyDown={(event) => ctx.callbacks.rowKeyDown(event, node)}
      onDragStart={(event) => ctx.callbacks.dragStart(event, node)}
      onDragEnd={ctx.callbacks.dragEnd}
      onDragOver={(event) => ctx.callbacks.dragOver(event, node)}
      onDrop={ctx.callbacks.drop}
    >
      <MethodBadge method={node.method} size="xs" className="tree-method" />
      {isEditing ? (
        <InlineNameInput
          initial={ctx.editing?.draft ?? node.name}
          onCommit={(name) => ctx.callbacks.commitRename(node.id, name)}
          onCancel={ctx.callbacks.cancelRename}
        />
      ) : (
        <span
          className="tree-name"
          onDoubleClick={(event) => {
            event.stopPropagation();
            ctx.callbacks.startRename(node);
          }}
        >
          {node.name}
        </span>
      )}
      {ctx.pinned.has(node.id) ? (
        <span
          className="tree-pin-mark"
          role="img"
          aria-label={t('tree.pinnedBadge')}
          title={t('tree.pinnedBadge')}
        >
          <Star size={11} fill="currentColor" />
        </span>
      ) : null}
      <MoreButton node={node} onMore={ctx.callbacks.openMoreMenu} />
    </div>
  );
});

interface FlowRowProps {
  node: FlowNode;
  depth: number;
  ctx: TreeContextValue;
}

const FlowRow = memo(function FlowRow({ node, depth, ctx }: FlowRowProps) {
  const t = useT();
  const active = node.id === ctx.activeTabId;
  const isEditing = ctx.editing?.id === node.id;
  const drop =
    ctx.dropTarget?.id === node.id ? ctx.dropTarget.position : null;
  return (
    <div
      className={`tree-row flow ${active ? 'is-active' : ''} ${
        ctx.dragNodeId === node.id ? 'is-dragging' : ''
      } ${drop === 'before' ? 'is-drop-before' : ''} ${
        drop === 'after' ? 'is-drop-after' : ''
      }`}
      style={{ '--depth': depth } as CSSProperties}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={active}
      tabIndex={
        node.id === ctx.rovingTarget && !(ctx.pinnedVisible && ctx.pinned.has(node.id))
          ? 0
          : -1
      }
      onFocus={() => ctx.setRoving(node.id)}
      data-tree-row
      data-node-id={node.id}
      title={node.name}
      draggable={!isEditing && !ctx.testMode}
      onClick={() => {
        if (!isEditing) ctx.callbacks.openRequest(node.id);
      }}
      onContextMenu={(event) => ctx.callbacks.openRowMenu(event, node)}
      onKeyDown={(event) => ctx.callbacks.rowKeyDown(event, node)}
      onDragStart={
        ctx.testMode ? undefined : (event) => ctx.callbacks.dragStart(event, node)
      }
      onDragEnd={ctx.testMode ? undefined : ctx.callbacks.dragEnd}
      onDragOver={ctx.testMode ? undefined : (event) => ctx.callbacks.dragOver(event, node)}
      onDrop={ctx.testMode ? undefined : ctx.callbacks.drop}
    >
      <Workflow size={13} className="tree-node-icon tree-flow-icon" aria-hidden="true" />
      {isEditing ? (
        <InlineNameInput
          initial={ctx.editing?.draft ?? node.name}
          onCommit={(name) => ctx.callbacks.commitRename(node.id, name)}
          onCancel={ctx.callbacks.cancelRename}
        />
      ) : (
        <span
          className="tree-name"
          onDoubleClick={(event) => {
            event.stopPropagation();
            ctx.callbacks.startRename(node);
          }}
        >
          {node.name}
        </span>
      )}
      {ctx.pinned.has(node.id) ? (
        <span
          className="tree-pin-mark"
          role="img"
          aria-label={t('tree.pinnedBadge')}
          title={t('tree.pinnedBadge')}
        >
          <Star size={11} fill="currentColor" />
        </span>
      ) : null}
      <MoreButton node={node} onMore={ctx.callbacks.openMoreMenu} />
    </div>
  );
});

/**
 * The pinned block: a flat shortcut list above the folders. It is read-only —
 * rows open, unpin and show their menu, but there is no drop target, no
 * inline rename and no creating into it.
 */
function PinnedBlock({
  hits,
  collapsed,
  ctx,
  onToggleCollapsed,
}: {
  hits: PinnedHit[];
  collapsed: boolean;
  ctx: TreeContextValue;
  onToggleCollapsed: () => void;
}) {
  const t = useT();
  const togglePinnedNode = useApp((state) => state.togglePinnedNode);
  if (hits.length === 0) return null;
  return (
    <div className="pinned-block">
      <button
        type="button"
        className="pinned-head"
        aria-expanded={!collapsed}
        onClick={onToggleCollapsed}
      >
        <span className="pinned-chev" aria-hidden="true">
          <ChevronRight size={11} />
        </span>
        <span>{t('tree.pinned')}</span>
        <span className="tree-count count-quiet">{hits.length}</span>
      </button>
      {collapsed ? null : (
        <div className="pinned-list">
          {hits.map(({ node, path }) => {
            const active = node.id === ctx.activeTabId;
            const trail = path.join(' / ');
            // Only the innermost folder fits next to the name; the full trail
            // stays in the tooltip.
            const breadcrumb = path[path.length - 1] ?? '';
            return (
              <div
                key={node.id}
                className={`tree-row pinned-row ${node.type} ${active ? 'is-active' : ''}`}
                style={{ '--depth': 0 } as CSSProperties}
                role="treeitem"
                aria-level={1}
                aria-selected={active}
                tabIndex={node.id === ctx.rovingTarget ? 0 : -1}
                onFocus={() => ctx.setRoving(node.id)}
                data-tree-row
                data-node-id={node.id}
                title={trail ? `${node.name} — ${trail}` : node.name}
                onClick={() => ctx.callbacks.openRequest(node.id)}
                onContextMenu={(event) => ctx.callbacks.openRowMenu(event, node)}
                onKeyDown={(event) => ctx.callbacks.rowKeyDown(event, node)}
              >
                {node.type === 'flow' ? (
                  <span className="tree-search-flow" aria-hidden="true">
                    <Workflow size={13} className="tree-node-icon tree-flow-icon" />
                  </span>
                ) : (
                  <MethodBadge method={node.method} size="xs" className="tree-method" />
                )}
                <span className="tree-name">{node.name}</span>
                {breadcrumb ? <span className="tree-path">{breadcrumb}</span> : null}
                <button
                  type="button"
                  className="pinned-unpin"
                  title={t('tree.unpin')}
                  aria-label={t('tree.unpinFor', { name: node.name })}
                  onClick={(event) => {
                    event.stopPropagation();
                    togglePinnedNode(node.id);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <Star size={12} fill="currentColor" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface SearchRowProps {
  hit: SearchHit;
  ctx: TreeContextValue;
}

const SearchRow = memo(function SearchRow({ hit, ctx }: SearchRowProps) {
  const { node, path } = hit;
  const active = node.id === ctx.activeTabId;
  const isEditing = ctx.editing?.id === node.id;
  const isFlow = node.type === 'flow';
  return (
    <div
      className={`tree-row ${node.type} search-row ${active ? 'is-active' : ''}`}
      style={{ '--depth': 0 } as CSSProperties}
      role="treeitem"
      aria-level={1}
      aria-selected={active}
      tabIndex={
        node.id === ctx.rovingTarget && !(ctx.pinnedVisible && ctx.pinned.has(node.id))
          ? 0
          : -1
      }
      onFocus={() => ctx.setRoving(node.id)}
      data-tree-row
      data-node-id={node.id}
      title={path.length ? `${node.name} — ${path.join(' / ')}` : node.name}
      onClick={() => {
        if (!isEditing) ctx.callbacks.openRequest(node.id);
      }}
      onContextMenu={(event) => ctx.callbacks.openRowMenu(event, node)}
      onKeyDown={(event) => ctx.callbacks.rowKeyDown(event, node)}
    >
      {isFlow ? (
        <span className="tree-search-flow" aria-hidden="true">
          <Workflow size={13} className="tree-node-icon tree-flow-icon" />
        </span>
      ) : (
        <MethodBadge method={node.method} size="xs" className="tree-method" />
      )}
      <span className="tree-search-main">
        {isEditing ? (
          <InlineNameInput
            initial={ctx.editing?.draft ?? node.name}
            onCommit={(name) => ctx.callbacks.commitRename(node.id, name)}
            onCancel={ctx.callbacks.cancelRename}
          />
        ) : (
          <span
            className="tree-name"
            onDoubleClick={(event) => {
              event.stopPropagation();
              ctx.callbacks.startRename(node);
            }}
          >
            {node.name}
          </span>
        )}
        {path.length ? <span className="tree-path">{path.join(' / ')}</span> : null}
      </span>
      <MoreButton node={node} onMore={ctx.callbacks.openMoreMenu} />
    </div>
  );
});

export function Tree({ active = true }: { active?: boolean }) {
  const t = useT();
  const openVersionPanel = useApp((state) => state.openVersionPanel);
  const tree = useApp((state) => state.data?.tree);
  const workspaceId = useApp((state) => state.data?.workspace.id ?? '');
  const searchQuery = useApp((state) => state.searchQuery);
  const setSearchQuery = useApp((state) => state.setSearchQuery);
  const activeTabId = useApp((state) => state.activeTabId);
  const openRequest = useApp((state) => state.openRequest);
  const createNode = useApp((state) => state.createNode);
  const openCurlPaste = useApp((state) => state.openCurlPaste);
  const renameNode = useApp((state) => state.renameNode);
  const deleteNode = useApp((state) => state.deleteNode);
  const moveNode = useApp((state) => state.moveNode);
  const duplicateNode = useApp((state) => state.duplicateNode);
  const askConfirm = useApp((state) => state.askConfirm);
  const runFolderFlows = useApp((state) => state.runFolderFlows);
  const runFlow = useApp((state) => state.runFlow);
  const testRuns = useApp((state) => state.testRuns);
  const batchRunning = useApp((state) => state.batchRun?.status === 'running');
  const dragNodeId = useApp((state) => state.dragNodeId);
  const setDragNode = useApp((state) => state.setDragNode);
  const setNewWorkspaceOpen = useApp((state) => state.setNewWorkspaceOpen);
  const treeExpanded = useApp((state) => state.config.ui.treeExpanded);
  const hiddenCaseFolderIds = useApp((state) => state.config.ui.hiddenCaseFolderIds);
  const pinnedNodeIds = useApp((state) => state.config.ui.pinnedNodeIds);
  const pinnedCollapsed = useApp((state) => state.config.ui.pinnedCollapsed);
  const togglePinnedNode = useApp((state) => state.togglePinnedNode);
  const setPinnedCollapsed = useApp((state) => state.setPinnedCollapsed);
  const patchConfig = useApp((state) => state.patchConfig);
  const testMode = useApp((state) => state.mode === 'test');
  const testScopeId = useApp((state) => state.testScopeId);
  const setTestScope = useApp((state) => state.setTestScope);
  const openTestCase = useApp((state) => state.openTestCase);

  const hasTree = Boolean(tree);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [editing, setEditing] = useState<EditingState | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [movingNode, setMovingNode] = useState<TreeNode | null>(null);
  // Roving tabindex: Tab enters the tree once, arrows move between rows.
  const [rovingId, setRovingId] = useState<string | null>(null);
  // Rows that mount after the tree's first paint fade in (see `.tree.is-live`
  // in sidebar.css). The flag is set a frame late so an initial render — a
  // workspace switch, a reload — does not fade the whole tree.
  const [liveRows, setLiveRows] = useState(false);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setLiveRows(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Clearing `movingNode` closes the dialog; the last node (and the mount
  // itself) is kept around for the length of Modal's exit animation.
  const movePresence = useExitPresence(movingNode !== null);
  const movingNodeShown = useRef<TreeNode | null>(null);
  if (movingNode) movingNodeShown.current = movingNode;
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const lastClickToggle = useRef<{ id: string; open: boolean } | null>(null);

// Containers start collapsed; only ids the user has opened are persisted.
  const expandedIds = treeExpanded?.[workspaceId] ?? EMPTY_IDS;
  const expanded = useMemo(() => new Set(expandedIds), [expandedIds]);

  // Event handlers read live state through refs so their identities stay
  // stable; that is what lets memoized rows skip work on every keystroke.
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const testModeRef = useRef(testMode);
  testModeRef.current = testMode;
  const dragNodeRef = useRef(dragNodeId);
  dragNodeRef.current = dragNodeId;
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const dropPlanRef = useRef<DropPlan | null>(null);

  // Test mode renders the same tree with requests pruned and folders without
  // flows dropped; everything else (order, expansion, keys) is untouched.
  const rows = useMemo(
    () => (testMode ? pruneToCases(tree ?? []) : (tree ?? [])),
    [testMode, tree],
  );
  // The scope the run view is showing, read without duplicating its fallback
  // chain: an explicit id wins, then the active tab's folder.
  const scopeId = useMemo(() => {
    if (!testMode || !tree) return null;
    if (testScopeId && findContainer(tree, testScopeId)) return testScopeId;
    if (activeTabId && findFlow(tree, activeTabId)) {
      return findParentId(tree, activeTabId);
    }
    return null;
  }, [activeTabId, testMode, testScopeId, tree]);

  const query = searchQuery.trim();
  const searchMode = query.length > 0;
  // A filter change or workspace switch can hide the row that held the tab
  // stop, so start over from the selected request (or the first row).
  useEffect(() => {
    setRovingId(null);
  }, [workspaceId, query]);
  const searchHits = useMemo(
    () => (searchMode ? collectSearchHits(rows, query.toLowerCase()) : []),
    [rows, query, searchMode],
  );
  const countsRef = useRef<Map<string, number>>(new Map());
  const counts = useMemo(() => {
    const next = collectRequestCounts(tree ?? []);
    const previous = countsRef.current;
    let unchanged = previous.size === next.size;
    if (unchanged) {
      for (const [id, count] of next) {
        if (previous.get(id) !== count) {
          unchanged = false;
          break;
        }
      }
    }
    if (!unchanged) countsRef.current = next;
    return countsRef.current;
  }, [tree]);

  const flowCounts = useMemo(() => collectFlowCounts(tree ?? []), [tree]);
  const caseCounts = useMemo(
    () => (testMode ? countFlowsByFolder(rows) : flowCounts),
    [flowCounts, rows, testMode],
  );

  const pinnedFlaggedIds = pinnedNodeIds?.[workspaceId] ?? EMPTY_IDS;
  const pinnedSet = useMemo(() => new Set(pinnedFlaggedIds), [pinnedFlaggedIds]);
  const pinnedHits = useMemo(
    () => collectPinnedHits(tree ?? [], pinnedFlaggedIds),
    [tree, pinnedFlaggedIds],
  );

  const hiddenFlaggedIds = hiddenCaseFolderIds?.[workspaceId] ?? EMPTY_IDS;
  const hidden = useMemo(
    () => resolveHiddenCases(tree ?? [], new Set(hiddenFlaggedIds)),
    [tree, hiddenFlaggedIds],
  );

  const setFolderHidden = useCallback(
    (folderId: string, hide: boolean) => {
      if (!workspaceId) return;
      const current = useApp.getState();
      const flagged =
        current.config.ui.hiddenCaseFolderIds?.[workspaceId] ?? EMPTY_IDS;
      const path = new Set([
        ...(findAncestorIds(current.data?.tree ?? [], folderId) ?? []),
        folderId,
      ]);
      let next: string[];
      if (hide) {
        if (flagged.includes(folderId)) return;
        next = [...flagged, folderId];
      } else {
        // Showing a nested folder also clears any hidden ancestor hiding it.
        next = flagged.filter((id) => !path.has(id));
        if (next.length === flagged.length) return;
      }
      patchConfig({ ui: { hiddenCaseFolderIds: { [workspaceId]: next } } });
    },
    [workspaceId, patchConfig],
  );

  const showHiddenCases = useCallback(
    (folderId: string) => setFolderHidden(folderId, false),
    [setFolderHidden],
  );

  const setNodeOpen = useCallback(
    (id: string, open: boolean) => {
      if (!workspaceId) return;
      const current =
        useApp.getState().config.ui.treeExpanded?.[workspaceId] ?? EMPTY_IDS;
      if (open === current.includes(id)) return;
      const next = open ? [...current, id] : current.filter((item) => item !== id);
      patchConfig({ ui: { treeExpanded: { [workspaceId]: next } } });
    },
    [workspaceId, patchConfig],
  );

  // Persisted expansion state is per workspace; only transient UI resets.
  useEffect(() => {
    setEditing(null);
    setMenu(null);
    setMovingNode(null);
    setDropTarget(null);
  }, [workspaceId]);

  // Close transient UI when the pane is hidden, but keep expansion state alive.
  useEffect(() => {
    if (active) return;
    setEditing(null);
    setMenu(null);
    setMovingNode(null);
    setDropTarget(null);
  }, [active]);

  // Reveal the active request when it is opened from a tab, search, history,
  // or the palette. The initial load keeps the saved (default collapsed) state.
  const revealReady = useRef<string | null>(null);
  useEffect(() => {
    if (!workspaceId) return;
    if (revealReady.current !== workspaceId) {
      revealReady.current = workspaceId;
      return;
    }
    if (!activeTabId) return;
    const current = useApp.getState();
    const data = current.data;
    if (!data || data.workspace.id !== workspaceId) return;
    const ancestors = findAncestorIds(data.tree, activeTabId);
    if (!ancestors || ancestors.length === 0) return;
    const open = current.config.ui.treeExpanded?.[workspaceId] ?? EMPTY_IDS;
    if (ancestors.every((id) => open.includes(id))) return;
    const next = [...open, ...ancestors.filter((id) => !open.includes(id))];
    patchConfig({ ui: { treeExpanded: { [workspaceId]: next } } });
  }, [activeTabId, workspaceId, patchConfig]);

  // Keep the active row visible after expanding and scrolling the list.
  useEffect(() => {
    if (!activeTabId) return;
    const frame = window.requestAnimationFrame(() => {
      const id = window.CSS?.escape ? window.CSS.escape(activeTabId) : activeTabId;
      const row = scrollRef.current?.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
      row?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTabId, workspaceId, searchMode, expandedIds, hasTree]);

  const startRename = useCallback((node: TreeNode) => {
    setMenu(null);
    setEditing({ id: node.id, draft: node.name });
  }, []);

  const startMove = useCallback((node: TreeNode) => {
    setMenu(null);
    setMovingNode(node);
  }, []);

  const commitRename = useCallback(
    (id: string, name: string) => {
      setEditing(null);
      void renameNode(id, name);
    },
    [renameNode],
  );

  const cancelRename = useCallback(() => setEditing(null), []);

  // Shared by the context menu, the empty state and the sidebar `+`: create the
  // node, reveal its parent, then let the caller start the inline rename.
  const createNewNode = useCallback(
    async (
      parentId: string | null,
      type: 'folder' | 'request' | 'flow',
      onCreated: (node: TreeNode) => void,
    ) => {
      const node = await createNode(parentId, type);
      if (!node) return;
      if (parentId) {
        setNodeOpen(parentId, true);
        // A new request must not disappear into a hidden folder.
        if (type === 'request') setFolderHidden(parentId, false);
      }
      onCreated(node);
    },
    [createNode, setNodeOpen, setFolderHidden],
  );

  const beginCreate = useCallback(
    (parentId: string | null, type: 'folder' | 'request' | 'flow') =>
      createNewNode(
        parentId,
        type,
        (node) => setEditing({ id: node.id, draft: node.name }),
      ),
    [createNewNode],
  );

  const removeNode = useCallback(
    async (node: TreeNode) => {
      const isLeafNode = node.type === 'request' || node.type === 'flow';
      const ok = await askConfirm({
        title: node.type === 'request'
          ? t('tree.deleteRequestTitle', { name: node.name })
          : t('tree.deleteNodeTitle', {
              name: node.name,
              type:
                node.type === 'folder'
                  ? t('common.folder')
                  : t('common.flow'),
            }),
        message: isLeafNode ? t('tree.deleteRequestBody') : t('tree.deleteNodeBody'),
        confirmLabel: t('common.delete'),
        danger: true,
      });
      if (!ok) return;
      setEditing((current) => (current?.id === node.id ? null : current));
      await deleteNode(node.id);
    },
    [askConfirm, deleteNode, t],
  );

  const pinItem = useCallback(
    (node: TreeNode): ContextMenuItem => {
      const pinnedNow = pinnedSet.has(node.id);
      return {
        id: 'pin',
        label: pinnedNow ? t('tree.unpin') : t('tree.pin'),
        icon: <Star size={14} fill={pinnedNow ? 'currentColor' : 'none'} />,
        onSelect: () => togglePinnedNode(node.id),
      };
    },
    [pinnedSet, t, togglePinnedNode],
  );

  /**
   * Test mode is run-only: a suite runs, a flow runs, and nothing is created,
   * renamed, moved, duplicated or deleted from here. Editing stays in debug
   * mode, where the requests a case is made of are visible.
   */
  const buildTestMenu = useCallback(
    (node: TreeNode): ContextMenuItem[] => {
      if (node.type === 'flow') {
        // The store's own single-flow run: one flow, its own record, no batch.
        return [
          {
            id: 'run-flow',
            label: t('testMode.runThisFlow'),
            icon: <Play size={14} />,
            onSelect: () => void runFlow(node.id),
          },
        ];
      }
      if (node.type !== 'folder') return [];
      const flowCount = flowCounts.get(node.id) ?? 0;
      const batchDisabled = flowCount === 0 || batchRunning;
      // The suite's last stored run decides whether there is anything to retry,
      // which flows that is, and the mode the retry runs in.
      const latest = latestRunForScope(testRuns, node.id, 'folder');
      const failed = (latest?.items ?? [])
        .filter((item) => item.status === 'failed')
        .map((item) => item.flowId);
      return [
        {
          id: 'run-flows-stop',
          label: t('tree.runFlowsStop'),
          icon: <Play size={14} />,
          hint: String(flowCount),
          disabled: batchDisabled,
          onSelect: () => void runFolderFlows(node.id, 'stop'),
        },
        {
          id: 'run-flows-continue',
          label: t('tree.runFlowsContinue'),
          icon: <ListChecks size={14} />,
          hint: String(flowCount),
          disabled: batchDisabled,
          onSelect: () => void runFolderFlows(node.id, 'continue'),
        },
        ...(failed.length
          ? [
              {
                id: 'rerun-failed',
                label: t('testMode.libRerunFailed'),
                icon: <RotateCcw size={14} />,
                hint: String(failed.length),
                separator: true,
                disabled: batchRunning,
                onSelect: () =>
                  void runFolderFlows(node.id, latest?.mode ?? 'stop', failed),
              } satisfies ContextMenuItem,
            ]
          : []),
      ];
    },
    [batchRunning, flowCounts, runFlow, runFolderFlows, t, testRuns],
  );

  const buildMenu = useCallback(
    (node: TreeNode): ContextMenuItem[] => {
      if (testMode) return buildTestMenu(node);
      if (node.type === 'flow') {
        return [
          pinItem(node),
          {
            id: 'rename',
            separator: true,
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
            id: 'duplicate',
            label: t('tree.duplicate'),
            icon: <Copy size={14} />,
            onSelect: () => void duplicateNode(node.id),
          },
          {
            id: 'history',
            label: t('tree.viewHistory'),
            icon: <History size={14} />,
            separator: true,
            onSelect: () =>
              openVersionPanel('history', { path: node.relPath, name: node.name }),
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
      if (node.type === 'request') {
        return [
          pinItem(node),
          {
            id: 'rename',
            separator: true,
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
            id: 'duplicate',
            label: t('tree.duplicate'),
            icon: <Copy size={14} />,
            onSelect: () => void duplicateNode(node.id),
          },
          {
            id: 'history',
            label: t('tree.viewHistory'),
            icon: <History size={14} />,
            separator: true,
            onSelect: () =>
              openVersionPanel('history', { path: node.relPath, name: node.name }),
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
      const folderHidden = hidden.effectiveFolders.has(node.id);
      const flowCount = flowCounts.get(node.id) ?? 0;
      const batchDisabled = flowCount === 0 || batchRunning;
      return [
        {
          id: 'new-request',
          label: t('tree.newRequest'),
          icon: <FilePlus2 size={14} />,
          onSelect: () => void beginCreate(node.id, 'request'),
        },
        {
          id: 'paste-curl',
          label: t('curl.paste'),
          icon: <ClipboardPaste size={14} />,
          onSelect: () => openCurlPaste(node.id),
        },
        {
          id: 'new-folder',
          label: t('tree.newFolder'),
          icon: <FolderPlus size={14} />,
          onSelect: () => void beginCreate(node.id, 'folder'),
        },
        {
          id: 'new-flow',
          label: t('tree.newFlow'),
          icon: <Workflow size={14} />,
          onSelect: () => void beginCreate(node.id, 'flow'),
        },
        // Batch runs are occasional, so they sit below the create actions
        // rather than at the very top of the menu.
        {
          id: 'run-flows-stop',
          label: t('tree.runFlowsStop'),
          icon: <Play size={14} />,
          hint: String(flowCount),
          separator: true,
          disabled: batchDisabled,
          onSelect: () => void runFolderFlows(node.id, 'stop'),
        },
        {
          id: 'run-flows-continue',
          label: t('tree.runFlowsContinue'),
          icon: <ListChecks size={14} />,
          hint: String(flowCount),
          disabled: batchDisabled,
          onSelect: () => void runFolderFlows(node.id, 'continue'),
        },
        {
          id: 'toggle-hidden',
          label: folderHidden ? t('tree.showCases') : t('tree.hideCases'),
          icon: folderHidden ? <Eye size={14} /> : <EyeOff size={14} />,
          separator: true,
          onSelect: () => setFolderHidden(node.id, !folderHidden),
        },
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
          onSelect: () => void removeNode(node),
        },
      ];
    },
    [
      batchRunning,
      beginCreate,
      buildTestMenu,
      duplicateNode,
      flowCounts,
      hidden.effectiveFolders,
      testMode,
      openCurlPaste,
      openVersionPanel,
      removeNode,
      runFolderFlows,
      pinItem,
      setFolderHidden,
      startMove,
      startRename,
      t,
    ],
  );

  // One place decides what a row's menu is; a node with nothing to offer (a
  // request in test mode, which never renders a row) opens no menu at all.
  const openMenuAt = useCallback(
    (x: number, y: number, node: TreeNode) => {
      const items = buildMenu(node);
      if (items.length) setMenu({ x, y, items });
    },
    [buildMenu],
  );

  const openRowMenu = useCallback(
    (event: MouseEvent<HTMLElement>, node: TreeNode) => {
      event.preventDefault();
      event.stopPropagation();
      openMenuAt(event.clientX, event.clientY, node);
    },
    [openMenuAt],
  );

  const openMoreMenu = useCallback(
    (event: MouseEvent<HTMLButtonElement>, node: TreeNode) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      openMenuAt(rect.right - 4, rect.bottom + 4, node);
    },
    [openMenuAt],
  );

  const focusRelativeRow = useCallback((current: HTMLElement, delta: number) => {
    const rows = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>('[data-tree-row]') ?? [],
    );
    const index = rows.indexOf(current);
    if (index < 0) return;
    const next = rows[Math.max(0, Math.min(rows.length - 1, index + delta))];
    next?.focus();
  }, []);

  const rowKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, node: TreeNode, open = false) => {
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
          if (isContainer(node)) {
            event.preventDefault();
            setNodeOpen(node.id, true);
          }
          break;
        case 'ArrowLeft':
          if (isContainer(node)) {
            event.preventDefault();
            setNodeOpen(node.id, false);
          }
          break;
        case 'Enter':
        case ' ':
          event.preventDefault();
          if (isContainer(node)) {
            setNodeOpen(node.id, !open);
            if (testModeRef.current) setTestScope(node.id);
          } else openRequest(node.id);
          break;
        case 'F2':
          event.preventDefault();
          startRename(node);
          break;
        case 'ContextMenu':
          event.preventDefault();
          {
            const rect = event.currentTarget.getBoundingClientRect();
            openMenuAt(rect.left + 24, rect.bottom, node);
          }
          break;
        case 'F10':
          if (event.shiftKey) {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            openMenuAt(rect.left + 24, rect.bottom, node);
          }
          break;
        default:
          break;
      }
    },
    [focusRelativeRow, openMenuAt, openRequest, setNodeOpen, setTestScope, startRename],
  );

  const dragStart = useCallback(
    (event: DragEvent<HTMLDivElement>, node: TreeNode) => {
      if (testModeRef.current) {
        event.preventDefault();
        return;
      }
      if (editingRef.current?.id === node.id) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', node.id);
      setDragNode(node.id);
      setMenu(null);
    },
    [setDragNode],
  );

  const clearDrop = useCallback(() => {
    dropPlanRef.current = null;
    setDropTarget((current) => (current ? null : current));
  }, []);

  const dragEnd = useCallback(() => {
    setDragNode(null);
    clearDrop();
  }, [clearDrop, setDragNode]);

  const dragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, node: TreeNode) => {
      const draggedId = dragNodeRef.current;
      const currentTree = treeRef.current;
      if (!draggedId || !currentTree || testModeRef.current) return;
      const dragged = findNode(currentTree, draggedId);
      if (!dragged) return;
      const plan = planDrop(
        currentTree,
        dragged,
        node,
        dropPositionFor(event, currentTree, dragged, node),
      );
      if (!plan) {
        clearDrop();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      dropPlanRef.current = plan;
      setDropTarget((current) =>
        current?.id === plan.id && current.position === plan.position
          ? current
          : { id: plan.id, position: plan.position },
      );
    },
    [clearDrop],
  );

  const drop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const plan = dropPlanRef.current;
      clearDrop();
      setDragNode(null);
      if (!plan) return;
      if (plan.openId) setNodeOpen(plan.openId, true);
      void moveNode(plan.draggedId, plan.parentId, plan.index);
    },
    [clearDrop, moveNode, setDragNode, setNodeOpen],
  );

  const containerClick = useCallback(
    (event: MouseEvent<HTMLDivElement>, node: ContainerNode, open: boolean) => {
      // In test mode a folder is the suite: the row picks the range and the
      // chevron keeps owning expand/collapse.
      if (testModeRef.current) {
        if (editingRef.current?.id === node.id || event.detail > 1) return;
        if ((event.target as HTMLElement).closest('.tree-chevron')) {
          setNodeOpen(node.id, !open);
          return;
        }
        setTestScope(node.id);
        setNodeOpen(node.id, true);
        return;
      }
      // Ignore the second click of a double-click, which starts a rename.
      if (editingRef.current?.id === node.id || event.detail > 1) return;
      lastClickToggle.current = { id: node.id, open };
      setNodeOpen(node.id, !open);
    },
    [setNodeOpen, setTestScope],
  );

  const containerNameDoubleClick = useCallback(
    (event: MouseEvent<HTMLSpanElement>, node: ContainerNode) => {
      event.stopPropagation();
      const last = lastClickToggle.current;
      if (last?.id === node.id) {
        setNodeOpen(node.id, last.open);
        lastClickToggle.current = null;
      }
      startRename(node);
    },
    [setNodeOpen, startRename],
  );

  // Test mode picks a case; the flow panel replaces the run list, so the tab
  // machinery (and the request editor) is never involved.
  const openRow = useCallback(
    (id: string) => {
      if (testModeRef.current) openTestCase(id);
      else openRequest(id);
    },
    [openRequest, openTestCase],
  );

  const callbacks = useMemo<TreeCallbacks>(
    () => ({
      openRequest: openRow,
      toggleNode: setNodeOpen,
      showHiddenCases,
      startRename,
      commitRename,
      cancelRename,
      openRowMenu,
      openMoreMenu,
      rowKeyDown,
      dragStart,
      dragEnd,
      dragOver,
      drop,
      containerClick,
      containerNameDoubleClick,
    }),
    [
      cancelRename,
      commitRename,
      containerClick,
      containerNameDoubleClick,
      dragEnd,
      dragOver,
      dragStart,
      drop,
      openMoreMenu,
      openRow,
      openRowMenu,
      rowKeyDown,
      setNodeOpen,
      showHiddenCases,
      startRename,
    ],
  );

  const activeInTree = Boolean(tree && activeTabId && findNode(tree, activeTabId));
  const rovingTarget =
    rovingId && tree && findNode(tree, rovingId)
      ? rovingId
      : activeInTree
        ? activeTabId
        : (rows[0]?.id ?? null);

  // An active request inside a collapsed folder owns the tab stop on paper but
  // has no row on screen; hand the stop to the first row that does exist.
  useEffect(() => {
    if (document.querySelector('[data-tree-row][tabindex="0"]')) return;
    const id = document.querySelector<HTMLElement>('[data-tree-row][data-node-id]')
      ?.dataset.nodeId;
    if (id && id !== rovingTarget) setRovingId(id);
  }, [expanded, hidden, query, rovingTarget, tree]);

  const ctx = useMemo<TreeContextValue>(
    () => ({
      callbacks,
      rovingTarget,
      setRoving: setRovingId,
      // A flow opened as a case is not a tab, so the tab highlight would mark
      // a row the test view is not showing.
      activeTabId: testMode ? null : activeTabId,
      editing,
      dragNodeId,
      dropTarget,
      expanded,
      counts: testMode ? caseCounts : counts,
      hidden,
      pinned: pinnedSet,
      testMode,
      scopeId,
      // Search replaces the tree wholesale, so the pinned block is off screen then.
      pinnedVisible: !searchMode && pinnedHits.length > 0 && !pinnedCollapsed,
    }),
    [
      activeTabId,
      callbacks,
      caseCounts,
      counts,
      dragNodeId,
      dropTarget,
      editing,
      expanded,
      hidden,
      pinnedCollapsed,
      pinnedHits,
      pinnedSet,
      rovingTarget,
      scopeId,
      searchMode,
      testMode,
    ],
  );

  // The sidebar `+` sits next to the tabs; it asks the tree to create a root
  // folder, which then starts in the same inline rename as a new request.
  const newFolderSignal = useApp((state) => state.newFolderSignal);
  const seenFolderSignal = useRef(newFolderSignal);
  useEffect(() => {
    if (newFolderSignal === seenFolderSignal.current) return;
    seenFolderSignal.current = newFolderSignal;
    setMenu(null);
    void beginCreate(null, 'folder');
  }, [beginCreate, newFolderSignal]);

  if (!hasTree) {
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

  if (!searchMode && rootFolders(rows).length === 0) {
    // Test mode has nothing to create: a case is a flow, and flows are made in
    // debug mode, so the empty state only explains where they went.
    if (testMode) {
      return (
        <EmptyState
          icon={<Workflow size={19} />}
          title={t('testMode.emptyTitle')}
          description={t('testMode.emptyBody')}
        />
      );
    }
    return (
      <EmptyState
        icon={<FolderPlus size={19} />}
        title={t('tree.empty.noFolders')}
        description={t('tree.empty.noFoldersDesc')}
        action={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void beginCreate(null, 'folder')}
          >
            {t('tree.empty.newFolder')}
          </button>
        }
      />
    );
  }

  return (
    <>
      <div
        className="tree-scroll"
        data-overlay-scroll="inset"
        ref={scrollRef}
        onDragOver={() => clearDrop()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            clearDrop();
          }
        }}
        onDrop={(event) => {
          event.preventDefault();
          clearDrop();
        }}
      >
        {searchMode ? (
          <div className="tree" role="tree" aria-label={t('tree.searchResults')}>
            <div className="tree-label">
              <span>{t('tree.results')}</span>
              <span className="tree-count count-quiet">{searchHits.length}</span>
            </div>
            {searchHits.map((hit) => (
              <SearchRow key={hit.node.id} hit={hit} ctx={ctx} />
            ))}
          </div>
        ) : (
          <div
            className={`tree ${testMode ? 'is-test' : ''} ${liveRows ? 'is-live' : ''}`}
            role="tree"
            aria-label={t(testMode ? 'testMode.treeAria' : 'tree.folders')}
          >
            {testMode ? null : (
              <PinnedBlock
                hits={pinnedHits}
                collapsed={pinnedCollapsed}
                ctx={ctx}
                onToggleCollapsed={() => setPinnedCollapsed(!pinnedCollapsed)}
              />
            )}
            {rootFolders(rows).map((node) => (
              <ContainerRow key={node.id} node={node} depth={0} ctx={ctx} />
            ))}
          </div>
        )}
      </div>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      {movePresence.mounted && movingNodeShown.current ? (
        <MoveDialog
          node={movingNodeShown.current}
          open={movingNode !== null}
          onClose={() => setMovingNode(null)}
        />
      ) : null}
    </>
  );
}