# Database migrations

No migrations yet. Phase 6 adds the first ones.

Rules they will follow:

- One change per file, named `<timestamp>_<description>.sql`, and never edited after release.
- No column may hold a recovery phrase, private key, wallet password or encrypted vault. A test will
  check every table for this.
