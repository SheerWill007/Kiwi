/**
 * Makes an exact amount short enough for a list. It cuts digits off and never rounds up, so that nobody sees more
 * than there is.
 */
export function shortAmount(amount: string): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ',');
  // Four digits, not counting zeros in front of very small amounts.
  const zeros = whole === '0' ? (/^0*/.exec(fraction)?.[0].length ?? 0) : 0;
  const digits = fraction.slice(0, zeros + 4).replace(/0+$/, '');
  return digits === '' ? grouped : `${grouped}.${digits}`;
}
