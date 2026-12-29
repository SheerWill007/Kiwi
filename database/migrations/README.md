# Database migrations

The tables of the optional server. Both of its programs apply what is missing when they start.

Rules:

- One change per file, named `<timestamp>_<description>.sql`, and never edited after release.
- No column may hold a recovery phrase, private key, wallet password or encrypted vault. A test looks at the name of
  every column, and at every one that could hold any bytes.
- What belongs to an account goes when the account goes, and a test checks that as well. Only the list of events stays,
  for 180 days and without saying whose they were.
