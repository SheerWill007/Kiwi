import type { Address } from '@kiwi-wallet/shared-types';

import type { Token } from './tokens.ts';

/**
 * The tokens that count as verified, by chain ID. A wrong address here could cost people money. Each one was
 * compared with the contract itself and with a second source: the token list of Uniswap, or the documentation
 * of the issuer. `pnpm test:servers` compares them with the contracts again.
 */
export const VERIFIED: Readonly<Record<number, readonly Token[]>> = {
  1: [
    token('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USDC', 'USD Coin', 6),
    token('0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 'Tether USD', 6),
    token('0x6B175474E89094C44Da98b954EedeAC495271d0F', 'DAI', 'Dai', 18),
    token('0xdC035D45d973E3EC169d2276DDab16f1e407384F', 'USDS', 'USDS', 18),
    token('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 'WETH', 'Wrapped Ether', 18),
    token('0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', 'WBTC', 'Wrapped Bitcoin', 8),
    token('0x514910771AF9Ca656af840dff83E8264EcF986CA', 'LINK', 'Chainlink', 18),
    token('0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', 'UNI', 'Uniswap', 18),
  ],
  137: [
    token('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USDC', 'USD Coin', 6),
    token('0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', 'USDC.e', 'USD Coin, bridged', 6),
    token('0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 'USDT0', 'Tether USD', 6),
    token('0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', 'DAI', 'Dai', 18),
    token('0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', 'WETH', 'Wrapped Ether', 18),
    token('0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6', 'WBTC', 'Wrapped Bitcoin', 8),
    token('0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', 'WPOL', 'Wrapped POL', 18),
    token('0x53E0bca35eC356BD5ddDFebbD1Fc0fD03FaBad39', 'LINK', 'Chainlink', 18),
  ],
  56: [
    token('0x55d398326f99059fF775485246999027B3197955', 'USDT', 'Tether USD', 18),
    token('0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 'USDC', 'USD Coin', 18),
    token('0x2170Ed0880ac9A755fd29B2688956BD959F933F8', 'ETH', 'Ether on BNB Smart Chain', 18),
    token('0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', 'BTCB', 'Bitcoin on BNB Smart Chain', 18),
    token('0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', 'WBNB', 'Wrapped BNB', 18),
    token('0xF8A0BF9cF54Bb92F17374d9e9A321E6a111a51bD', 'LINK', 'Chainlink', 18),
  ],
  42161: [
    token('0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USDC', 'USD Coin', 6),
    token('0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', 'USDC.e', 'USD Coin, bridged', 6),
    token('0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'USDT0', 'Tether USD', 6),
    token('0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', 'DAI', 'Dai', 18),
    token('0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 'WETH', 'Wrapped Ether', 18),
    token('0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', 'WBTC', 'Wrapped Bitcoin', 8),
    token('0x912CE59144191C1204E64559FE8253a0e49E6548', 'ARB', 'Arbitrum', 18),
    token('0xf97f4df75117a78c1A5a0DBb814Af92458539FB4', 'LINK', 'Chainlink', 18),
  ],
  10: [
    token('0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 'USDC', 'USD Coin', 6),
    token('0x7F5c764cBc14f9669B88837ca1490cCa17c31607', 'USDC.e', 'USD Coin, bridged', 6),
    token('0x01bFF41798a0BcF287b996046Ca68b395DbC1071', 'USDT0', 'Tether USD', 6),
    token('0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', 'USDT', 'Tether USD, bridged', 6),
    token('0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', 'DAI', 'Dai', 18),
    token('0x4200000000000000000000000000000000000006', 'WETH', 'Wrapped Ether', 18),
    token('0x68f180fcCe6836688e9084f035309E29Bf0A2095', 'WBTC', 'Wrapped Bitcoin', 8),
    token('0x4200000000000000000000000000000000000042', 'OP', 'Optimism', 18),
    token('0x350a791Bfc2C21F9Ed5d10980Dad2e2638ffa7f6', 'LINK', 'Chainlink', 18),
  ],
  8453: [
    token('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 'USD Coin', 6),
    token('0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 'USDT', 'Tether USD', 6),
    token('0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', 'DAI', 'Dai', 18),
    token('0x4200000000000000000000000000000000000006', 'WETH', 'Wrapped Ether', 18),
    token('0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', 'cbBTC', 'Coinbase Wrapped BTC', 8),
    token('0x88Fb150BDc53A65fe94Dea0c9BA0a6dAf8C6e196', 'LINK', 'Chainlink', 18),
  ],
  11155111: [
    token('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', 'USDC', 'USD Coin for testing', 6),
    token('0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14', 'WETH', 'Wrapped Ether for testing', 18),
    token('0x779877A7B0D9E8603169DdbD7836e478b4624789', 'LINK', 'Chainlink for testing', 18),
  ],
};

function token(address: Address, symbol: string, name: string, decimals: number): Token {
  return { address, symbol, name, decimals };
}
