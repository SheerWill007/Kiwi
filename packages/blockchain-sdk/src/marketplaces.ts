import type { Address } from '@kiwi-wallet/shared-types';

/** A contract that moves NFTs for a marketplace, from everybody who has allowed it. */
export interface Marketplace {
  readonly address: Address;
  /** The name that people know it by. */
  readonly name: string;
  /** Whether thieves have found a way to use it. Then nobody should allow it anything any longer. */
  readonly isBroken: boolean;
}

// Looked up on 1 January 2027. OpenSea, LooksRare and Rarible publish these addresses together with their code. The
// exchanges of Blur and X2Y2 name theirs on the blockchain. Magic Eden has used versions 2 and 3 of the Payment
// Processor in 2024. A flaw in it has cost people millions since September 2026, and it is in the list of exploits that
// revoke.cash keeps.

const at = (name: string, address: Address, isBroken = false): Marketplace => ({
  address,
  name,
  isBroken,
});

const EVERYWHERE = [
  at('OpenSea', '0x1E0049783F008A0085193E00003D00cd54003c71'),
  at('Magic Eden (2024)', '0x9A1D00bEd7CD04BCDA516d721A596eb22Aac6834', true),
  at('Magic Eden (2024)', '0x9a1D00000000fC540e2000560054812452eB5366', true),
];

const BY_NETWORK: Readonly<Record<number, readonly Marketplace[]>> = {
  1: [
    at('Blur', '0x00000000000111AbE46ff893f3B2fdF1F759a8A8'),
    at('Blur', '0x2f18F339620a63e43f0839Eeb18D7de1e1Be4DfB'),
    at('LooksRare', '0x000000000060C4Ca14CfC4325359062ace33Fe3D'),
    at('LooksRare', '0xf42aa99F011A1fA7CDA90E5E98b277E306BcA83e'),
    at('LooksRare', '0xFED24eC7E22f573c2e08AEF55aA6797Ca2b3A051'),
    at('X2Y2', '0xF849de01B080aDC3A814FaBE1E2087475cF2E354'),
    at('X2Y2', '0x024aC22ACdB367a3ae52A3D94aC6649fdc1f0779'),
    at('Rarible', '0x4feE7B061C97C9c496b01DbcE9CDb10c02f0a0Be'),
  ],
  56: [at('Rarible', '0x383742103Df7B7bEb215DF3e78989Ba00C651a1A')],
  137: [at('Rarible', '0xd47e14DD9b98411754f722B4c4074e14752Ada7C')],
  8453: [at('Rarible', '0x4217a346C8b48731641327b65bb6F6d3243d64e2')],
  42161: [at('Rarible', '0x49b4e47079d9b733B2227fa15f0762dBF707B263')],
  11155111: [at('Rarible', '0xA094E566b61b3c2D88ACf7Cc15e3Dd0FA83F32af')],
};

/** The marketplaces that Kiwi knows on a network. There are others, and new ones all the time. */
export const marketplacesOn = (chainId: number): readonly Marketplace[] => [
  ...EVERYWHERE,
  ...(Object.hasOwn(BY_NETWORK, chainId) ? (BY_NETWORK[chainId] ?? []) : []),
];
