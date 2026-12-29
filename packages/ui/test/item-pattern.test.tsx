import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';

import { ItemPattern } from '../src/index.ts';

afterEach(cleanup);

const pattern = (text: string) => {
  const { container } = render(<ItemPattern text={text} />);
  const blades = [...container.querySelectorAll('path')].map(
    (path) => `${path.getAttribute('d') ?? ''} ${path.getAttribute('class') ?? ''}`,
  );
  cleanup();
  return blades;
};

test('the same item always has the same pattern', () => {
  expect(pattern('0x12 7')).toHaveLength(25);
  expect(pattern('0x12 7')).toEqual(pattern('0x12 7'));
});

test('neighbours in a collection look different', () => {
  const patterns = Array.from({ length: 50 }, (_, at) => pattern(`0x12 ${String(at)}`).join());
  expect(new Set(patterns).size).toBe(50);
  const [one, other] = [pattern('0x12 7'), pattern('0x12 8')];
  expect(one.filter((blade, at) => blade !== other[at]).length).toBeGreaterThan(10);
});

test('whatever the text is, every blade stays inside', () => {
  for (const text of ['', '0', '\u{1f95d}', 'x'.repeat(200)]) {
    for (const blade of pattern(text)) {
      expect(blade).toMatch(/^M\d+\.\d+ \d+l\d+\.\d+ -\d+h5l-\d+\.\d+ \d+z text-/);
      const [x = 0, y = 0] = (/^M([\d.]+) ([\d.]+)/.exec(blade) ?? []).slice(1).map(Number);
      expect(Math.min(x, y)).toBeGreaterThan(8);
      expect(Math.max(x, y)).toBeLessThan(92);
    }
  }
});
