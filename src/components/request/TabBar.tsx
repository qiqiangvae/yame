import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { Clock, Command, History, Plus, Workflow, X } from 'lucide-react';
import { useApp } from '../../store';
import type { FlowNode, RequestNode, TreeNode } from '../../types';
import { Kbd, MethodBadge } from '../ui';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from '../sidebar/ContextMenu';
import { requestNameFocus } from './events';
import { useT } from '../../i18n';

interface DropTarget {
  id: string;
  after: boolean;
}

export function TabBar() {
  const t = useT();
  const tree = useApp((state) => state.data?.tree);
  const historyTabs = useApp((state) => state.historyTabs);
  const tabs = useApp((state) => state.tabs);
  const activeTabId = useApp((state) => state.activeTabId);
  const previewTabId = useApp((state) => state.previewTabId);
  const dirty = useApp((state) => state.dirty);
  const setActiveTab = useApp((state) => state.setActiveTab);
  const promoteTab = useApp((state) => state.promoteTab);
  const closeTab = useApp((state) => state.closeTab);
  const closeOtherTabs = useApp((state) => state.closeOtherTabs);
  const closeAllTabs = useApp((state) => state.closeAllTabs);
  const reorderTabs = useApp((state) => state.reorderTabs);
  const newRequest = useApp((state) => state.newRequest);
  const openPalette = useApp((state) => state.openPalette);
  const openVersionPanel = useApp((state) => state.openVersionPanel);

  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const scrollRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());

  // One pass over the tree replaces a full lookup per tab and per render.
  const { requestsById, flowsById } = useMemo(() => {
    const requests = new Map<string, RequestNode>();
    const flows = new Map<string, FlowNode>();
    const visit = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.type === 'request') requests.set(node.id, node);
        else if (node.type === 'flow') flows.set(node.id, node);
        else visit(node.children);
      }
    };
    if (tree) visit(tree);
    return { requestsById: requests, flowsById: flows };
  }, [tree]);

  const updateOverflow = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const left = container.scrollLeft > 1;
    const right = container.scrollLeft + container.clientWidth < container.scrollWidth - 1;
    setOverflow((current) =>
      current.left === left && current.right === right ? current : { left, right },
    );
  }, []);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.addEventListener('scroll', updateOverflow, { passive: true });
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(container);
    return () => {
      container.removeEventListener('scroll', updateOverflow);
      observer.disconnect();
    };
  }, [updateOverflow]);

  useEffect(() => {
    updateOverflow();
  }, [tabs, updateOverflow]);

  useEffect(() => {
    if (!activeTabId) return;
    const container = scrollRef.current;
    const element = tabRefs.current.get(activeTabId);
    if (!container || !element) return;
    const containerRect = container.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const pad = 6;
    if (rect.left < containerRect.left + pad) {
      container.scrollLeft -= containerRect.left + pad - rect.left;
    } else if (rect.right > containerRect.right - pad) {
      container.scrollLeft += rect.right - (containerRect.right - pad);
    }
  }, [activeTabId, tabs]);

  const resetDrag = () => {
    setDragId(null);
    setDropTarget(null);
  };

  const dropAtEnd = (event: DragEvent<HTMLElement>) => {
    if (!dragId) return;
    event.preventDefault();
    reorderTabs([...tabs.filter((id) => id !== dragId), dragId]);
    resetDrag();
  };

  const handleTabsDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!dragId) return;
    event.preventDefault();
    const container = event.currentTarget;
    const rect = container.getBoundingClientRect();
    const edge = 36;
    if (event.clientX < rect.left + edge) container.scrollLeft -= 10;
    else if (event.clientX > rect.right - edge) container.scrollLeft += 10;
  };

  const handleTabDragOver = (event: DragEvent<HTMLDivElement>, id: string) => {
    if (!dragId || dragId === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientX > rect.left + rect.width / 2;
    setDropTarget((current) =>
      current && current.id === id && current.after === after ? current : { id, after },
    );
  };

  const handleTabDrop = (event: DragEvent<HTMLDivElement>, id: string) => {
    if (!dragId) return;
    event.preventDefault();
    event.stopPropagation();
    if (dragId !== id) {
      const rect = event.currentTarget.getBoundingClientRect();
      const after = event.clientX > rect.left + rect.width / 2;
      const next = tabs.filter((tabId) => tabId !== dragId);
      let index = next.indexOf(id);
      if (index < 0) index = next.length;
      else if (after) index += 1;
      next.splice(index, 0, dragId);
      reorderTabs(next);
    }
    resetDrag();
  };

  const handleNewRequest = async () => {
    await newRequest();
    requestNameFocus();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      // Same as clicking the tab: activating a preview keeps it.
      promoteTab(id);
      return;
    }
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = tabs.indexOf(id);
    if (index < 0) return;
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const nextId = tabs[(index + direction + tabs.length) % tabs.length];
    if (!nextId) return;
    setActiveTab(nextId);
    window.requestAnimationFrame(() => tabRefs.current.get(nextId)?.focus());
  };

  const openTabMenu = (event: MouseEvent<HTMLDivElement>, id: string) => {
    event.preventDefault();
    setActiveTab(id);
    const items: ContextMenuItem[] = [
      {
        id: 'close',
        label: t('common.close'),
        icon: <X size={14} />,
        hint: '⌘W',
        onSelect: () => closeTab(id),
      },
      {
        id: 'close-others',
        label: t('tabbar.closeOthers'),
        icon: <X size={14} />,
        separator: true,
        disabled: tabs.length <= 1,
        onSelect: () => closeOtherTabs(id),
      },
      {
        id: 'close-all',
        label: t('tabbar.closeAll'),
        icon: <X size={14} />,
        onSelect: closeAllTabs,
      },
    ];
    const request = requestsById.get(id);
    if (request) {
      items.push({
        id: 'history',
        label: t('tree.viewHistory'),
        icon: <History size={14} />,
        separator: true,
        onSelect: () =>
          openVersionPanel('history', { path: request.relPath, name: request.name }),
      });
    }
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  return (
    <div className="tabbar" data-tauri-drag-region>
      <div
        ref={scrollRef}
        className={[
          'tabbar-tabs',
          overflow.left ? 'overflow-left' : '',
          overflow.right ? 'overflow-right' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        role="tablist"
        aria-label={t('tabbar.openRequests')}
        data-tauri-drag-region
        onWheel={(event) => {
          if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
          event.currentTarget.scrollLeft += event.deltaY;
        }}
        onDragOver={handleTabsDragOver}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setDropTarget(null);
        }}
        onDrop={dropAtEnd}
      >
        {tabs.map((id) => {
          const request = requestsById.get(id) ?? null;
          const flow = request ? null : (flowsById.get(id) ?? null);
          const snapshot = request || flow ? null : (historyTabs[id] ?? null);
          if (!request && !flow && !snapshot) return null;
          const name = request?.name ?? flow?.name ?? snapshot?.requestName ?? snapshot?.url ?? '';
          const method = request?.method ?? snapshot?.method ?? 'GET';
          const active = id === activeTabId;
          const isDirty = Boolean(dirty[id]);
          const target = dropTarget?.id === id ? dropTarget : null;
          return (
            <div
              key={id}
              ref={(element) => {
                if (element) tabRefs.current.set(id, element);
                else tabRefs.current.delete(id);
              }}
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              aria-label={`${name}, ${flow ? t('common.flow') : method}${
                snapshot ? `, ${t('history.snapshot')}` : ''
              }${isDirty ? `, ${t('request.unsaved')}` : ''}`}
              data-tab-id={id}
              draggable
              className={[
                'tab',
                active ? 'active' : '',
                previewTabId === id ? 'preview' : '',
                dragId === id ? 'dragging' : '',
                target ? (target.after ? 'drop-after' : 'drop-before') : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => promoteTab(id)}
              onContextMenu={(event) => openTabMenu(event, id)}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                closeTab(id);
              }}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onKeyDown={(event) => handleTabKeyDown(event, id)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', id);
                setDragId(id);
              }}
              onDragOver={(event) => handleTabDragOver(event, id)}
              onDrop={(event) => handleTabDrop(event, id)}
              onDragEnd={resetDrag}
            >
              {/* Declared first so the content paints above it; the selected
                  surface fades in because a gradient cannot interpolate. */}
              <span className="tab-bg" aria-hidden="true" />
              {flow ? (
                <span className="tab-flow-icon" aria-hidden="true">
                  <Workflow size={13} />
                </span>
              ) : (
                <MethodBadge method={method} size="xs" />
              )}
              <span className="tab-name">{name}</span>
              {snapshot ? (
                <span className="tab-snap" title={t('history.snapshot')}>
                  <Clock size={10} aria-hidden="true" />
                  {t('history.snapshot')}
                </span>
              ) : null}
              {isDirty ? (
                <span className="tab-dirty" title={t('request.unsaved')} aria-hidden="true" />
              ) : null}
              <button
                type="button"
                className="tab-close"
                aria-label={`${t('common.close')} ${name}`}
                title={t('shortcut.closeTab')}
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab(id);
                }}
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="tab-add"
        aria-label={t('request.empty.new')}
        title={`${t('request.empty.new')} (⌘T)`}
        onClick={() => void handleNewRequest()}
      >
        <Plus size={14} />
      </button>

      <div
        className="tabbar-spacer"
        data-tauri-drag-region
        onDragOver={(event) => {
          if (dragId) event.preventDefault();
        }}
        onDrop={dropAtEnd}
      />

      <button
        type="button"
        className="quick-open"
        onClick={openPalette}
        title={`${t('shortcut.palette')} (⌘K)`}
      >
        <Command size={13} />
        <span>{t('shortcut.palette')}</span>
        <Kbd>⌘K</Kbd>
      </button>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}