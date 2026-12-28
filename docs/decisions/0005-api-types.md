# 0005: TypeScript API types generated from the Rust API

Status: accepted

## Context

Hand-written TypeScript types drift from the API they describe, and nobody notices until a screen breaks.

## Decision

The Rust code is the source of truth. Two generated files are committed, and each has its own check:

1. `backend/rust-api/openapi.json` comes from the Rust types. A Rust test fails if it is out of date.
2. `packages/shared-types/src/api.generated.ts` comes from that file. `pnpm check:api-types` fails if it
   is out of date.

After changing an endpoint:

```sh
cd backend && cargo run --bin export-openapi && cd ..
pnpm generate:api-types
```

Splitting the check in two means frontend work needs no Rust, and backend work needs no Node.js.

A second Rust test fails if any request or response field looks like a wallet secret, such as `mnemonic`,
`private_key` or `password`.

## Cost

Two generated files in every review that changes the API.
