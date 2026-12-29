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
