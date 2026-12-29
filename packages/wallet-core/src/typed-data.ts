import { hexToBytes } from '@noble/hashes/utils.js';
import { getAddress, hashTypedData, isAddress } from 'viem';

import type { Bytes } from './bytes.ts';
import { WalletError } from './errors.ts';

interface Field {
  readonly name: string;
  readonly type: string;
}

type Types = ReadonlyMap<string, readonly Field[]>;

/** An EIP-712 request, as `eth_signTypedData_v4` receives it. */
export interface TypedData {
  readonly types: Readonly<Record<string, readonly Field[]>>;
  readonly primaryType: string;
  readonly domain: Readonly<Record<string, unknown>>;
  readonly message: Readonly<Record<string, unknown>>;
}

/** One field, as the user has to read it before signing. */
export interface TypedDataField {
  readonly name: string;
  readonly type: string;
  /** Whole numbers are decimal. A structure or a list has fields of its own, and those of a list have no name. */
  readonly value: string | readonly TypedDataField[];
}

/** Typed data without anything that the signature does not cover, and the same for a screen. */
export interface ReadableTypedData {
  readonly data: TypedData;
  readonly domain: readonly TypedDataField[];
  readonly message: readonly TypedDataField[];
}

/** The only fields EIP-712 defines for the domain, which says who will use the signature. */
const DOMAIN_FIELDS = new Map([
  ['name', 'string'],
  ['version', 'string'],
  ['chainId', 'uint256'],
  ['verifyingContract', 'address'],
  ['salt', 'bytes32'],
]);

const DOMAIN = 'EIP712Domain';

/** Real requests stay far below these. Without a limit, a page could crash the wallet. */
const MAX_DEPTH = 32;
const MAX_TYPE_LENGTH = 256;

const IDENTIFIER = /^[a-z_$][\w$]*$/i;
const ARRAY = /^(.+)\[(\d*)\]$/;
const FIXED_BYTES = /^bytes([1-9]|[12]\d|3[0-2])$/;
const INTEGER = /^(u?)int([1-9]\d*)$/;
/** Decimal or hexadecimal. The largest number has 78 digits, and much longer ones take long to read. */
const NUMERAL = /^(?:-?\d{1,100}|0x[0-9a-f]{1,100})$/i;

const invalid = (reason: string) => new WalletError('typed-data', `Invalid typed data: ${reason}`);

/**
 * Returns the EIP-712 hash of a request, after checking that the hash covers all of it.
 *
 * Encoders are forgiving. They skip fields that the types do not mention, and accept numbers that
 * JavaScript already rounded. Then the user reads one thing and signs another. So everything here
 * must match its type exactly, and anything left over is refused.
 */
export function hashStrictTypedData(input: TypedData, chainId: number): Bytes {
  const { types: definitions, primaryType, domain: use, message: body, ...rest } = asObject(input);
  if (Object.keys(rest).length > 0) throw invalid('unknown field.');

  const types = readTypes(definitions);
  if (typeof primaryType !== 'string' || primaryType === DOMAIN || !types.has(primaryType)) {
    throw invalid('unknown primary type.');
  }
  const domain = readStruct(types, DOMAIN, use);
  const message = readStruct(types, primaryType, body);
  if ('chainId' in domain && domain['chainId'] !== BigInt(chainId)) {
    throw new WalletError('wrong-chain', 'This request is for another network.');
  }

  let hash: string;
  try {
    hash = hashTypedData({ types: Object.fromEntries(types), primaryType, domain, message });
  } catch {
    throw invalid('it cannot be encoded.');
  }
  return hexToBytes(hash.slice(2));
}

/**
 * Reads what a website wants to have signed. Some send more than the types mention. That is not part of the signature,
 * so it is dropped here, and the user sees exactly what is left. Everything that remains has to be right, or it is
 * refused like in `hashStrictTypedData`.
 */
export function readTypedData(input: unknown, chainId: number): ReadableTypedData {
  const { types: definitions, primaryType, domain, message } = asObject(input);
  const types = readTypes(definitions);
  const name = String(primaryType);
  const data = {
    types: Object.fromEntries(types),
    primaryType: name,
    domain: dropUnknown(types, DOMAIN, domain, 0),
    message: dropUnknown(types, name, message, 0),
  } as TypedData;
  // Whatever cannot be signed does not get as far as a screen.
  hashStrictTypedData(data, chainId);
  return {
    data,
    domain: describeStruct(types, DOMAIN, data.domain),
    message: describeStruct(types, name, data.message),
  };
}

/** A copy without the fields that the types do not mention. It checks nothing else. */
function dropUnknown(types: Types, type: string, value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) throw invalid('it is nested too deeply.');
  const item = ARRAY.exec(type)?.[1];
  if (item !== undefined && Array.isArray(value)) {
    return Array.from(value, (one: unknown) => dropUnknown(types, item, one, depth + 1));
  }
  const fields = types.get(type);
  if (!fields || typeof value !== 'object' || value === null) return value;
  const given = new Map(Object.entries(value));
  return Object.fromEntries(
    fields
      .filter((field) => given.has(field.name))
      .map((field) => [
        field.name,
        dropUnknown(types, field.type, given.get(field.name), depth + 1),
      ]),
  );
}

/** Only for data that `hashStrictTypedData` has accepted. */
function describeStruct(types: Types, name: string, value: unknown): TypedDataField[] {
  const given = new Map(Object.entries(asObject(value)));
  return (types.get(name) ?? []).map((field) => ({
    ...field,
    value: describeValue(types, field.type, given.get(field.name)),
  }));
}

function describeValue(types: Types, type: string, value: unknown): TypedDataField['value'] {
  const item = ARRAY.exec(type)?.[1];
  if (item !== undefined) {
    return (value as unknown[]).map((one) => ({
      name: '',
      type: item,
      value: describeValue(types, item, one),
    }));
  }
  if (types.has(type)) return describeStruct(types, type, value);
  if (INTEGER.test(type)) return BigInt(value as bigint | number | string).toString();
  return type === 'address' ? getAddress(value as string) : String(value);
}

/** Copies the type definitions. Odd names are refused: `a,uint256 b` would pass for two fields. */
function readTypes(input: unknown): Types {
  const types = new Map<string, readonly Field[]>();
  for (const [name, fields] of Object.entries(asObject(input))) {
    if (!isName(name) || isAtomic(name)) throw invalid('bad type name.');
    if (!Array.isArray(fields)) throw invalid('bad type definition.');
    types.set(name, fields.map(readField));
  }

  for (const fields of types.values()) {
    if (new Set(fields.map(({ name }) => name)).size !== fields.length) {
      throw invalid('two fields have the same name.');
    }
    for (const { type } of fields) {
      const base = elementType(type);
      if (!types.has(base) && !isAtomic(base)) throw invalid('unknown field type.');
    }
  }

  const domain = types.get(DOMAIN);
  if (!domain?.every(({ name, type }) => DOMAIN_FIELDS.get(name) === type)) {
    throw invalid('the domain is missing or not standard.');
  }
  return types;
}

function readField(input: unknown): Field {
  const { name, type } = asObject(input);
  const isValid = typeof name === 'string' && isName(name) && typeof type === 'string';
  if (!isValid || type.length > MAX_TYPE_LENGTH) throw invalid('bad field definition.');
  return { name, type };
}

/** Copies an object that must have exactly the fields of its type. */
function readStruct(
  types: Types,
  name: string,
  input: unknown,
  depth = 0,
): Record<string, unknown> {
  const values = new Map(Object.entries(asObject(input)));
  const fields = types.get(name) ?? [];
  if (values.size !== fields.length || !fields.every((field) => values.has(field.name))) {
    throw invalid('the fields do not match the types.');
  }
  return Object.fromEntries(
    fields.map((field) => [
      field.name,
      readValue(types, field.type, values.get(field.name), depth + 1),
    ]),
  );
}

function readValue(types: Types, type: string, value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) throw invalid('it is nested too deeply.');

  const [, itemType, length] = ARRAY.exec(type) ?? [];
  if (itemType !== undefined) {
    if (!Array.isArray(value) || (length && value.length !== Number(length))) {
      throw invalid('wrong list.');
    }
    return Array.from(value, (item: unknown) => readValue(types, itemType, item, depth + 1));
  }
  if (types.has(type)) return readStruct(types, type, value, depth);

  const integer = INTEGER.exec(type);
  if (integer) return readInteger(value, integer[1] === 'u', BigInt(integer[2] ?? 0));
  if (!isAtomicValue(type, value)) throw invalid('a value does not match its type.');
  return value;
}

function isAtomicValue(type: string, value: unknown): boolean {
  if (type === 'bool') return typeof value === 'boolean';
  if (typeof value !== 'string') return false;
  // Half of a two-part character cannot be encoded, and would silently become another character.
  if (type === 'string') return !/\p{Surrogate}/u.test(value);
  if (type === 'address') return isAddress(value);
  if (!/^0x(?:[0-9a-f]{2})*$/i.test(value)) return false;
  return type === 'bytes' || value.length === 2 + 2 * Number(FIXED_BYTES.exec(type)?.[1]);
}

/** Accepts exact whole numbers only. JSON numbers above 2^53 have already been rounded. */
function readInteger(value: unknown, unsigned: boolean, bits: bigint): bigint {
  const isExact =
    typeof value === 'bigint' ||
    Number.isSafeInteger(value) ||
    (typeof value === 'string' && NUMERAL.test(value));
  if (!isExact) throw invalid('a number is not exact.');

  const integer = BigInt(value as bigint | number | string);
  const low = unsigned ? 0n : -(2n ** (bits - 1n));
  const high = 2n ** (unsigned ? bits : bits - 1n) - 1n;
  if (integer < low || integer > high) throw invalid('a number is out of range.');
  return integer;
}

const isName = (name: string) => IDENTIFIER.test(name) && name !== '__proto__';

/** `uint256[2][]` gives `uint256`. */
function elementType(type: string): string {
  const item = ARRAY.exec(type)?.[1];
  return item === undefined ? type : elementType(item);
}

/** The types that EIP-712 calls atomic, and the two dynamic ones. There are no aliases such as `uint`. */
function isAtomic(type: string): boolean {
  if (['address', 'bool', 'bytes', 'string'].includes(type) || FIXED_BYTES.test(type)) return true;
  const bits = Number(INTEGER.exec(type)?.[2]);
  return bits <= 256 && bits % 8 === 0;
}

function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid('something is missing.');
  }
  return input as Record<string, unknown>;
}
