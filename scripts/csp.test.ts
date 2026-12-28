import { readFileSync } from 'node:fs';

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

describe.each([
  ['extension', manifest.content_security_policy.extension_pages],
  ['web app', nginx.get('Content-Security-Policy')],
])('%s content security policy', (_, policy) => {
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
    ['connect-src', "'none'"],
    ['base-uri', "'none'"],
    ['form-action', "'none'"],
    ['frame-ancestors', "'none'"],
    ['require-trusted-types-for', "'script'"],
    ['trusted-types', "'none'"],
  ])('sets %s to %s', (name, value) => {
    expect(directives.get(name)).toBe(value);
  });

  test('has no unsafe or open-ended source', () => {
    expect(policy).not.toMatch(/unsafe|\*|https?:|wss?:|data:|blob:/);
  });
});

test('Vercel sends the same headers as nginx for every path', () => {
  const everyPath = vercel.headers.find(({ source }) => source === '/(.*)');
  expect(new Map(everyPath?.headers.map(({ key, value }) => [key, value]))).toEqual(nginx);
});
