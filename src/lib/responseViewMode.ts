import type { ResponseStatus } from '../types';

/**
 * What the response panel should look like for one tab.
 *
 * - `bar`: the 41px strip. Shown before any response has arrived, and again
 *   whenever the user folds a tab that already has (or had) one.
 * - `empty`: granted, unfolded, no live response — the one state allowed to
 *   show history and variable hints (F5).
 * - `response`: loading / success / error / cancelled, full height.
 */
export type ResponseViewMode = 'bar' | 'empty' | 'response';

export interface ResponseViewInput {
  /** The tab being rendered, or null when nothing is open. */
  tabId: string | null;
  /** Live response status, `undefined` when the tab has none. */
  status: ResponseStatus | undefined;
  /** The user pressed this tab back into the bar. */
  collapsed: boolean;
  /** This tab has answered at least once, so it may show the granted empty state. */
  granted: boolean;
}

const TERMINAL: ReadonlySet<ResponseStatus> = new Set(['success', 'error', 'cancelled']);

/**
 * Folds the store's response status together with the tab's fold intent.
 *
 * Fold intent outranks a finished response: pressing the chevron has to work
 * whether or not a body is on screen, which is what makes the bar reachable
 * from a `success` tab at all. Loading is the one exception — the send path
 * unfolds the tab, and a skeleton hidden behind a strip would look like the
 * request went nowhere.
 */
export function responseViewModeOf({
  tabId,
  status,
  collapsed,
  granted,
}: ResponseViewInput): ResponseViewMode {
  if (!tabId) return 'bar';
  if (status === 'loading') return 'response';
  if (collapsed) return 'bar';
  if (status && TERMINAL.has(status)) return 'response';
  return granted ? 'empty' : 'bar';
}
