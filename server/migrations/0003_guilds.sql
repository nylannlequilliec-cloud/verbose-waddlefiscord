-- Serveurs façon Discord (« guilds » dans le code) : membres, salons, invitations, bannissements.
-- Un salon texte possède sa propre ligne `conversations` (guild_id non nul) : messages, non-lus,
-- « écrit… » et temps réel réutilisent le code des discussions.

CREATE TABLE guilds (
    id         UUID PRIMARY KEY,
    name       TEXT NOT NULL,
    owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE conversations ADD COLUMN guild_id UUID NULL REFERENCES guilds(id) ON DELETE CASCADE;
CREATE INDEX conversations_guild ON conversations(guild_id) WHERE guild_id IS NOT NULL;

CREATE TABLE guild_members (
    guild_id  UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role      TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id, user_id)
);
CREATE INDEX guild_members_user ON guild_members(user_id);

CREATE TABLE channels (
    id              UUID PRIMARY KEY,
    guild_id        UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    topic           TEXT NOT NULL DEFAULT '',
    kind            TEXT NOT NULL CHECK (kind IN ('text', 'voice')),
    position        INT NOT NULL DEFAULT 0,
    conversation_id UUID NULL REFERENCES conversations(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX channels_guild ON channels(guild_id, position);

CREATE TABLE invites (
    code       TEXT PRIMARY KEY,
    guild_id   UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NULL,
    max_uses   INT NULL,
    uses       INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invites_guild ON invites(guild_id);

CREATE TABLE bans (
    guild_id   UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    banned_by  UUID NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id, user_id)
);

-- Fin du groupe par défaut « Général » : supprimé s'il est vide, sinon groupe normal.
-- Aucun message n'est supprimé.
DELETE FROM conversations c
WHERE c.is_default AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id);
UPDATE conversations SET is_default = false WHERE is_default;
