import { expect, test } from 'vitest';

import { findUnpinned } from './check-pins.ts';

const commit = 'a'.repeat(40);
const digest = `sha256:${'b'.repeat(64)}`;

test.each([
  `- uses: actions/checkout@${commit} # v7.0.1`,
  `  uses: owner/repo/path@${commit}`,
  `- uses: ./.github/actions/local`,
  `- uses: docker://ghcr.io/owner/tool:v1@${digest}`,
  `image: nginx:1.30@${digest}`,
  `image: 'nginx@${digest}'`,
  `- run: echo "uses: nothing@v1"`,
])('accepts %s', (line) => {
  expect(findUnpinned(line)).toEqual([]);
});

test.each([
  ['a version tag', 'uses: actions/checkout@v7', 'actions/checkout@v7'],
  ['a branch', '- uses: actions/checkout@main', 'actions/checkout@main'],
  ['a short hash', 'uses: actions/checkout@3d3c42e', 'actions/checkout@3d3c42e'],
  ['an image tag', 'image: nginx:1.30', 'nginx:1.30'],
  ['a quoted image tag', `image: "nginx:1.30"`, 'nginx:1.30'],
  ['a job container', 'container: node:24', 'node:24'],
  ['an action image', 'uses: docker://alpine:3', 'docker://alpine:3'],
  ['a commit hash on an image', `image: nginx@${commit}`, `nginx@${commit}`],
])('refuses %s', (_, line, reference) => {
  expect(findUnpinned(`jobs:\n${line}`)).toEqual([{ line: 2, reference }]);
});
