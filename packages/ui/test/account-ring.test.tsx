import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';

import { AccountRing } from '../src/index.ts';

afterEach(cleanup);

const ring = (address: string) => {
  const { container } = render(<AccountRing address={address} />);
  const seeds = [...container.querySelectorAll('path')].map(
    (path) => `${path.getAttribute('d') ?? ''} ${path.getAttribute('class') ?? ''}`,
  );
  cleanup();
  return seeds;
};

const ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

test('one address always has the same ring, with or without a checksum', () => {
  expect(ring(ADDRESS)).toHaveLength(12);
  expect(ring(ADDRESS)).toEqual(ring(ADDRESS.toLowerCase()));
});

test('an address made to look like it has a different one', () => {
  // The same first and last six digits, which is what lists show and what poisoners imitate.
  const lookalike = '0xf39Fd6a1b2c3d4e5f60718293a4b5c6d7eb92266';
  const [real, fake] = [ring(ADDRESS), ring(lookalike)];
  expect(real.filter((seed, at) => seed !== fake[at]).length).toBeGreaterThanOrEqual(4);
});

test('an incomplete address still draws something', () => {
  expect(ring('0x')).toHaveLength(12);
});
