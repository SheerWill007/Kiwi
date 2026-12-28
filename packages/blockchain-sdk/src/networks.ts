/** A network as the rest of Kiwi sees it, built in or added by the user. */
export interface Network {
  readonly chainId: number;
  readonly name: string;
  /** The currency that pays the fees. It has 18 decimals on every network Kiwi supports. */
  readonly symbol: string;
  /** Asked in this order. The next one is used only when the ones before it fail. */
  readonly servers: readonly string[];
  /** Whether the user chose the server. Kiwi then asks no other. */
  readonly hasOwnServer: boolean;
  readonly isBuiltIn: boolean;
  readonly isTest: boolean;
  /** A transfer that costs more than this is unusual. Nobody knows it for a network that the user added. */
  readonly highFee?: string;
}

export type BuiltInNetwork = Pick<Network, 'chainId' | 'name' | 'symbol' | 'servers' | 'isTest'> &
  Required<Pick<Network, 'highFee'>>;

/**
 * To support another network, add it here. `pnpm test:servers` asks every server on this list.
 *
 * PublicNode comes first everywhere, so that usually a single company sees which accounts belong together. The
 * second server has another operator. See docs/decisions/0010-default-servers.md before changing one.
 */
export const BUILT_IN: readonly BuiltInNetwork[] = [
  {
    chainId: 1,
    name: 'Ethereum',
    symbol: 'ETH',
    servers: ['https://ethereum-rpc.publicnode.com/', 'https://eth.drpc.org/'],
    isTest: false,
    highFee: '0.01',
  },
  {
    chainId: 137,
    name: 'Polygon',
    symbol: 'POL',
    servers: ['https://polygon-bor-rpc.publicnode.com/', 'https://polygon.drpc.org/'],
    isTest: false,
    highFee: '10',
  },
  {
    chainId: 56,
    name: 'BNB Smart Chain',
    symbol: 'BNB',
    servers: ['https://bsc-rpc.publicnode.com/', 'https://bsc-dataseed.bnbchain.org/'],
    isTest: false,
    highFee: '0.01',
  },
  {
    chainId: 42161,
    name: 'Arbitrum One',
    symbol: 'ETH',
    servers: ['https://arbitrum-one-rpc.publicnode.com/', 'https://arb1.arbitrum.io/rpc'],
    isTest: false,
    highFee: '0.01',
  },
  {
    chainId: 10,
    name: 'Optimism',
    symbol: 'ETH',
    servers: ['https://optimism-rpc.publicnode.com/', 'https://mainnet.optimism.io/'],
    isTest: false,
    highFee: '0.01',
  },
  {
    chainId: 8453,
    name: 'Base',
    symbol: 'ETH',
    servers: ['https://base-rpc.publicnode.com/', 'https://mainnet.base.org/'],
    isTest: false,
    highFee: '0.01',
  },
  {
    chainId: 11155111,
    name: 'Sepolia',
    // Not plain ETH, so that nobody takes test money for real money.
    symbol: 'SepoliaETH',
    servers: ['https://ethereum-sepolia-rpc.publicnode.com/', 'https://sepolia.drpc.org/'],
    isTest: true,
    highFee: '0.01',
  },
];

/** Above this, wallet-core refuses to sign. */
export const MAX_CHAIN_ID = Math.floor((Number.MAX_SAFE_INTEGER - 36) / 2);

export const isChainId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_CHAIN_ID;
