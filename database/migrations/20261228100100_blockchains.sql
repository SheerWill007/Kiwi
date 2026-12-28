-- What the indexer finds on the blockchains. All of it is public anyway. It is kept for each account, so that it goes
-- away together with the account, and nothing is left that says who was here.

-- The API fills in the networks and tokens that Kiwi knows when it starts.
CREATE TABLE networks (
    chain_id bigint PRIMARY KEY CHECK (chain_id > 0),
    name text NOT NULL,
    symbol text NOT NULL,
    is_test boolean NOT NULL,
    -- How far the indexer has got. Empty until it has seen this network.
    indexed_block bigint CHECK (indexed_block >= 0),
    indexed_at timestamptz,
    -- Since when nothing is missing. This moves forward if the indexer was away for too long.
    complete_since timestamptz
);

CREATE TABLE tokens (
    chain_id bigint NOT NULL REFERENCES networks ON DELETE CASCADE,
    address bytea NOT NULL CHECK (octet_length(address) = 20),
    symbol text NOT NULL,
    name text NOT NULL,
    decimals smallint NOT NULL CHECK (decimals BETWEEN 0 AND 36),
    -- On Kiwi's own list. The others come from the lists of other people.
    is_verified boolean NOT NULL,
    -- The name of the list that has it.
    list text,
    PRIMARY KEY (chain_id, address)
);

-- Transactions that a wallet has sent and wants to hear about.
CREATE TABLE transactions (
    account bytea NOT NULL REFERENCES accounts ON DELETE CASCADE,
    chain_id bigint NOT NULL REFERENCES networks ON DELETE CASCADE,
    hash bytea NOT NULL CHECK (octet_length(hash) = 32),
    status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed', 'dropped')),
    block_number bigint,
    -- In the smallest unit of the currency of the network.
    fee numeric(78, 0) CHECK (fee >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account, chain_id, hash)
);

-- Payments, in tokens and in the currency of a network.
CREATE TABLE token_transfers (
    account bytea NOT NULL REFERENCES accounts ON DELETE CASCADE,
    chain_id bigint NOT NULL REFERENCES networks ON DELETE CASCADE,
    block_number bigint NOT NULL,
    block_time timestamptz NOT NULL,
    -- The place of its event in the block. A payment without an event has a negative one.
    position integer NOT NULL,
    -- Empty if a contract paid without leaving a trace of the transaction.
    transaction_hash bytea CHECK (octet_length(transaction_hash) = 32),
    -- Empty for the currency of the network.
    token bytea CHECK (octet_length(token) = 20),
    sender bytea CHECK (octet_length(sender) = 20),
    recipient bytea CHECK (octet_length(recipient) = 20),
    amount numeric(78, 0) NOT NULL CHECK (amount > 0),
    PRIMARY KEY (account, chain_id, block_number, position),
    -- Either of the two can be unknown, and SQL lets an unknown answer pass.
    CHECK (coalesce(sender = account, false) OR coalesce(recipient = account, false))
);

CREATE INDEX token_transfers_by_time ON token_transfers (account, block_time DESC, chain_id, position);
CREATE INDEX token_transfers_by_block ON token_transfers (chain_id, block_number);

-- Contracts that may spend a token of the account.
CREATE TABLE token_approvals (
    account bytea NOT NULL REFERENCES accounts ON DELETE CASCADE,
    chain_id bigint NOT NULL REFERENCES networks ON DELETE CASCADE,
    token bytea NOT NULL CHECK (octet_length(token) = 20),
    spender bytea NOT NULL CHECK (octet_length(spender) = 20),
    block_number bigint NOT NULL,
    approved_at timestamptz NOT NULL,
    PRIMARY KEY (account, chain_id, token, spender)
);

-- The last known amount of the currency of a network. Most networks have no events for payments in their own
-- currency, so the indexer notices them by a change of this number.
CREATE TABLE native_balances (
    account bytea NOT NULL REFERENCES accounts ON DELETE CASCADE,
    chain_id bigint NOT NULL REFERENCES networks ON DELETE CASCADE,
    block_number bigint NOT NULL,
    amount numeric(78, 0) NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (account, chain_id)
);
