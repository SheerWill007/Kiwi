// Checks that a running web server sends the headers in infrastructure/nginx/web.conf with every
// kind of response. Usage: node scripts/check-web-server.ts http://localhost:8000

import { readFile } from 'node:fs/promises';

const base = process.argv[2];
if (!base) throw new Error('Usage: node scripts/check-web-server.ts <url>');

const config = await readFile(new URL('../infrastructure/nginx/web.conf', import.meta.url), 'utf8');
const required = [...config.matchAll(/add_header (\S+) "([^"]+)" always;/g)].map(
  ([, name = '', value = '']) => ({ name, value }),
);
if (required.length === 0) throw new Error('web.conf has no headers to check');

const problems: string[] = [];

async function check(path: string, status: number, cacheControl: string | null): Promise<string> {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(10_000) });
  const expected = [...required, { name: 'Cache-Control', value: cacheControl }];

  if (response.status !== status) {
    problems.push(`${path}: status ${String(response.status)}, expected ${String(status)}`);
  }
  for (const { name, value } of expected) {
    const actual = response.headers.get(name);
    if (actual !== value) {
      problems.push(`${path}: ${name} is ${String(actual)}, expected ${String(value)}`);
    }
  }
  if (/\d/.test(response.headers.get('Server') ?? '')) {
    problems.push(`${path}: the Server header shows a version number`);
  }
  return response.text();
}

const page = await check('/', 200, 'no-cache');
const asset = /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1];
if (!asset) throw new Error('The page loads no script from /assets/');

await check(asset, 200, 'public, max-age=31536000, immutable');
await check('/a/screen/inside/the/app', 200, 'no-cache');
await check('/assets/missing.js', 404, null);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Every response from ${base} has the expected status and headers.`);
}
