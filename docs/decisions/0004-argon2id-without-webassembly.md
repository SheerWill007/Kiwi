# 0004: Argon2id without WebAssembly

Status: proposed. Phase 2 confirms it in Chrome and on a slower computer.

## Context

The password goes through Argon2id with 64 MiB of memory and 3 passes. Fast versions use WebAssembly,
and WebAssembly needs `'wasm-unsafe-eval'` in the content security policy. That lets the page compile
code it receives while running, which is what a strict policy is meant to stop.

## Measurement

Median of 3 runs in Node.js 24.15 on a 12-thread Intel laptop, at 64 MiB, 3 passes, parallelism 1. Both
gave the same output.

| Library                          | Time   | Needs `'wasm-unsafe-eval'` |
| -------------------------------- | ------ | -------------------------- |
| hash-wasm 4.13.0 (WebAssembly)   | 265 ms | Yes                        |
| @noble/hashes 2.5.1 (JavaScript) | 622 ms | No                         |

## Decision

Use `@noble/hashes` and keep WebAssembly blocked. Unlocking takes about a third of a second longer. An
attacker guessing passwords uses their own hardware, so our choice of library does not help them.

## Cost

- A computer three times slower would take about two seconds to unlock.
- Raising the settings later costs more time than it would with WebAssembly.

If Phase 2 finds unlocking too slow on ordinary computers, revisit this instead of lowering the settings.
