import type { RefObject } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { IconButton } from '../ui';
import { useT } from '../../i18n';

/** Everything the find bar and the code area need from the panel's find state. */
export interface ResponseFindState {
  query: string;
  /** Zero-based hit index, already clamped to `total`. */
  current: number;
  total: number;
  /** More hits exist than were collected (see MAX_FIND_MATCHES). */
  capped: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onStep: (delta: number) => void;
  onClose: () => void;
}

export function ResponseFindBar({
  query,
  current,
  total,
  capped,
  inputRef,
  onQueryChange,
  onStep,
  onClose,
}: ResponseFindState) {
  const t = useT();
  const noHit = query.length > 0 && total === 0;
  const count = total > 0 ? current + 1 : 0;

  return (
    <div
      className="response-find"
      role="search"
      aria-label={t('response.find.placeholder')}
    >
      <Search size={13} aria-hidden="true" />
      <input
        ref={inputRef}
        className="response-find-input"
        type="text"
        value={query}
        placeholder={t('response.find.placeholder')}
        aria-label={t('response.find.placeholder')}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span
        className={`response-find-count ${noHit ? 'no-hit' : ''}`}
        aria-live="polite"
        aria-label={
          query
            ? total > 0
              ? t('response.find.position', {
                  current: count,
                  total: `${total}${capped ? '+' : ''}`,
                })
              : t('response.find.noMatches')
            : undefined
        }
      >
        {count}/{total}
        {capped ? '+' : ''}
      </span>
      <span className="response-find-divider" aria-hidden="true" />
      <IconButton
        size="sm"
        label={t('response.find.previous')}
        icon={<ChevronUp size={13} />}
        disabled={total === 0}
        onClick={() => onStep(-1)}
      />
      <IconButton
        size="sm"
        label={t('response.find.next')}
        icon={<ChevronDown size={13} />}
        disabled={total === 0}
        onClick={() => onStep(1)}
      />
      <IconButton
        size="sm"
        label={t('response.find.close')}
        icon={<X size={13} />}
        onClick={onClose}
      />
    </div>
  );
}