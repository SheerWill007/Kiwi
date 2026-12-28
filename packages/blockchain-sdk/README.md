# blockchain-sdk

Everything that talks to a blockchain: networks, balances, fees, simulation and broadcasting. Nothing
is built here yet; Phases 4 and 5 add it.

It never handles a key. It prepares transactions, and it broadcasts ones that are already signed. Lint
limits its imports to the approved list in `scripts/eslint/boundaries.js`, so it cannot import
`wallet-core` or a key library.
