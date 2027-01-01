# 0003: Dependency policy, and versions held back

Status: accepted

## Context

Most malicious package releases are found within days. A wallet should not be among the first to install
one.

## Decision

| Rule                                                  | npm                                  | Rust                          | CI actions and images   |
| ----------------------------------------------------- | ------------------------------------ | ----------------------------- | ----------------------- |
| At least 3 days old                                   | `minimumReleaseAge`, checked by pnpm | `scripts/check-crate-ages.ts` | Checked when we update  |
| Locked                                                | `pnpm-lock.yaml`                     | `backend/Cargo.lock`          | `scripts/check-pins.ts` |
| Known vulnerabilities, licences, odd sources          | `pnpm audit`, `blockExoticSubdeps`   | `cargo-deny`                  | —                       |
| Install scripts blocked, publisher downgrades refused | pnpm                                 | —                             | —                       |

pnpm applies these rules to every entry in the lockfile on each install, including in CI. Cargo has no
age setting, so the script reads publish dates from the crates.io index.

To update Rust crates: run `cargo update`, then `node scripts/check-crate-ages.ts` **before** building.
It prints the command that pins each crate that is too new.

Slither, which looks for mistakes in the contracts, is a Python program. `contracts/requirements.txt` lists its packages with
their hashes, and none of them was younger than 3 days when we made the list.

A dependency is added in the phase that first uses it.

## Versions held back

These are not the newest, because the newest does not work with something else we need.

| Tool                           | We use | Newest       | Why                                                                                         |
| ------------------------------ | ------ | ------------ | ------------------------------------------------------------------------------------------- |
| TypeScript                     | 6.0.3  | 7.1.2        | typescript-eslint supports versions below 6.1, and the boundary rules need it               |
| TypeScript, for API types only | 5.9.3  | 7.1.2        | openapi-typescript supports 5.x                                                             |
| Solidity compiler              | 0.8.39 | 0.9.0        | OpenZeppelin 5.7 supports 0.8.x                                                             |
| noble-curves, noble-hashes     | 2.5.0  | 2.5.2, 2.5.1 | The scure libraries need exactly 2.5.0. Newer ones would add a second copy next to the keys |

`eslint-plugin-jsx-a11y` does not support ESLint 10, so accessibility is tested with axe-core on rendered
screens instead.

## Cost

- Urgent security fixes also wait 3 days, unless we add a written exception in `pnpm-workspace.yaml`.
- Three days catches most bad releases, not all.
- On Windows without Visual Studio, Rust needs the `x86_64-pc-windows-gnullvm` toolchain. The README
  explains how.
