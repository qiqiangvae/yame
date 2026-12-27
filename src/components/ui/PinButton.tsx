import { Star } from 'lucide-react';
import { useApp } from '../../store';
import { useT } from '../../i18n';
import { IconButton } from './IconButton';

/**
 * Pin toggle for the request/flow header. Same state as the tree's context
 * menu item, so the block at the top of the sidebar can be reached without a
 * right-click.
 */
export function PinButton({ id }: { id: string }) {
  const t = useT();
  const workspaceId = useApp((state) => state.data?.workspace.id ?? null);
  const pinnedIds = useApp((state) => state.config.ui.pinnedNodeIds);
  const togglePinnedNode = useApp((state) => state.togglePinnedNode);
  const pinned = Boolean(
    workspaceId && (pinnedIds?.[workspaceId] ?? []).includes(id),
  );
  return (
    <IconButton
      label={pinned ? t('tree.unpin') : t('tree.pin')}
      icon={<Star size={14} fill={pinned ? 'currentColor' : 'none'} />}
      className={pinned ? 'is-pinned' : ''}
      aria-pressed={pinned}
      onClick={() => togglePinnedNode(id)}
    />
  );
}