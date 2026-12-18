export const WORKSPACE_COLORS = ['violet', 'mint', 'amber', 'ocean', 'rose'] as const;

export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

export function workspaceColor(index: number): WorkspaceColor {
  const safe = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  return WORKSPACE_COLORS[safe % WORKSPACE_COLORS.length];
}

export function workspaceInitial(name: string | null | undefined, fallback = 'Y'): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return fallback;
  return Array.from(trimmed)[0].toUpperCase();
}