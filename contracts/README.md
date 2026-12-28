# Contracts

Optional smart contracts. Ordinary accounts work without them, and none are written yet. Phase 10 adds
`KiwiAccount`, `KiwiAccountFactory`, `KiwiMultisig`, `KiwiRecoveryModule` and `KiwiTokenRegistry`.

- Contracts go in `src/`, tests in `test/`, deployment scripts in `script/`.
- Scripts target Sepolia only. Nothing goes to mainnet without an independent audit.

```sh
pnpm install   # from the repository root: installs OpenZeppelin and forge-std
forge test     # from this folder
```
