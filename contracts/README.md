# Contracts

Optional smart contracts. Ordinary accounts work without them, and the wallet does not use them yet.

> [!WARNING]
> **Nobody has audited these contracts. Do not use them with real money.** They are for Sepolia, a test network, and the
> script refuses every other one. Any other network needs an independent audit first.

| Contract             | What it is for                                                                   |
| -------------------- | -------------------------------------------------------------------------------- |
| `KiwiAccount`        | An ERC-4337 account for savings. A stolen key only gets the daily limits at once |
| `KiwiRecoveryModule` | The part of the account that lets guardians replace the owner                    |
| `KiwiAccountFactory` | Creates accounts at addresses that are known before                              |
| `KiwiMultisig`       | An account that needs several members to agree                                   |
| `KiwiTokenRegistry`  | A list of tokens that a curator has checked                                      |

`SpendingLimits` is another part of the account, and `Calls` is shared by the account and the multisig.

## How an account works

| The owner wants to                                     | They call                                   | It takes                                 |
| ------------------------------------------------------ | ------------------------------------------- | ---------------------------------------- |
| Pay within the limits                                  | `pay`                                       | No time                                  |
| Do anything else: a larger payment, an NFT, an app     | `announce`, and later `execute`             | 3 days, and then up to 14 days to do it  |
| Raise a limit, change guardians, hand over the account | The same, with a call to the account itself | The same. A new owner also has to accept |
| Lower a limit, or stop something                       | `lowerLimit`, `cancel` or `cancelAll`       | No time                                  |
| Stop guardians                                         | `cancelRecovery`                            | No time, unless all of them agree        |

- **Limits:** each asset has its own. It can be used up at once, and fills again evenly within a day. `NATIVE` stands for the
  currency of the network. `FEES` stands for what the account pays to the EntryPoint. Without that one, somebody else has
  to pay the fees: a paymaster, or the owner by calling the account directly.
- **Guardians:** each of them calls `supportRecovery` with the address of the new owner. With enough votes, a recovery starts.
  After seven days, the new owner calls `finishRecovery`.
- **Signature of an operation:** the owner signs the typed data that the EntryPoint defines (EIP-712), with 65 bytes as
  usual. An owner that is a contract cannot do that, and calls the account directly.
- **Size of the limit for fees:** an operation first pays for all the gas that it might use. What is left over becomes a
  deposit for the next one. So the limit has to be large enough for the first number, above all when an account is created.

The **multisig** works in three steps: a member calls `propose`, others call `approve`, and with enough approvals a member
calls `execute`. The **list of tokens** answers `isVerified`. A new token counts there after a day.

Decisions [0029](../docs/decisions/0029-an-account-for-savings.md),
[0030](../docs/decisions/0030-who-has-the-last-word.md) and
[0031](../docs/decisions/0031-approvals-on-the-blockchain.md) say why it is built this way, and what it costs.

## Work on it

You need [Foundry](https://getfoundry.sh) 1.11. Run `pnpm install` in the main folder first, which brings OpenZeppelin and
forge-std. Then, in this folder:

```sh
forge test
forge fmt
forge lint
```

- The tests run with the rules that Sepolia has now. `FOUNDRY_HARDFORK=osaka forge test` uses those of the other networks.
- `FOUNDRY_PROFILE=ci forge test` tries many more random cases. CI does that.
- `test/invariants` lets everybody act in any order, and checks after each step that no more has left than the limits allow.
- `test/official` holds the transaction that created the official EntryPoint 0.9. Its address is a hash of its code, so the
  tests would notice a single wrong byte. The code belongs to the ERC-4337 team, has the GPL-3.0 licence, and its source is
  [on GitHub](https://github.com/eth-infinitism/account-abstraction/tree/v0.9.0).

[Slither](https://github.com/crytic/slither) looks for known mistakes. With [uv](https://docs.astral.sh/uv):

```sh
uv venv --python 3.12
uv pip sync --require-hashes requirements.txt
uv run --no-project slither .
```

## Put them on Sepolia

This needs an address with some ether on Sepolia, which is free from a faucet. The script never sees the key: Foundry keeps
it in an encrypted file, and asks for its password.

```sh
cast wallet import kiwi-sepolia --interactive
forge script script/DeploySepolia.s.sol --rpc-url https://ethereum-sepolia-rpc.publicnode.com --account kiwi-sepolia --broadcast
```

Without `--broadcast`, it only tries. These settings are optional, as environment variables:

| Setting                   | What it is                                                                        |
| ------------------------- | --------------------------------------------------------------------------------- |
| `KIWI_MULTISIG_MEMBERS`   | Addresses with commas between them. With them, the script also creates a multisig |
| `KIWI_MULTISIG_THRESHOLD` | How many of them have to agree. More than half, if it is not set                  |
| `KIWI_REGISTRY_ADMIN`     | Who chooses the curators. The multisig if there is one, or else the sender        |
| `KIWI_REGISTRY_CURATORS`  | Addresses with commas between them. The sender, if it is not set                  |

The addresses depend only on the code and these settings. So running the script again finds what is there already.
