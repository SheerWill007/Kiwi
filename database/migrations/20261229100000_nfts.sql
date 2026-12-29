-- What a provider says about the NFTs of an account. Like everything else that is public, it is kept for each account, so
-- that it goes away together with the account. It does not say who owns something: only the contract knows that, and the
-- wallet asks it.
CREATE TABLE nft_metadata (
    account bytea NOT NULL REFERENCES accounts ON DELETE CASCADE,
    chain_id bigint NOT NULL REFERENCES networks ON DELETE CASCADE,
    contract bytea NOT NULL CHECK (octet_length(contract) = 20),
    item numeric(78, 0) NOT NULL CHECK (item >= 0),
    standard text NOT NULL CHECK (standard IN ('erc721', 'erc1155')),
    collection text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    -- A list of names and values.
    traits jsonb NOT NULL,
    -- Whether somebody has looked at the collection and vouches for it.
    is_known boolean NOT NULL,
    -- Where the provider keeps its own copies of the picture. Never an address that somebody else has chosen.
    small_copy text,
    large_copy text,
    -- The small one, drawn again by this server as a plain JPEG.
    picture bytea CHECK (octet_length(picture) <= 100000),
    seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account, chain_id, contract, item)
);
