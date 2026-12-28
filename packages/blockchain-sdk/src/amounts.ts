import { formatUnits } from 'viem';

import { TransferError } from './errors.ts';

const invalid = (message: string) => new TransferError('amount', message);

/**
 * Turns what somebody typed into the smallest units of a currency. It never rounds and never guesses, because
 * every digit is money.
 */
export function parseAmount(input: string, decimals: number): bigint {
  const text = input.trim();
  if (text.includes(',')) throw invalid('Use a dot for decimals, and nothing between thousands.');
  const [, whole = '', fraction = ''] = /^(\d{0,50})(?:\.(\d{0,80}))?$/.exec(text) ?? [];
  if (whole + fraction === '') throw invalid('Type an amount, such as 0.5');
  // Zeros at the end say nothing, so there may be more of them.
  if (/[1-9]/.test(fraction.slice(decimals))) {
    throw invalid(`This currency has at most ${String(decimals)} digits after the dot.`);
  }
  const amount = BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, '0'));
  if (amount === 0n) throw invalid('The amount has to be more than zero.');
  return amount;
}

/** The exact amount, with every digit. */
export const formatAmount = (amount: bigint, decimals: number): string =>
  formatUnits(amount, decimals);
