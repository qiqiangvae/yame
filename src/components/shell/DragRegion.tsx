import type { HTMLAttributes } from 'react';

type DragRegionProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'>;

/**
 * Empty strip that lets Tauri move the window when dragged.
 * Keep interactive controls outside the element so clicks are never swallowed.
 */
export function DragRegion({ className = '', ...rest }: DragRegionProps) {
  return (
    <div
      className={className ? `drag-region ${className}` : 'drag-region'}
      {...rest}
      data-tauri-drag-region
    />
  );
}