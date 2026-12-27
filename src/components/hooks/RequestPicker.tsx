import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  Search,
} from 'lucide-react';
import type { RequestNode, TreeNode } from '../../types';
import { walkRequests } from '../../lib/tree';
import { MethodBadge } from '../ui';
import { useT } from '../../i18n';

interface RequestPickerProps {
  tree: TreeNode[];
  value: string | null;
  onChange: (id: string) => void;
}

interface FlatRequest {
  request: RequestNode;
  path: string[];
}

export function RequestPicker({ tree, value, onChange }: RequestPickerProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);

  const flat = useMemo<FlatRequest[]>(
    () => walkRequests(tree).map(({ request, path }) => ({ request, path })),
    [tree],
  );
  const selected = flat.find((item) => item.request.id === value) ?? null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const toggleFolder = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
    setQuery('');
  };

  const matches = (request: RequestNode, path: string[]) => {
    if (!query.trim()) return true;
    const needle = query.trim().toLowerCase();
    return (
      request.name.toLowerCase().includes(needle) ||
      request.method.toLowerCase().includes(needle) ||
      path.join(' / ').toLowerCase().includes(needle) ||
      request.url.toLowerCase().includes(needle)
    );
  };

  const renderRequest = (request: RequestNode, path: string[], depth: number) => (
    <button
      type="button"
      key={request.id}
      className={`request-picker-row ${value === request.id ? 'on' : ''}`}
      style={{ paddingLeft: 9 + depth * 14 }}
      onClick={() => choose(request.id)}
    >
      <MethodBadge method={request.method} size="xs" />
      <span className="request-picker-name">{request.name}</span>
      {path.length ? <span className="request-picker-path">{path.join(' / ')}</span> : null}
      {value === request.id ? <Check size={12} className="request-picker-check" /> : null}
    </button>
  );

  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    if (node.type === 'request') {
      return matches(node, []) ? renderRequest(node, [], depth) : null;
    }
    if (node.type === 'flow') return null;
    const isCollapsed = collapsed.has(node.id);
    return (
      <div key={node.id} className="request-picker-group">
        <button
          type="button"
          className="request-picker-folder"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => toggleFolder(node.id)}
        >
          {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <Folder size={12} />
          <span>{node.name}</span>
        </button>
        {isCollapsed
          ? null
          : node.children
              .map((child) => renderNode(child, depth + 1))
              .filter(Boolean)}
      </div>
    );
  };

  const filtered = query.trim()
    ? flat.filter((item) => matches(item.request, item.path))
    : [];

  return (
    <div className="request-picker" ref={rootRef}>
      <button
        type="button"
        className={`project-select request-picker-trigger ${open ? 'open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          setQuery('');
        }}
      >
        {selected ? (
          <>
            <MethodBadge method={selected.request.method} size="xs" />
            <span className="request-picker-selected">{selected.request.name}</span>
            <span className="request-picker-selected-path">
              {selected.path.join(' / ') || selected.request.relPath}
            </span>
          </>
        ) : (
          <span className="request-picker-placeholder">{t('hooks.chooseRequest')}</span>
        )}
        <ChevronDown size={13} className="request-picker-chev" />
      </button>

      {open ? (
        <div
          className="request-picker-pop"
          role="dialog"
          aria-label={t('hooks.chooseRequest')}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const rows = event.currentTarget.querySelectorAll<HTMLElement>(
              '.request-picker-row, .request-picker-folder',
            );
            if (!rows.length) return;
            event.preventDefault();
            const index = Array.from(rows).indexOf(document.activeElement as HTMLElement);
            if (index < 0) {
              rows[0]?.focus();
              return;
            }
            const next = rows[
              Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
            ];
            next?.focus();
          }}
        >
          <div className="request-picker-search">
            <Search size={12} />
            <input
              className="request-picker-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('hooks.searchRequests')}
              autoFocus
              spellCheck={false}
            />
          </div>
          <div className="request-picker-list">
            {query.trim() ? (
              filtered.length ? (
                filtered.map(({ request, path }) =>
                  renderRequest(request, path, Math.max(0, path.length - 1)),
                )
              ) : (
                <div className="request-picker-empty">{t('hooks.noRequests')}</div>
              )
            ) : tree.length ? (
              tree.map((node) => renderNode(node, 0))
            ) : (
              <div className="request-picker-empty">{t('hooks.noRequests')}</div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}