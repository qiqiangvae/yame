import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
} from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { Environment } from '../../types';
import { enabledSecretKeys, enabledVariables, withTempVariables } from '../../lib/wire';
import { MASK } from '../../lib/mask';
import { useApp } from '../../store';
import { useT } from '../../i18n';

const VAR_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;
/** Values shorter than this are too likely to collide with ordinary text to
 *  be masked by value matching; template-based masking still hides them. */
const MIN_SECRET_MASK_LENGTH = 3;

export interface VariableRenderContext {
  envId: string;
  variables: Map<string, string>;
  secretKeys: Set<string>;
  revealed: Record<string, boolean>;
  toggleReveal: (key: string) => void;
  /** Secret values seen earlier in a flow run, no longer in `variables`. */
  secretValues?: string[];
}

/**
 * Maps a caret index in the resolved text back to the template, so clicking a
 * displayed value puts the caret where the user pointed. A click inside a
 * resolved value snaps to the nearer end of its `{{variable}}`.
 */
export function templateIndex(
  raw: string,
  ctx: VariableRenderContext,
  resolvedIndex: number,
): number {
  const regex = new RegExp(VAR_RE.source, 'g');
  let rawPos = 0;
  let resolvedPos = 0;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw))) {
    const literalLength = match.index - last;
    if (resolvedIndex <= resolvedPos + literalLength) return rawPos + (resolvedIndex - resolvedPos);
    resolvedPos += literalLength;
    rawPos += literalLength;
    const name = match[1];
    const known = ctx.variables.has(name);
    const revealed = known && (!ctx.secretKeys.has(name) || isRevealed(ctx, name));
    const piece = known ? (revealed ? (ctx.variables.get(name) ?? '') : MASK) : match[0];
    if (resolvedIndex <= resolvedPos + piece.length) {
      if (!known) return match.index + (resolvedIndex - resolvedPos);
      return resolvedIndex - resolvedPos > piece.length / 2
        ? match.index + match[0].length
        : match.index;
    }
    resolvedPos += piece.length;
    last = regex.lastIndex;
    rawPos = last;
  }
  return Math.min(raw.length, rawPos + (resolvedIndex - resolvedPos));
}

export function useVariableContext(env: Environment | null | undefined): VariableRenderContext {
  const revealed = useApp((state) => state.revealedSecrets);
  const toggle = useApp((state) => state.toggleSecretVisibility);
  const tempVariables = useApp((state) => state.tempVariables);
  const effectiveEnv = useMemo(
    () => withTempVariables(env, tempVariables),
    [env, tempVariables],
  );
  const variables = useMemo(() => enabledVariables(effectiveEnv), [effectiveEnv]);
  const secretKeys = useMemo(() => enabledSecretKeys(effectiveEnv), [effectiveEnv]);
  const envId = env?.id ?? '';
  const toggleReveal = useCallback((key: string) => toggle(envId, key), [envId, toggle]);
  return useMemo(
    () => ({ envId, variables, secretKeys, revealed, toggleReveal }),
    [envId, variables, secretKeys, revealed, toggleReveal],
  );
}

function isRevealed(ctx: VariableRenderContext, key: string): boolean {
  return Boolean(ctx.revealed[`${ctx.envId}:${key}`]);
}

/** Secret keys a template refers to, e.g. the ones an auth field must reveal
 *  together with the field itself. */
export function secretKeysInTemplate(
  raw: string,
  ctx: VariableRenderContext,
): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const regex = new RegExp(VAR_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw))) {
    const name = match[1];
    if (!ctx.variables.has(name) || !ctx.secretKeys.has(name) || seen.has(name)) continue;
    seen.add(name);
    keys.push(name);
  }
  return keys;
}

export function setSecretGroupRevealed(
  ctx: VariableRenderContext,
  keys: string[],
  revealed: boolean,
): void {
  for (const key of keys) {
    if (isRevealed(ctx, key) !== revealed) ctx.toggleReveal(key);
  }
}

export function SecretEyeButton({
  ctx,
  keys,
  className = '',
}: {
  ctx: VariableRenderContext;
  keys: string[];
  className?: string;
}) {
  const t = useT();
  if (!keys.length) return null;
  const allRevealed = keys.every((key) => isRevealed(ctx, key));
  const label = allRevealed ? t('wsettings.env.hideSecret') : t('wsettings.env.revealSecret');
  return (
    <button
      type="button"
      className={`secret-eye-btn ${allRevealed ? 'on' : ''} ${className}`.trim()}
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setSecretGroupRevealed(ctx, keys, !allRevealed);
      }}
    >
      {allRevealed ? <EyeOff size={12} /> : <Eye size={12} />}
    </button>
  );
}

export interface RenderVariablesOptions {
  mode: 'template' | 'resolved';
  ctx: VariableRenderContext;
}

export function renderVariables(
  raw: string,
  { mode, ctx }: RenderVariablesOptions,
): { nodes: ReactNode[]; plain: string; secretKeys: string[] } {
  if (!raw) return { nodes: ['\u200b'], plain: '', secretKeys: [] };
  const regex = new RegExp(VAR_RE.source, 'g');
  const nodes: ReactNode[] = [];
  const secretKeys: string[] = [];
  const seenSecrets = new Set<string>();
  let plain = '';
  let last = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw))) {
    if (match.index > last) {
      const literal = raw.slice(last, match.index);
      nodes.push(literal);
      plain += literal;
    }
    const name = match[1];
    const known = ctx.variables.has(name);
    const secret = known && ctx.secretKeys.has(name);
    if (secret && !seenSecrets.has(name)) {
      seenSecrets.add(name);
      secretKeys.push(name);
    }
    if (mode === 'template') {
      nodes.push(
        <span key={`v${index++}`} className={`url-var ${known ? '' : 'unknown'}`}>
          {match[0]}
        </span>,
      );
      plain += match[0];
    } else if (!known) {
      nodes.push(
        <span key={`v${index++}`} className="url-var unknown">
          {match[0]}
        </span>,
      );
      plain += match[0];
    } else if (secret && !isRevealed(ctx, name)) {
      nodes.push(
        <span key={`v${index++}`} className="url-var-resolved secret-mask">
          {MASK}
        </span>,
      );
      plain += MASK;
    } else {
      const value = ctx.variables.get(name) ?? '';
      nodes.push(
        <span key={`v${index++}`} className="url-var-resolved">
          {value}
        </span>,
      );
      plain += value;
    }
    last = regex.lastIndex;
  }
  const tail = raw.slice(last);
  nodes.push(tail || '\u200b');
  plain += tail;
  return { nodes, plain, secretKeys };
}

interface SecretEntry {
  /** Null for values recorded earlier in a run; they have no toggle. */
  key: string | null;
  value: string;
}

function secretEntries(ctx: VariableRenderContext): SecretEntry[] {
  const entries: SecretEntry[] = [];
  const seen = new Set<string>();
  for (const key of ctx.secretKeys) {
    const value = ctx.variables.get(key) ?? '';
    if (value.length < MIN_SECRET_MASK_LENGTH || seen.has(value)) continue;
    seen.add(value);
    entries.push({ key, value });
  }
  for (const value of ctx.secretValues ?? []) {
    if (value.length < MIN_SECRET_MASK_LENGTH || seen.has(value)) continue;
    seen.add(value);
    entries.push({ key: null, value });
  }
  return entries.sort((a, b) => b.value.length - a.value.length);
}

function nextSecretMatch(
  text: string,
  cursor: number,
  entries: SecretEntry[],
): { index: number; entry: SecretEntry } | null {
  let bestIndex = -1;
  let best: SecretEntry | null = null;
  for (const entry of entries) {
    const found = text.indexOf(entry.value, cursor);
    if (found >= 0 && (bestIndex < 0 || found < bestIndex)) {
      bestIndex = found;
      best = entry;
    }
  }
  return best ? { index: bestIndex, entry: best } : null;
}

/**
 * Resolved text (a sent request) no longer contains `{{names}}`, so secret
 * values are located by their current values instead. Longest values win.
 */
export function renderSecretMasked(
  text: string,
  ctx: VariableRenderContext,
): { nodes: ReactNode[]; secretKeys: string[] } {
  if (!text) return { nodes: [], secretKeys: [] };
  const entries = secretEntries(ctx);
  if (!entries.length) return { nodes: [text], secretKeys: [] };

  const nodes: ReactNode[] = [];
  const secretKeys: string[] = [];
  const seen = new Set<string>();
  let cursor = 0;
  let index = 0;
  while (cursor < text.length) {
    const found = nextSecretMatch(text, cursor, entries);
    if (!found) break;
    if (found.index > cursor) nodes.push(text.slice(cursor, found.index));
    const key = found.entry.key;
    if (key !== null && !seen.has(key)) {
      seen.add(key);
      secretKeys.push(key);
    }
    const revealed = key !== null && isRevealed(ctx, key);
    nodes.push(
      <span
        key={`s${index++}`}
        className={`url-var-resolved${revealed ? '' : ' secret-mask'}`}
      >
        {revealed ? found.entry.value : MASK}
      </span>,
    );
    cursor = found.index + found.entry.value.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return { nodes, secretKeys };
}

/** Plain-text counterpart for title attributes, which cannot carry buttons. */
export function maskSecretText(text: string, ctx: VariableRenderContext): string {
  if (!text) return '';
  const entries = secretEntries(ctx);
  if (!entries.length) return text;
  let out = '';
  let cursor = 0;
  while (cursor < text.length) {
    const found = nextSecretMatch(text, cursor, entries);
    if (!found) break;
    out += text.slice(cursor, found.index);
    const key = found.entry.key;
    out += key !== null && isRevealed(ctx, key) ? found.entry.value : MASK;
    cursor = found.index + found.entry.value.length;
  }
  return out + text.slice(cursor);
}

export function VariableText({
  value,
  ctx,
  mode = 'resolved',
  eye = true,
  className,
}: {
  value: string;
  ctx: VariableRenderContext;
  mode?: 'template' | 'resolved';
  eye?: boolean;
  className?: string;
}) {
  const { nodes, secretKeys } = useMemo(
    () => renderVariables(value, { mode, ctx }),
    [value, mode, ctx],
  );
  return (
    <>
      <span className={className ? `var-render ${className}` : 'var-render'}>{nodes}</span>
      {eye && secretKeys.length ? <SecretEyeButton ctx={ctx} keys={secretKeys} /> : null}
    </>
  );
}

export function SecretMaskedText({
  value,
  ctx,
  eye = true,
  className,
}: {
  value: string;
  ctx: VariableRenderContext;
  eye?: boolean;
  className?: string;
}) {
  const { nodes, secretKeys } = useMemo(
    () => renderSecretMasked(value, ctx),
    [value, ctx],
  );
  return (
    <>
      <span className={className ? `var-render ${className}` : 'var-render'}>{nodes}</span>
      {eye && secretKeys.length ? <SecretEyeButton ctx={ctx} keys={secretKeys} /> : null}
    </>
  );
}

interface VariableInputProps {
  value: string;
  env: Environment | null | undefined;
  onChange: (value: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  className?: string;
  inputClassName?: string;
  inputId?: string;
  ariaLabel?: string;
  placeholder?: string;
  readOnly?: boolean;
  disabled?: boolean;
  showEye?: boolean;
  dataKvRow?: string | number;
  dataFdRow?: string | number;
}

export function VariableInput({
  value,
  env,
  onChange,
  onKeyDown,
  className = '',
  inputClassName = '',
  inputId,
  ariaLabel,
  placeholder,
  readOnly,
  disabled,
  showEye = true,
  dataKvRow,
  dataFdRow,
}: VariableInputProps) {
  const ctx = useVariableContext(env);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const hlRef = useRef<HTMLSpanElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const template = useMemo(
    () => renderVariables(value, { mode: 'template', ctx }),
    [value, ctx],
  );
  const resolved = useMemo(
    () => renderVariables(value, { mode: 'resolved', ctx }),
    [value, ctx],
  );
  const shown = focused ? template : resolved;
  const showButton = showEye && template.secretKeys.length > 0;

  const syncScroll = () => {
    if (!hlRef.current || !inputRef.current) return;
    hlRef.current.style.transform = `translateX(${-inputRef.current.scrollLeft}px)`;
  };

  useEffect(() => {
    syncScroll();
  }, [shown.plain]);

  useLayoutEffect(() => {
    if (!focused) return;
    const input = inputRef.current;
    if (!input) return;
    const caret = pendingCaret.current ?? input.value.length;
    pendingCaret.current = null;
    input.setSelectionRange(caret, caret);
  }, [focused]);

  const resolvedIndexAt = (x: number, y: number): number | null => {
    const input = inputRef.current;
    const inner = hlRef.current;
    if (!input || !inner) return null;
    const previous = input.style.pointerEvents;
    input.style.pointerEvents = 'none';
    const range = document.caretRangeFromPoint(x, y);
    input.style.pointerEvents = previous;
    if (!range || !inner.contains(range.startContainer)) return null;
    const upTo = document.createRange();
    upTo.selectNodeContents(inner);
    upTo.setEnd(range.startContainer, range.startOffset);
    return upTo.toString().length;
  };

  return (
    <div className={`var-field ${showButton ? 'has-secret' : ''} ${className}`}>
      <div className="var-field-hl" aria-hidden="true">
        <span ref={hlRef} className="hl-inner">{shown.nodes}</span>
      </div>
      <input
        ref={inputRef}
        id={inputId}
        className={`var-field-input ${inputClassName}`}
        value={shown.plain}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onScroll={syncScroll}
        onMouseDown={(event) => {
          if (focused || event.button !== 0 || shown.plain === value) return;
          const resolvedIndex = resolvedIndexAt(event.clientX, event.clientY);
          if (resolvedIndex == null) return;
          event.preventDefault();
          pendingCaret.current = templateIndex(value, ctx, resolvedIndex);
          inputRef.current?.focus();
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        readOnly={readOnly}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={ariaLabel}
        data-kv-row={dataKvRow}
        data-fd-row={dataFdRow}
      />
      {showButton ? <SecretEyeButton ctx={ctx} keys={template.secretKeys} /> : null}
    </div>
  );
}
