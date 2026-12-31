import { workspaceInitial } from './workspacePalette';

const segmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
    : null;

/** Grapheme clusters, so an emoji ZWJ sequence or a flag stays one unit. */
export function graphemes(text: string): string[] {
  if (!text) return [];
  if (!segmenter) return Array.from(text);
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

/** The mark the user typed, capped at the two clusters the tiles can show. */
export function clampMark(mark: string | null | undefined): string {
  return graphemes((mark ?? '').trim()).slice(0, 2).join('');
}

type MarkKind = 'one' | 'two' | 'emoji';

interface ResolvedMark {
  text: string;
  kind: MarkKind;
}

/**
 * One rule for both places a workspace is drawn (rail tile and sidebar header):
 * the custom mark when there is one, otherwise the first letter of the name.
 * Font sizes belong to the container in CSS; the classes only pick a tier.
 */
export function resolveMark(
  mark: string | null | undefined,
  name: string | null | undefined,
  fallback = 'Y',
): ResolvedMark {
  const clusters = graphemes((mark ?? '').trim());
  if (!clusters.length) {
    return { text: workspaceInitial(name, fallback), kind: 'one' };
  }
  const text = clusters.slice(0, 2).join('');
  if (clusters.length === 1 && /\p{Extended_Pictographic}/u.test(text)) {
    return { text, kind: 'emoji' };
  }
  return { text, kind: clusters.length > 1 ? 'two' : 'one' };
}

interface WorkspaceMarkProps {
  mark?: string | null;
  name?: string | null;
  fallback?: string;
}

export function WorkspaceMark({ mark, name, fallback }: WorkspaceMarkProps) {
  const resolved = resolveMark(mark, name, fallback);
  return <span className={`ws-mark-text ${resolved.kind}`}>{resolved.text}</span>;
}