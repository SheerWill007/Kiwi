# 0004: Argon2id without WebAssembly

Status: accepted. Phase 3 looks at it again with a real unlock screen.

## Context

The password goes through Argon2id with 64 MiB of memory and 3 passes. Fast versions use WebAssembly,
and WebAssembly needs `'wasm-unsafe-eval'` in the content security policy. That lets the page compile
code it receives while running, which is what a strict policy is meant to stop. Such a library also ships
its compiled code as one block that nobody can review by reading it, and it handles the password.

## Measurement

Median time in Chrome 159 on a 12-thread Intel laptop, both libraries in the same run. Chrome slowed itself
down four times to stand in for a weak computer. We had no real one to test on.

| Library                          | Laptop | Four times slower | Needs `'wasm-unsafe-eval'` |
| -------------------------------- | ------ | ----------------- | -------------------------- |
| hash-wasm 4.13.0 (WebAssembly)   | 0.4 s  | 2.1 s             | Yes                        |
| @noble/hashes 2.5.0 (JavaScript) | 1.0 s  | 5.8 s             | No                         |

Timing depends on the state of the computer. In another run the same laptop was twice as fast: 0.6 s and
2.6 s in JavaScript. All of them gave the same key.

## Decision

Use `@noble/hashes` and keep WebAssembly blocked. An attacker guessing passwords uses their own hardware, so
our choice of library does not help them.

The two libraries give the same result, so changing our mind later does not touch any vault. It takes one
function and one line in the policy.

## Cost

- Unlocking takes about a second on an ordinary computer, and up to six seconds on a weak one.
- Phase 3 must show that something is happening while the wallet unlocks.
- Raising the settings later costs more time than it would with WebAssembly.

If unlocking is too slow for real users, allow WebAssembly instead of lowering the settings.
