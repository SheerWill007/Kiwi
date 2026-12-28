import type { components } from './api.generated.ts';

export type { paths as ApiPaths } from './api.generated.ts';

export type HealthResponse = components['schemas']['HealthResponse'];
export type ErrorBody = components['schemas']['ErrorBody'];
export type ErrorCode = components['schemas']['ErrorCode'];
/** Everything that the optional server sends and gets. */
export type ApiSchemas = components['schemas'];

export type {
  Address,
  FeeMarketTransaction,
  Hex,
  LegacyTransaction,
  Transaction,
} from './transaction.ts';
