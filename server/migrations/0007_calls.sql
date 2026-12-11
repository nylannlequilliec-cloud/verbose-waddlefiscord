-- Journal des appels de discussion (MP / groupe) : une ligne par appel, ouverte quand le premier
-- arrive, fermée quand le dernier part. Sert aux « Derniers appels » et aux appels manqués.
CREATE TABLE calls (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    started_by      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at        TIMESTAMPTZ NULL,
    -- Tous ceux qui sont passés dans l'appel (même brièvement).
    participants    UUID[] NOT NULL DEFAULT '{}'
);
-- Un seul appel ouvert par discussion.
CREATE UNIQUE INDEX calls_open ON calls (conversation_id) WHERE ended_at IS NULL;
CREATE INDEX calls_conv_time ON calls (conversation_id, started_at DESC);
