/**
 * Makes an exact amount short enough for a list. It cuts digits off and never rounds up, so that nobody sees more
 * than there is.
 */
export function short(amount: string): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ',');
  // Four digits, not counting zeros in front of very small amounts.
  const zeros = whole === '0' ? (/^0*/.exec(fraction)?.[0].length ?? 0) : 0;
  const digits = fraction.slice(0, zeros + 4).replace(/0+$/, '');
  return digits === '' ? grouped : `${grouped}.${digits}`;
}

/** A fee, which is only an estimate: two digits, rounded up. */
export const about = (amount: string): string =>
  Number(amount).toLocaleString('en', { maximumSignificantDigits: 2, roundingMode: 'ceil' });

/** What an amount is worth. It is only for reading, so the last digits do not matter. */
export const worth = (amount: string, price: string): number => Number(amount) * Number(price);

/** Rounds down, so that nothing looks more valuable than it is. Only a fee is rounded up. */
export const dollars = (value: number, roundingMode: 'floor' | 'ceil' = 'floor'): string =>
  value > 0 && value < 0.01
    ? 'Less than $0.01'
    : value.toLocaleString('en', { style: 'currency', currency: 'USD', roundingMode });
