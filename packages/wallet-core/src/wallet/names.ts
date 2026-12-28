import { WalletError } from '../errors.ts';

interface Named {
  readonly name: string;
}

export const MAX_NAME_LENGTH = 32;

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/** The first of "Account 3", "Account 4" and so on that is not taken yet. */
export function freeName(base: string, others: readonly Named[], start: number): string {
  for (let number = start; ; number++) {
    const name = `${base} ${String(number)}`;
    if (!others.some((other) => same(other.name, name))) return name;
  }
}

/** Two accounts with one name, or a name with invisible characters, could make money go to the wrong one. */
export function checkName(input: string, others: readonly Named[]): string {
  const name = input.normalize('NFC').replace(/\s+/g, ' ').trim();
  const { length } = Array.from(name);
  if (length === 0 || length > MAX_NAME_LENGTH || /\p{C}/u.test(name)) {
    const most = String(MAX_NAME_LENGTH);
    throw new WalletError('account-name', `A name needs 1 to ${most} visible characters.`);
  }
  if (others.some((other) => same(other.name, name))) {
    throw new WalletError('account-name', 'Another account already has this name.');
  }
  return name;
}
