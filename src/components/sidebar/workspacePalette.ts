export const WORKSPACE_COLORS = ['violet', 'mint', 'amber', 'ocean', 'rose'] as const;

export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

/**
 * One hue per legacy name. `color` in workspace.yaml stores either one of these
 * five names or a `#rrggbb` string, so everything that draws an identity colour
 * goes through `hueOf` + `workspaceGradient` instead of tabulating gradients.
 */
export const NAMED_HUES: Record<WorkspaceColor, number> = {
  violet: 251,
  mint: 165,
  amber: 32,
  ocean: 213,
  rose: 339,
};

/** Default assignment at creation time; the store's `color` wins afterwards. */
export function workspaceColor(index: number): WorkspaceColor {
  const safe = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  return WORKSPACE_COLORS[safe % WORKSPACE_COLORS.length];
}

export function workspaceInitial(name: string | null | undefined, fallback = 'Y'): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return fallback;
  return Array.from(trimmed)[0].toUpperCase();
}

/** Hue in degrees for a stored colour; anything unreadable falls back to violet. */
export function hueOf(color: string | null | undefined): number {
  const value = (color ?? '').trim().toLowerCase();
  if (!value) return NAMED_HUES.violet;
  if (!value.startsWith('#')) {
    return NAMED_HUES[value as WorkspaceColor] ?? NAMED_HUES.violet;
  }
  const hex = value.slice(1);
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((char) => char + char)
          .join('')
      : hex;
  if (!/^[0-9a-f]{6}$/.test(full)) return NAMED_HUES.violet;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  // Greys have no hue; 0 keeps them on the same red as the hue bar's start.
  if (!delta) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return Math.round((hue * 60 + 360) % 360) % 360;
}

/**
 * The one place an identity gradient is built. Both stops carry fixed
 * saturation and lightness, so white marks stay readable at any hue and no
 * colour in the wheel comes out muddy.
 */
export function workspaceGradient(color: string | null | undefined): string {
  const hue = hueOf(color);
  return `linear-gradient(145deg, hsl(${hue} 88% 76%), hsl(${(hue + 6) % 360} 68% 52%))`;
}

/** The light stop as a hex string, used for the hex field and nothing else. */
export function hexOfHue(hue: number): string {
  const safe = ((Number.isFinite(hue) ? Math.round(hue) : 0) % 360 + 360) % 360;
  const saturation = 0.88;
  const lightness = 0.76;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs(((safe / 60) % 2) - 1));
  const match = lightness - chroma / 2;
  const [r, g, b] =
    safe < 60
      ? [chroma, second, 0]
      : safe < 120
        ? [second, chroma, 0]
        : safe < 180
          ? [0, chroma, second]
          : safe < 240
            ? [0, second, chroma]
            : safe < 300
              ? [second, 0, chroma]
              : [chroma, 0, second];
  // Clamp before rounding: at the top of the ramp the sum can land a hair over
  // 1 in floating point, and 256 is not a byte.
  const channel = (value: number) =>
    Math.min(255, Math.max(0, Math.round((value + match) * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}