import { Cookie, Copy } from 'lucide-react';
import type { ParsedCookie } from '../../lib/format';
import { EmptyState, IconButton } from '../ui';
import { useT } from '../../i18n';

interface ResponseCookiesProps {
  cookies: ParsedCookie[];
  onCopy: (cookie: ParsedCookie) => void;
}

export function ResponseCookies({ cookies, onCopy }: ResponseCookiesProps) {
  const t = useT();
  if (cookies.length === 0) {
    return (
      <div className="response-cookies">
        <EmptyState
          compact
          icon={<Cookie size={20} />}
          title={t('response.cookies.none')}
          description={t('response.cookies.noneDesc')}
        />
      </div>
    );
  }

  return (
    <div className="response-cookies">
      <div className="response-cookie-scroll">
        <table
          className="response-cookie-table"
          aria-label={t('response.cookies.aria')}
        >
          <thead>
            <tr>
              <th scope="col">{t('response.cookies.name')}</th>
              <th scope="col">{t('response.cookies.value')}</th>
              <th scope="col">{t('response.cookies.domain')}</th>
              <th scope="col">{t('response.cookies.path')}</th>
              <th scope="col">{t('response.cookies.expires')}</th>
              <th scope="col" className="center">
                {t('response.cookies.httpOnly')}
              </th>
              <th scope="col" className="center">
                {t('response.cookies.secure')}
              </th>
              <th scope="col">
                <span className="sr-only">{t('response.cookies.copy')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {cookies.map((cookie, index) => (
              <tr key={`${cookie.name}-${index}`}>
                <td className="cookie-name" title={cookie.name || undefined}>
                  {cookie.name || '—'}
                </td>
                <td className="cookie-value" title={cookie.value || undefined}>
                  {cookie.value || '—'}
                </td>
                <td title={cookie.domain || undefined}>{cookie.domain || '—'}</td>
                <td>{cookie.path || '/'}</td>
                <td title={cookie.expires || t('response.cookies.session')}>
                  {cookie.expires || t('response.cookies.session')}
                </td>
                <td className="center">
                  <span className={cookie.httpOnly ? 'cookie-flag on' : 'cookie-flag'}>
                    {cookie.httpOnly ? t('common.yes') : '—'}
                  </span>
                </td>
                <td className="center">
                  <span className={cookie.secure ? 'cookie-flag on' : 'cookie-flag'}>
                    {cookie.secure ? t('common.yes') : '—'}
                  </span>
                </td>
                <td className="center cookie-copy">
                  <IconButton
                    size="sm"
                    label={t('response.cookies.copyAria', {
                      name: cookie.name || t('response.cookies.copy'),
                    })}
                    icon={<Copy size={12} />}
                    onClick={() => onCopy(cookie)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}