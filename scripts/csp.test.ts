import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const manifest = JSON.parse(read('apps/extension/public/manifest.json')) as {
  content_security_policy: { extension_pages: string };
};
const nginx = new Map(
  [...read('infrastructure/nginx/web.conf').matchAll(/add_header (\S+) "([^"]+)" always;/g)].map(
    ([, name = '', value = '']) => [name, value],
  ),
);
const vercel = JSON.parse(read('vercel.json')) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};

function parse(policy = ''): Map<string, string> {
  return new Map(
    policy.split(';').map((directive) => {
      const [name = '', ...values] = directive.trim().split(/\s+/);
      return [name, values.join(' ')];
    }),
  );
}

/**
 * For the service worker. Users can add their own servers, so every address with HTTPS has to work. `wss:` is the same
 * for connections that stay open, which only the optional server has.
 */
const ANY_SERVER =
  'https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*';

describe.each([
  ['extension', manifest.content_security_policy.extension_pages, ANY_SERVER],
  ['web app', nginx.get('Content-Security-Policy'), "'none'"],
])('%s content security policy', (_, policy = '', servers) => {
  const directives = parse(policy);

  test('blocks everything that is not listed', () => {
    expect(directives.get('default-src')).toBe("'none'");
  });

  // Later phases loosen some of these. That change belongs here, next to a decision record.
  test.each([
    ['script-src', "'self'"],
    ['style-src', "'self'"],
    ['font-src', "'self'"],
    ['img-src', "'self'"],
    ['connect-src', servers],
    ['base-uri', "'none'"],
    ['form-action', "'none'"],
    ['frame-ancestors', "'none'"],
    ['require-trusted-types-for', "'script'"],
    ['trusted-types', "'none'"],
  ])('sets %s to %s', (name, value) => {
    expect(directives.get(name)).toBe(value);
  });

  test('has no unsafe or open-ended source, apart from servers', () => {
    const others = policy.replace(`connect-src ${servers}`, '');
    expect(others).not.toMatch(/unsafe|\*|https?:|wss?:|data:|blob:/);
  });
});

const PAGES = ['popup.html', 'request.html', 'wallet.html'];

test('every page of the extension is on the list below', () => {
  const folder = new URL('../apps/extension/', import.meta.url);
  expect(readdirSync(folder).filter((name) => name.endsWith('.html'))).toEqual(PAGES);
});

test.each(PAGES)('%s is offline, because it sees passwords', (page) => {
  const html = read(`apps/extension/${page}`);
  const policy = html.indexOf(
    `<meta http-equiv="Content-Security-Policy" content="connect-src 'none'" />`,
  );
  expect(policy).toBeGreaterThan(0);
  // It only counts for what comes after it.
  expect(policy).toBeLessThan(html.indexOf('<script'));
});

test('Vercel sends the same headers as nginx for every path', () => {
  const everyPath = vercel.headers.find(({ source }) => source === '/(.*)');
  expect(new Map(everyPath?.headers.map(({ key, value }) => [key, value]))).toEqual(nginx);
});
