import { Cookie, Copy } from 'lucide-react';
import type { ParsedCookie } from '../../lib/format';
import { EmptyState, IconButton } from '../ui';

interface ResponseCookiesProps {
  cookies: ParsedCookie[];
  onCopy: (cookie: ParsedCookie) => void;
}

export function ResponseCookies({ cookies, onCopy }: ResponseCookiesProps) {
  if (cookies.length === 0) {
    return (
      <div className="response-cookies">
        <EmptyState
          compact
          icon={<Cookie size={20} />}
          title="No cookies"
          description="This response didn't set any cookies."
        />
      </div>
    );
  }

  return (
    <div className="response-cookies">
      <div className="response-cookie-scroll">
        <table
          className="response-cookie-table"
          aria-label="Cookies set by the response"
        >
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Value</th>
              <th scope="col">Domain</th>
              <th scope="col">Path</th>
              <th scope="col">Expires</th>
              <th scope="col" className="center">
                HttpOnly
              </th>
              <th scope="col" className="center">
                Secure
              </th>
              <th scope="col">
                <span className="sr-only">Copy</span>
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
                <td title={cookie.expires || 'Session'}>{cookie.expires || 'Session'}</td>
                <td className="center">
                  <span className={cookie.httpOnly ? 'cookie-flag on' : 'cookie-flag'}>
                    {cookie.httpOnly ? 'Yes' : '—'}
                  </span>
                </td>
                <td className="center">
                  <span className={cookie.secure ? 'cookie-flag on' : 'cookie-flag'}>
                    {cookie.secure ? 'Yes' : '—'}
                  </span>
                </td>
                <td className="center cookie-copy">
                  <IconButton
                    size="sm"
                    label={`Copy raw Set-Cookie for ${cookie.name || 'cookie'}`}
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