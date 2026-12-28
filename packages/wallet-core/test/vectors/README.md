# Test vectors

Every file names its exact source. The keys and phrases here are public. **Never send funds to them.**

| File               | Source                                                                    | Licence of the source |
| ------------------ | ------------------------------------------------------------------------- | --------------------- |
| `bip39.json`       | Trezor, linked from BIP-39. The 24 English vectors                        | MIT                   |
| `bip32.json`       | BIP-32, vectors 1 to 4. Vector 5 is about a key format Kiwi does not read | BSD-2-Clause          |
| `eip1559.json`     | ethereumjs                                                                | MPL-2.0               |
| `argon2id.json`    | The reference implementation of Argon2                                    | CC0 or Apache-2.0     |
| `aes-256-gcm.json` | Wycheproof, only the kind of AES-GCM that Kiwi uses                       | Apache-2.0            |
| `foundry.json`     | Made with Foundry, see below                                              |                       |
| `vault-v1.json`    | Made by the first version of `wallet-core`. Never replace it              |                       |
| `wallet-v1.json`   | A complete wallet from the first version. Never replace it                |                       |
| `wallet-v2.json`   | The same, from the first version with settings. Never replace it          |                       |

The examples from EIP-55, EIP-155, EIP-712 and RFC 9106 are short, so they are in the tests themselves.

## foundry.json

Foundry signs with Alloy, a Rust library that shares no code with ours. These commands made the file, without
a network connection:

```sh
cast wallet address --mnemonic "<phrase>" --mnemonic-index <index>
cast wallet address --mnemonic "<phrase>" --mnemonic-derivation-path "m/44'/60'/<number>'/0/0"   # kiwi3
cast wallet sign --private-key <key> <message>
cast wallet sign --private-key <key> --data '<typed data>'
cast mktx --rpc-url http://127.0.0.1:1 --private-key <key> --chain <id> --nonce <n> --gas-limit <gas> \
  --gas-price <fee> --priority-gas-price <fee> --value <wei> <to> <data>   # or --legacy
```
