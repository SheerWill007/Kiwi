-- Whoever signs in, and what they chose. There is no name, no email address and no password here, and no column may
-- ever hold a recovery phrase, a private key, a wallet password or an encrypted vault.

-- One entry for each address that has signed in. The wallet signs in separately for every account, so nothing here
-- says which accounts belong together.
CREATE TABLE users (
    id uuid PRIMARY KEY,
    address bytea NOT NULL UNIQUE CHECK (octet_length(address) = 20),
    -- Only the day. Whoever does not come back for 90 days is deleted, with everything that belongs to them.
    last_seen_on date NOT NULL DEFAULT current_date
);

CREATE TABLE user_sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    -- SHA-256 of the token. Only the wallet has the token itself.
    token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX user_sessions_by_user ON user_sessions (user_id);

-- Accounts that the indexer looks after.
CREATE TABLE accounts (
    address bytea PRIMARY KEY CHECK (octet_length(address) = 20),
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    followed_since timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX accounts_by_user ON accounts (user_id);

-- Names and settings of a wallet for its other devices. The wallet encrypts them, so nobody can read them here.
CREATE TABLE wallet_metadata (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    version bigint NOT NULL CHECK (version > 0),
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 262144),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notification_preferences (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    incoming boolean NOT NULL DEFAULT true,
    finished boolean NOT NULL DEFAULT true,
    approvals boolean NOT NULL DEFAULT true
);

-- What happened, to notice abuse and mistakes. It names no address, and forgets who it was when they leave.
CREATE TABLE audit_events (
    id uuid PRIMARY KEY,
    user_id uuid REFERENCES users ON DELETE SET NULL,
    kind text NOT NULL CHECK (
        kind IN ('signed_in', 'signed_out', 'signed_out_everywhere', 'metadata_changed', 'data_deleted')
    ),
    happened_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_events_by_time ON audit_events (happened_at);
