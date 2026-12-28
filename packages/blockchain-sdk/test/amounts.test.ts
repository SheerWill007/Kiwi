import { describe, expect, test } from 'vitest';

import { formatAmount, parseAmount } from '../src/amounts.ts';

describe('an amount', () => {
  test.each<[string, number, bigint]>([
    ['1', 6, 1_000_000n],
    [' 1.5 ', 6, 1_500_000n],
    ['.5', 6, 500_000n],
    ['2.', 6, 2_000_000n],
    ['007', 0, 7n],
    ['0.000001', 6, 1n],
    ['1.10000000000000', 2, 110n],
    ['123456789.123456789123456789', 18, 123456789123456789123456789n],
    ['0.1', 18, 100_000_000_000_000_000n],
  ])('%s with %i decimals is exact', (text, decimals, amount) => {
    expect(parseAmount(text, decimals)).toBe(amount);
    expect(parseAmount(formatAmount(amount, decimals), decimals)).toBe(amount);
  });

  test('with a comma gets an explanation, because the user cannot know what is wrong with it', () => {
    expect(() => parseAmount('1,5', 6)).toThrow(/Use a dot for decimals/);
  });

  test.each([
    ['nothing', ''],
    ['only a dot', '.'],
    ['zero', '0'],
    ['zero with decimals', '0.000'],
    ['a comma, which means different things in different countries', '1,500'],
    ['more digits than the currency has', '1.0000001'],
    ['a minus', '-1'],
    ['a plus', '+1'],
    ['an exponent', '1e6'],
    ['hexadecimal', '0x10'],
    ['two dots', '1.2.3'],
    ['a space inside', '1 000'],
    ['digits of another script', '١٢'],
    ['words', 'all my money'],
    ['endless digits', '9'.repeat(51)],
  ])('is refused if it is %s', (_, text) => {
    expect(() => parseAmount(text, 6)).toThrow(
      expect.objectContaining({ code: 'amount' }) as Error,
    );
  });
});
