-- Which websites and apps a wallet is connected with, as one list for each of its devices. The wallet encrypts them, so
-- nobody can read here what somebody uses. Each device only ever writes its own list.
CREATE TABLE connected_dapps (
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    -- Made up by the device, and it says nothing about it.
    device uuid NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 65536),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, device)
);

CREATE INDEX connected_dapps_by_time ON connected_dapps (updated_at);
