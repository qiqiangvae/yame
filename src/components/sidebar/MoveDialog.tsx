import { useMemo, useState, type CSSProperties } from 'react';
import { Check, Folder, FolderPlus, ListTree } from 'lucide-react';
import { useApp } from '../../store';
import { findParentId, isContainer, isDescendant } from '../../lib/tree';
import type { FolderNode, TreeNode } from '../../types';
import { Modal } from '../ui';
import { useT } from '../../i18n';

type ContainerNode = FolderNode;

/** The workspace root is a valid destination but has no node of its own. */
const ROOT_TARGET = '@root';

interface ContainerRow {
  node: ContainerNode;
  depth: number;
}

function collectContainers(
  tree: TreeNode[],
  isExcluded: (node: ContainerNode) => boolean,
): ContainerRow[] {
  const rows: ContainerRow[] = [];
  const visit = (nodes: TreeNode[], depth: number) => {
    for (const node of nodes) {
      if (!isContainer(node)) continue;
      if (!isExcluded(node)) rows.push({ node, depth });
      visit(node.children, depth + 1);
    }
  };
  visit(tree, 0);
  return rows;
}

/**
 * Pick a destination folder for a request, flow or folder, optionally creating
 * a new folder inside the current pick before moving.
 */
export function MoveDialog({
  node,
  open = true,
  onClose,
}: {
  node: TreeNode;
  open?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const data = useApp((state) => state.data);
  const moveNode = useApp((state) => state.moveNode);
  const createNode = useApp((state) => state.createNode);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const tree = data?.tree ?? [];
  const currentParentId = useMemo(
    () => findParentId(tree, node.id),
    [tree, node.id],
  );

  // A folder cannot move into itself or any of its descendants.
  const rows = useMemo(
    () =>
      collectContainers(
        tree,
        (candidate) => {
          if (candidate.id === node.id) return true;
          return node.type === 'folder' && isDescendant(tree, node.id, candidate.id);
        },
      ),
    [tree, node],
  );

  const newFolderParentId =
    selectedId === ROOT_TARGET ? null : (selectedId ?? currentParentId);
  const currentTarget = currentParentId ?? ROOT_TARGET;
  const canMove = selectedId !== null && selectedId !== currentTarget && !busy;

  const createFolder = async () => {
    const name = draft.trim();
    if (!name || busy) return;
    setBusy(true);
    const created = await createNode(newFolderParentId, 'folder', name);
    setBusy(false);
    if (!created) return;
    setSelectedId(created.id);
    setCreating(false);
    setDraft('');
  };

  const commitMove = async () => {
    if (!canMove || !selectedId) return;
    setBusy(true);
    await moveNode(node.id, selectedId === ROOT_TARGET ? null : selectedId);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tree.moveTitle')}
      subtitle={
        node.type === 'request'
          ? `${node.method} ${node.name}`
          : node.type === 'flow'
            ? t('common.flow')
            : node.name
      }
      width={452}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost move-new-btn"
            disabled={creating || busy}
            onClick={() => {
              setCreating(true);
              setDraft('');
            }}
          >
            <FolderPlus size={13} />
            {t('tree.moveNewFolder')}
          </button>
          <span className="move-foot-spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canMove}
            onClick={() => void commitMove()}
          >
            {t('tree.moveAction')}
          </button>
        </>
      }
    >
      <div className="move-list" role="listbox" aria-label={t('tree.moveTitle')}>
        <div>
            <button
              type="button"
              role="option"
              aria-selected={selectedId === ROOT_TARGET}
              className={`move-row ${selectedId === ROOT_TARGET ? 'is-selected' : ''}`}
              style={{ '--depth': 0 } as CSSProperties}
              onClick={() => setSelectedId(ROOT_TARGET)}
            >
              <ListTree size={14} className="move-icon" aria-hidden="true" />
              <span className="move-name">{t('tree.moveRoot')}</span>
              {currentParentId === null ? (
                <span className="move-here">{t('tree.moveHere')}</span>
              ) : null}
              {selectedId === ROOT_TARGET ? (
                <Check size={14} className="move-check" aria-hidden="true" />
              ) : null}
            </button>
            {creating && newFolderParentId === null ? (
              <div
                className="move-row move-new-row"
                style={{ '--depth': 1 } as CSSProperties}
              >
                <Folder size={14} className="move-icon" aria-hidden="true" />
                <input
                  className="move-new-input"
                  value={draft}
                  placeholder={t('tree.moveNewFolderPlaceholder')}
                  spellCheck={false}
                  autoFocus
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void createFolder();
                    }
                  }}
                />
              </div>
            ) : null}
          </div>
        {rows.map(({ node: container, depth }) => {
          const selected = container.id === selectedId;
          const current = container.id === currentParentId;
          return (
            <div key={container.id}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                className={`move-row ${selected ? 'is-selected' : ''}`}
                style={{ '--depth': depth + 1 } as CSSProperties}
                onClick={() => setSelectedId(container.id)}
              >
                <Folder size={14} className="move-icon" aria-hidden="true" />
                <span className="move-name">{container.name}</span>
                {current ? <span className="move-here">{t('tree.moveHere')}</span> : null}
                {selected ? <Check size={14} className="move-check" aria-hidden="true" /> : null}
              </button>
              {creating && container.id === newFolderParentId ? (
                <div
                  className="move-row move-new-row"
                  style={{ '--depth': depth + 2 } as CSSProperties}
                >
                  <Folder size={14} className="move-icon" aria-hidden="true" />
                  <input
                    className="move-new-input"
                    value={draft}
                    placeholder={t('tree.moveNewFolderPlaceholder')}
                    spellCheck={false}
                    autoFocus
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void createFolder();
                      }
                    }}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}