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

/** The name as Kiwi stores it, or nothing if it is empty, too long, or has invisible characters. */
function tidyName(input: string): string | undefined {
  const name = input.normalize('NFC').replace(/\s+/g, ' ').trim();
  const { length } = Array.from(name);
  return length === 0 || length > MAX_NAME_LENGTH || /\p{C}/u.test(name) ? undefined : name;
}

/** Two accounts with one name, or a name with invisible characters, could make money go to the wrong one. */
export function checkName(input: string, others: readonly Named[]): string {
  const name = tidyName(input);
  if (name === undefined) {
    const most = String(MAX_NAME_LENGTH);
    throw new WalletError('account-name', `A name needs 1 to ${most} visible characters.`);
  }
  if (others.some((other) => same(other.name, name))) {
    throw new WalletError('account-name', 'Another account already has this name.');
  }
  return name;
}

/** Room for a space and a number of up to three digits. */
const NUMBER_LENGTH = 4;

/** The wanted name, or one close to it if another account has it. Nobody is there to choose a better one. */
export function nameLike(wanted: string, current: string, others: readonly Named[]): string {
  const name = tidyName(wanted) ?? current;
  if (!others.some((other) => same(other.name, name))) return name;
  const start = Array.from(name).slice(0, MAX_NAME_LENGTH - NUMBER_LENGTH);
  return freeName(start.join('').trim(), others, 2);
}
