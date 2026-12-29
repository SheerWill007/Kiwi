// Part of a website for tests: the library that most websites use to talk to wallets.
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  parseEther,
} from 'viem';

Object.assign(window, {
  viem: {
    createPublicClient,
    createWalletClient,
    custom,
    defineChain,
    encodeFunctionData,
    erc20Abi,
    parseEther,
  },
});
