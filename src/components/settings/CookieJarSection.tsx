import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Cookie,
  Eye,
  EyeOff,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash,
  TriangleAlert,
} from 'lucide-react';
import { api } from '../../api';
import { useApp } from '../../store';
import type { CookieInput, CookieKey, CookieRecord, WorkspaceData } from '../../types';
import { fuzzyScore } from '../../lib/fuzzy';
import { MASK, relativeExpiry, useNowMinute } from '../../lib/cookiejar';
import { EmptyState, IconButton } from '../ui';
import { useT } from '../../i18n';

const SAME_SITES: Array<CookieRecord['sameSite']> = [null, 'lax', 'strict', 'none'];

function keyOf(cookie: CookieRecord): string {
  return `${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`;
}

function toInput(cookie: CookieRecord, oldKey?: CookieKey | null): CookieInput {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: cookie.hostOnly,
    path: cookie.path,
    expiresAt: cookie.expiresAt,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite,
    secret: cookie.secret,
    source: cookie.source,
    createdAt: cookie.createdAt,
    origin: cookie.origin,
    oldKey: oldKey ?? null,
  };
}

interface Draft {
  name: string;
  value: string;
  domain: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  secret: boolean;
  sameSite: CookieRecord['sameSite'];
}

function emptyDraft(domain: string): Draft {
  return {
    name: '',
    value: '',
    domain,
    path: '/',
    httpOnly: false,
    secure: false,
    secret: false,
    sameSite: null,
  };
}

function validate(name: string, domain: string, path: string): string {
  if (!name.trim()) return 'name';
  if (!domain.trim()) return 'domain';
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(domain.trim())) return 'domain';
  if (!path.trim().startsWith('/')) return 'path';
  return '';
}

export function CookieJarSection({ data }: { data: WorkspaceData }) {
  const t = useT();
  const workspaceId = data.workspace.id;
  const askConfirm = useApp((state) => state.askConfirm);
  const toast = useApp((state) => state.toast);
  const [cookies, setCookies] = useState<CookieRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [revealAll, setRevealAll] = useState(false);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(''));
  const [draftError, setDraftError] = useState('');
  const now = useNowMinute();

  const reload = useCallback(async () => {
    try {
      setCookies(await api.listCookies(workspaceId));
      setLoading(false);
    } catch (error) {
      setLoading(false);
      toast('error', String(error));
    }
  }, [workspaceId, toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const mutate = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await reload();
    } catch (error) {
      toast('error', String(error));
    }
  };

  const expiredKeys = useMemo(
    () =>
      cookies
        .filter((cookie) => relativeExpiry(cookie.expiresAt, now).kind === 'expired')
        .map((cookie) => ({ name: cookie.name, domain: cookie.domain, path: cookie.path })),
    [cookies, now],
  );

  const visible = useMemo(() => {
    const query = filter.trim();
    if (!query) return cookies;
    return cookies.filter(
      (cookie) =>
        fuzzyScore(query, cookie.name) > 0 ||
        fuzzyScore(query, cookie.domain) > 0 ||
        fuzzyScore(query, cookie.path) > 0,
    );
  }, [cookies, filter]);

  const groups = useMemo(() => {
    const map = new Map<string, CookieRecord[]>();
    for (const cookie of visible) {
      const list = map.get(cookie.domain) ?? [];
      list.push(cookie);
      map.set(cookie.domain, list);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([domain, list]) => [
        domain,
        list.slice().sort((a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name)),
      ] as const);
  }, [visible]);

  const isRevealed = (cookie: CookieRecord) =>
    revealAll || revealed.has(keyOf(cookie));

  const toggleRowReveal = (cookie: CookieRecord) => {
    const key = keyOf(cookie);
    setRevealed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const commitEdit = async (
    cookie: CookieRecord,
    field: 'name' | 'value' | 'path',
    raw: string,
  ) => {
    if (raw === cookie[field]) return;
    const next = { ...cookie, [field]: raw };
    if (field !== 'value') {
      const problem = validate(next.name, next.domain, next.path);
      if (problem) {
        toast(
          'error',
          t(
            problem === 'name'
              ? 'cookieJar.invalid.name'
              : problem === 'domain'
                ? 'cookieJar.invalid.domain'
                : 'cookieJar.invalid.path',
          ),
        );
        await reload();
        return;
      }
    }
    await mutate(() => api.saveCookie(workspaceId, toInput(next, cookie)));
  };

  const remove = (cookie: CookieRecord) =>
    mutate(() =>
      api.deleteCookies(workspaceId, [{ name: cookie.name, domain: cookie.domain, path: cookie.path }]),
    );

  const clearDomain = async (domain: string) => {
    const count = cookies.filter((cookie) => cookie.domain === domain).length;
    const ok = await askConfirm({
      title: t('cookieJar.clearDomain'),
      message: t('cookieJar.clearConfirm', { count }),
      confirmLabel: t('cookieJar.clearDomain'),
      danger: true,
    });
    if (ok) await mutate(() => api.clearCookies(workspaceId, domain));
  };

  const clearAll = async () => {
    const ok = await askConfirm({
      title: t('cookieJar.clearAll'),
      message: t('cookieJar.clearConfirm', { count: cookies.length }),
      confirmLabel: t('cookieJar.clearAll'),
      danger: true,
    });
    if (ok) await mutate(() => api.clearCookies(workspaceId, null));
  };

  const pruneExpired = () => mutate(() => api.deleteCookies(workspaceId, expiredKeys));

  const copyCookie = (cookie: CookieRecord) => {
    void navigator.clipboard?.writeText(`${cookie.name}=${cookie.value}`);
    toast('success', t('cookieJar.copied'));
  };

  const saveDraft = async () => {
    const problem = validate(draft.name, draft.domain, draft.path);
    if (problem) {
      setDraftError(problem);
      return;
    }
    const record: CookieRecord = {
      name: draft.name.trim(),
      value: draft.value,
      domain: draft.domain.trim().toLowerCase(),
      hostOnly: true,
      path: draft.path.trim(),
      expiresAt: null,
      httpOnly: draft.httpOnly,
      secure: draft.secure,
      sameSite: draft.sameSite,
      secret: draft.secret,
      source: 'manual',
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      origin: null,
    };
    await mutate(() => api.saveCookie(workspaceId, toInput(record)));
    setAdding(false);
    setDraft(emptyDraft(''));
    setDraftError('');
  };

  const canAdd = (domain?: string) => {
    setDraft(emptyDraft(domain && !domain.includes(' ') ? domain : ''));
    setDraftError('');
    setAdding(true);
  };

  const path = `${data.dataDir || '~/.yame'}/.cookies.yaml`;

  return (
    <div className="cookie-jar-section">
      <div className="cj-head">
        <div>
          <h2>{t('cookieJar.title')}</h2>
          <p className="project-desc">
            {t('cookieJar.desc.before')}
            <button
              type="button"
              className="cj-path-copy"
              title={t('cookieJar.copyPath')}
              onClick={() => {
                void navigator.clipboard?.writeText(path);
                toast('success', t('cookieJar.pathCopied'));
              }}
            >
              <code>{path}</code>
              <Copy size={10} />
            </button>
            {t('cookieJar.desc.after')}
          </p>
        </div>
        {cookies.length ? (
          <button type="button" className="btn btn-danger-outline btn-sm" onClick={() => void clearAll()}>
            {t('cookieJar.clearAll')}
          </button>
        ) : null}
      </div>

      {loading ? null : cookies.length === 0 ? (
        <EmptyState
          compact
          icon={<Cookie size={22} />}
          title={t('cookieJar.empty.title')}
          description={t('cookieJar.empty.desc')}
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={() => canAdd()}>
              <Plus size={12} />
              {t('cookieJar.add')}
            </button>
          }
        />
      ) : (
        <>
          <div className="cj-tools">
            <label className="cj-search">
              <Search size={13} />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={t('cookieJar.search')}
                aria-label={t('cookieJar.search')}
                spellCheck={false}
              />
            </label>
            <button
              type="button"
              className="cj-tool"
              aria-pressed={revealAll}
              onClick={() => setRevealAll((value) => !value)}
            >
              {revealAll ? <EyeOff size={13} /> : <Eye size={13} />}
              {t('cookieJar.revealAll')}
            </button>
            {expiredKeys.length ? (
              <button
                type="button"
                className="cj-tool cj-tool-prune"
                onClick={() => void pruneExpired()}
              >
                {t('cookieJar.pruneExpired')}
                <span className="n">{expiredKeys.length}</span>
              </button>
            ) : null}
            <button type="button" className="cj-add" onClick={() => canAdd(groups[0]?.[0])}>
              <Plus size={12} />
              {t('cookieJar.add')}
            </button>
          </div>

          {adding ? (
            <div className="cj-new">
              <div className="cj-new-grid">
                <input
                  className={`cj-input ${draftError === 'name' ? 'invalid' : ''}`}
                  placeholder="name"
                  value={draft.name}
                  aria-label={t('response.cookies.name')}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void saveDraft();
                    if (event.key === 'Escape') setAdding(false);
                  }}
                  autoFocus
                />
                <input
                  className="cj-input"
                  placeholder="value"
                  value={draft.value}
                  aria-label={t('response.cookies.value')}
                  onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void saveDraft();
                    if (event.key === 'Escape') setAdding(false);
                  }}
                />
                <input
                  className={`cj-input ${draftError === 'domain' ? 'invalid' : ''}`}
                  placeholder="domain"
                  value={draft.domain}
                  aria-label={t('response.cookies.domain')}
                  onChange={(event) => setDraft({ ...draft, domain: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void saveDraft();
                    if (event.key === 'Escape') setAdding(false);
                  }}
                />
                <input
                  className={`cj-input ${draftError === 'path' ? 'invalid' : ''}`}
                  placeholder="/"
                  value={draft.path}
                  aria-label={t('response.cookies.path')}
                  onChange={(event) => setDraft({ ...draft, path: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void saveDraft();
                    if (event.key === 'Escape') setAdding(false);
                  }}
                />
                <IconButton
                  size="sm"
                  label={t('cookieJar.save')}
                  icon={<Check size={13} />}
                  onClick={() => void saveDraft()}
                />
                <IconButton
                  size="sm"
                  label={t('cookieJar.cancel')}
                  icon={<Trash size={13} />}
                  onClick={() => setAdding(false)}
                />
              </div>
              <div className="cj-flags">
                {(['httpOnly', 'secure', 'secret'] as const).map((flag) => (
                  <button
                    key={flag}
                    type="button"
                    className={`cj-flag ${draft[flag] ? 'on' : ''}`}
                    aria-pressed={draft[flag]}
                    onClick={() => setDraft({ ...draft, [flag]: !draft[flag] })}
                  >
                    {t(
                      flag === 'httpOnly'
                        ? 'response.cookies.httpOnly'
                        : flag === 'secure'
                          ? 'response.cookies.secure'
                          : 'cookieJar.secret',
                    )}
                  </button>
                ))}
                <button
                  type="button"
                  className={`cj-flag ${draft.sameSite ? 'on' : ''}`}
                  onClick={() => {
                    const index = SAME_SITES.indexOf(draft.sameSite);
                    setDraft({ ...draft, sameSite: SAME_SITES[(index + 1) % SAME_SITES.length] });
                  }}
                >
                  SameSite · {draft.sameSite ?? '—'}
                </button>
                <span className="cj-note">{t('cookieJar.sessionNote')}</span>
              </div>
              {draftError ? (
                <div className="cj-new-error">
                  <TriangleAlert size={11} />
                  {t('cookieJar.invalidDraft', {
                    field: t(
                      draftError === 'name'
                        ? 'response.cookies.name'
                        : draftError === 'domain'
                          ? 'response.cookies.domain'
                          : 'response.cookies.path',
                    ),
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="cj-list">
            {groups.length === 0 ? (
              <div className="cj-nomatch">
                <span>{t('cookieJar.noMatch')}</span>
                <button type="button" className="btn btn-sm" onClick={() => setFilter('')}>
                  {t('cookieJar.clearFilter')}
                </button>
              </div>
            ) : null}
            {groups.map(([domain, items]) => {
              const isCollapsed = collapsed.has(domain);
              return (
                <section className="cj-group" key={domain}>
                  <div className="cj-group-head">
                    <IconButton
                      size="sm"
                      label={t('cookieJar.toggleGroup', { domain })}
                      icon={
                        <ChevronDown
                          size={11}
                          style={{ transform: isCollapsed ? 'rotate(-90deg)' : undefined }}
                        />
                      }
                      onClick={() =>
                        setCollapsed((current) => {
                          const next = new Set(current);
                          if (next.has(domain)) next.delete(domain);
                          else next.add(domain);
                          return next;
                        })
                      }
                    />
                    <span className="cj-domain">{domain}</span>
                    <span className="cj-count">{t('cookieJar.count', { count: items.length })}</span>
                    <button
                      type="button"
                      className="cj-clear-domain"
                      onClick={() => void clearDomain(domain)}
                    >
                      {t('cookieJar.clearDomain')}
                    </button>
                  </div>
                  {isCollapsed
                    ? null
                    : items.map((cookie) => {
                        const key = keyOf(cookie);
                        const expiry = relativeExpiry(cookie.expiresAt, now);
                        const expired = expiry.kind === 'expired';
                        const shown = isRevealed(cookie);
                        return (
                          <div
                            className={`cj-row ${expired ? 'expired' : ''}`}
                            key={key}
                          >
                            <input
                              className="cj-input"
                              defaultValue={cookie.name}
                              aria-label={t('response.cookies.name')}
                              disabled={expired}
                              onBlur={(event) => void commitEdit(cookie, 'name', event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') event.currentTarget.blur();
                                if (event.key === 'Escape') {
                                  event.currentTarget.value = cookie.name;
                                  event.currentTarget.blur();
                                }
                              }}
                            />
                            <div className={`cj-value ${cookie.secret ? 'secret' : ''} ${shown ? 'revealed' : ''}`}>
                              <input
                                className="cj-input"
                                defaultValue={cookie.value}
                                aria-label={t('response.cookies.value')}
                                disabled={expired}
                                onBlur={(event) => void commitEdit(cookie, 'value', event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') event.currentTarget.blur();
                                  if (event.key === 'Escape') {
                                    event.currentTarget.value = cookie.value;
                                    event.currentTarget.blur();
                                  }
                                }}
                              />
                              {cookie.secret ? (
                                <>
                                  <span className="cj-mask" aria-hidden="true">
                                    {MASK}
                                  </span>
                                  <IconButton
                                    size="sm"
                                    label={shown ? t('cookieJar.hideValue') : t('cookieJar.showValue')}
                                    icon={shown ? <EyeOff size={12} /> : <Eye size={12} />}
                                    onClick={() => toggleRowReveal(cookie)}
                                  />
                                </>
                              ) : null}
                            </div>
                            <input
                              className="cj-input cj-path"
                              defaultValue={cookie.path}
                              aria-label={t('response.cookies.path')}
                              disabled={expired}
                              onBlur={(event) => void commitEdit(cookie, 'path', event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') event.currentTarget.blur();
                                if (event.key === 'Escape') {
                                  event.currentTarget.value = cookie.path;
                                  event.currentTarget.blur();
                                }
                              }}
                            />
                            <span
                              className={`cj-expires ${expiry.kind}`}
                              title={expiry.title}
                            >
                              {expiry.text}
                            </span>
                            <div className="cj-badges">
                              <span className="cj-badge" title={t('cookieJar.httpOnlyHint')}>
                                {cookie.httpOnly ? <Lock size={11} /> : '—'}
                              </span>
                              <span className="cj-badge" title={t('cookieJar.secureHint')}>
                                {cookie.secure ? <ShieldCheck size={11} /> : '—'}
                              </span>
                              {cookie.sameSite ? (
                                <span className={`cj-tag ${cookie.sameSite}`}>
                                  {cookie.sameSite.toUpperCase()}
                                </span>
                              ) : (
                                <span className="cj-badge">—</span>
                              )}
                              {cookie.source === 'manual' ? (
                                <span className="cj-tag manual">{t('cookieJar.source.manual')}</span>
                              ) : null}
                            </div>
                            <div className="cj-actions">
                              {expired ? null : (
                                <IconButton
                                  size="sm"
                                  label={t('cookieJar.copyCookie', { name: cookie.name })}
                                  icon={<Copy size={12} />}
                                  onClick={() => copyCookie(cookie)}
                                />
                              )}
                              <IconButton
                                size="sm"
                                label={t('cookieJar.deleteCookie', { name: cookie.name })}
                                icon={<Trash size={12} />}
                                onClick={() => void remove(cookie)}
                              />
                            </div>
                          </div>
                        );
                      })}
                </section>
              );
            })}
          </div>
        </>
      )}

      <p className="cj-foot">
        {t('cookieJar.footer.limit', { limit: 500 })} · {t('cookieJar.footer.secure')}
      </p>
    </div>
  );
}