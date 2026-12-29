import { shortAmount } from '@kiwi-wallet/ui';
// @vitest-environment node
import { describe, expect, test } from 'vitest';

import { about, dollars, worth } from '../src/app/numbers.ts';

describe('a short amount', () => {
  test.each([
    ['0', '0'],
    ['5', '5'],
    ['5.0', '5'],
    ['1234567.891', '1,234,567.891'],
    ['5.432109876543', '5.4321'],
    ['0.5', '0.5'],
    ['0.000012345678', '0.00001234'],
    ['0.000000000000000001', '0.000000000000000001'],
    ['1000', '1,000'],
    ['1.00001', '1'],
  ])('%s becomes %s', (exact, shown) => {
    expect(shortAmount(exact)).toBe(shown);
  });

  test('is never more than there is', () => {
    for (const exact of ['0.99999', '1.99999', '0.0000199999', '999.99999']) {
      expect(Number(shortAmount(exact).replaceAll(',', ''))).toBeLessThanOrEqual(Number(exact));
    }
  });
});

test('a fee is rounded up, because it is better to be surprised by a lower one', () => {
  expect(about('0.0000231')).toBe('0.000024');
  expect(about('0.000000001136')).toBe('0.0000000012');
  expect(about('0')).toBe('0');
});

test.each([
  [0, '$0.00'],
  [0.004, 'Less than $0.01'],
  [1484.2499, '$1,484.24'],
  [1_234_567.899, '$1,234,567.89'],
])('%d dollars are never shown as more than that', (value, text) => {
  expect(dollars(value)).toBe(text);
});

test('a fee is never shown as less than it is', () => {
  expect(dollars(0.0401, 'ceil')).toBe('$0.05');
});

test('an amount is worth its price', () => {
  expect(worth('0.25', '1542.96')).toBeCloseTo(385.74);
});
