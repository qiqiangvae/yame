import assert from 'node:assert/strict';
import { parseCurl } from '../src/lib/curl';

function parseOk(command: string) {
  const result = parseCurl(command);
  assert.equal(result.ok, true, `expected a parse, got ${JSON.stringify(result)}`);
  if (!result.ok) throw new Error('unreachable');
  return result.request;
}

function header(request: ReturnType<typeof parseOk>, key: string): string | undefined {
  return request.headers.find((item) => item.key.toLowerCase() === key.toLowerCase())?.value;
}

// 1. Chrome's "Copy as cURL" for a GET.
{
  const request = parseOk(`curl 'https://api.example.com/users?page=2' \\
  -H 'accept: application/json' \\
  -H 'accept-language: zh-CN,zh;q=0.9' \\
  -H 'cookie: session=abc123' \\
  --compressed`);
  assert.equal(request.method, 'GET');
  assert.equal(request.url, 'https://api.example.com/users?page=2');
  assert.equal(header(request, 'accept'), 'application/json');
  assert.equal(header(request, 'accept-language'), 'zh-CN,zh;q=0.9');
  assert.equal(header(request, 'cookie'), 'session=abc123');
  assert.equal(request.body.type, 'none');
}

// 2. Chrome's "Copy as cURL" for a JSON POST.
{
  const request = parseOk(`curl 'https://api.example.com/login' \\
  -H 'content-type: application/json' \\
  --data-raw '{"user":"ada","password":"s3cret"}' \\
  --compressed`);
  assert.equal(request.method, 'POST');
  assert.equal(request.body.type, 'json');
  assert.equal(request.body.raw, '{"user":"ada","password":"s3cret"}');
  assert.equal(request.auth.type, 'none');
}

// 3. Form fields through --data-urlencode.
{
  const request = parseOk(
    "curl -X POST https://auth.example.com/token -H 'content-type: application/x-www-form-urlencoded' --data-urlencode 'grant_type=client_credentials' --data-urlencode 'scope=read users&write'",
  );
  assert.equal(request.method, 'POST');
  assert.equal(request.body.type, 'x-www-form-urlencoded');
  assert.deepEqual(
    request.body.form.map((field) => [field.key, field.value]),
    [
      ['grant_type', 'client_credentials'],
      ['scope', 'read users&write'],
    ],
  );
}

// 4. Basic auth from -u.
{
  const request = parseOk('curl -u alice:p@ss https://api.example.com/me');
  assert.equal(request.auth.type, 'basic');
  assert.equal(request.auth.username, 'alice');
  assert.equal(request.auth.password, 'p@ss');
}

// 5. Cookies from -b are kept verbatim as a Cookie header.
{
  const request = parseOk("curl -b 'sid=1; theme=dark' https://example.com/");
  assert.equal(header(request, 'Cookie'), 'sid=1; theme=dark');
}

// 6. Backslash line continuations across headers and body.
{
  const request = parseOk(`curl -X PATCH 'https://example.com/items/1' \\
  -H 'accept: application/json' \\
  -H 'content-type: application/json' \\
  -d '{"title":"多行续行"}'`);
  assert.equal(request.method, 'PATCH');
  assert.equal(request.body.type, 'json');
  assert.equal(request.body.raw, '{"title":"多行续行"}');
}

// 7. A bare URL is a GET.
{
  const request = parseOk('curl https://example.com');
  assert.equal(request.method, 'GET');
  assert.equal(request.url, 'https://example.com');
  assert.deepEqual(request.headers, []);
  assert.equal(request.body.type, 'none');
}

// 8. --compressed is accepted and does not become a header.
{
  const request = parseOk('curl --compressed https://example.com');
  assert.equal(request.method, 'GET');
  assert.deepEqual(request.headers, []);
}

// 9. A Chinese JSON body survives quoting.
{
  const request = parseOk(
    `curl 'https://example.com/api' -H 'content-type: application/json' --data-binary '{"name":"张三","city":"北京"}'`,
  );
  assert.equal(request.body.type, 'json');
  assert.equal(request.body.raw, '{"name":"张三","city":"北京"}');
}

// 10. ANSI-C quoting ($'...') for URL and header values.
{
  const request = parseOk(
    "curl $'https://example.com/search?q=a&b=1' -H $'x-trace: line\\tone'",
  );
  assert.equal(request.url, 'https://example.com/search?q=a&b=1');
  assert.equal(header(request, 'x-trace'), 'line\tone');
}

// 11. Attached short-option values.
{
  const request = parseOk("curl -XPUT -H'content-type: text/plain' -d'hello' https://example.com/x");
  assert.equal(request.method, 'PUT');
  assert.equal(header(request, 'content-type'), 'text/plain');
  assert.equal(request.body.type, 'text');
  assert.equal(request.body.raw, 'hello');
}

// 12. Multiple -d flags are joined with &.
{
  const request = parseOk(
    "curl https://example.com -H 'content-type: application/x-www-form-urlencoded' -d 'a=1' -d 'b=2'",
  );
  assert.equal(request.method, 'POST');
  assert.deepEqual(
    request.body.form.map((field) => [field.key, field.value]),
    [
      ['a', '1'],
      ['b', '2'],
    ],
  );
}

// 13. --data-binary @file becomes a binary body.
{
  const request = parseOk('curl https://example.com/upload --data-binary @/tmp/avatar.png');
  assert.equal(request.body.type, 'binary');
  assert.equal(request.body.filePath, '/tmp/avatar.png');
}

// 14. Unknown flags fail loudly instead of being dropped.
{
  const result = parseCurl("curl -F 'file=@/tmp/a.png' https://example.com");
  assert.deepEqual(result, { ok: false, error: { code: 'unknown-flag', arg: '-F' } });
  const long = parseCurl('curl --form file=@/tmp/a.png https://example.com');
  assert.deepEqual(long, { ok: false, error: { code: 'unknown-flag', arg: '--form' } });
}

// 15. Missing values and missing URLs are reported.
{
  assert.deepEqual(parseCurl('curl -H'), { ok: false, error: { code: 'missing-value', arg: '-H' } });
  assert.deepEqual(parseCurl('curl'), { ok: false, error: { code: 'missing-url' } });
  assert.deepEqual(parseCurl(''), { ok: false, error: { code: 'empty' } });
}

// 16. Unterminated quotes and multiple URLs are rejected.
{
  assert.deepEqual(parseCurl("curl 'https://example.com"), {
    ok: false,
    error: { code: 'unterminated-quote' },
  });
  assert.deepEqual(parseCurl('curl https://a.example https://b.example'), {
    ok: false,
    error: { code: 'multiple-urls', arg: 'https://b.example' },
  });
}

// 17. Double-quoted values with escapes stay one token.
{
  const request = parseOk(
    'curl "https://example.com" -H "x-note: say \\"hi\\"" -H "x-path: C:\\\\tmp"',
  );
  assert.equal(header(request, 'x-note'), 'say "hi"');
  assert.equal(header(request, 'x-path'), 'C:\\tmp');
}

console.log('curl parsing: ok');