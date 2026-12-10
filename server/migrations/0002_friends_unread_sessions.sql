-- Amis : une ligne par paire (user_low < user_high), en attente ou acceptée.
CREATE TABLE friendships (
    user_low     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_high    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requested_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted     BOOLEAN NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_low, user_high),
    CHECK (user_low < user_high)
);
CREATE INDEX friendships_high ON friendships(user_high);

-- Messages non lus.
ALTER TABLE conversation_members ADD COLUMN last_read_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Sessions : on ne stocke plus que l'empreinte SHA-256 du jeton, et elles expirent.
DELETE FROM sessions;
ALTER TABLE sessions ADD COLUMN last_used_at TIMESTAMPTZ NOT NULL DEFAULT now();
