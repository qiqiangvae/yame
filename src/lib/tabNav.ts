/** A tab worth reopening later: where it sat in the row when it closed. */
export interface ClosedTab {
  id: string;
  index: number;
}

/** Beyond this the stack is noise; the user chases the last few closes. */
const MAX_CLOSED_TABS = 20;

/** Newest close on top, one entry per tab. */
export function rememberClosedTab(stack: ClosedTab[], entry: ClosedTab): ClosedTab[] {
  return [...stack.filter((item) => item.id !== entry.id), entry].slice(-MAX_CLOSED_TABS);
}

/**
 * Pops closes until one still has a tab to open (a deleted node is gone for
 * good) and hands back the shortened stack.
 */
export function takeReopenableTab(
  stack: ClosedTab[],
  canOpen: (id: string) => boolean,
): { stack: ClosedTab[]; entry: ClosedTab | null } {
  const rest = [...stack];
  while (rest.length) {
    const entry = rest.pop()!;
    if (canOpen(entry.id)) return { stack: rest, entry };
  }
  return { stack: [], entry: null };
}

/** Wraps at both ends; `current` outside the row enters from its own end. */
export function nextTabIndex(current: number, length: number, step: 1 | -1): number {
  if (length <= 0) return -1;
  if (current < 0 || current >= length) return step > 0 ? 0 : length - 1;
  return (current + step + length) % length;
}