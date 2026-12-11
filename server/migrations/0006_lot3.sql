-- Lot 3 : blocages, et serveurs façon Discord (rôles et permissions, catégories, salons privés,
-- mode lent, limite de places en vocal, surnoms, exclusions temporaires, micro coupé par un modo,
-- journal d'audit, emojis du serveur, messages épinglés, icône / bannière / description).

-- Blocages : la personne bloquée ne peut plus m'écrire en privé, m'appeler ni me demander en ami.
CREATE TABLE blocks (
    blocker_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);
CREATE INDEX blocks_blocked ON blocks(blocked_id);

-- Serveur : apparence et droits de @everyone (bits : voir server/src/perms.rs).
ALTER TABLE guilds
    ADD COLUMN description    TEXT NOT NULL DEFAULT '',
    ADD COLUMN icon_id        UUID NULL REFERENCES uploads(id) ON DELETE SET NULL,
    ADD COLUMN icon_url       TEXT NULL,
    ADD COLUMN banner_id      UUID NULL REFERENCES uploads(id) ON DELETE SET NULL,
    ADD COLUMN banner_url     TEXT NULL,
    ADD COLUMN everyone_perms BIGINT NOT NULL DEFAULT 526843;

-- Rôles personnalisés (le propriétaire et les admins « de base » restent au-dessus de tous).
CREATE TABLE roles (
    id          UUID PRIMARY KEY,
    guild_id    UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    color       TEXT NULL,
    perms       BIGINT NOT NULL DEFAULT 0,
    -- 1 = le plus bas (juste au-dessus de @everyone).
    position    INT NOT NULL,
    hoist       BOOLEAN NOT NULL DEFAULT false,
    mentionable BOOLEAN NOT NULL DEFAULT true,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX roles_guild ON roles(guild_id, position);

CREATE TABLE member_roles (
    guild_id UUID NOT NULL,
    user_id  UUID NOT NULL,
    role_id  UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (guild_id, user_id, role_id),
    FOREIGN KEY (guild_id, user_id) REFERENCES guild_members(guild_id, user_id) ON DELETE CASCADE
);

ALTER TABLE guild_members
    ADD COLUMN nick          TEXT NULL,
    ADD COLUMN timeout_until TIMESTAMPTZ NULL,
    ADD COLUMN voice_muted   BOOLEAN NOT NULL DEFAULT false;

-- Salons : catégories, mode lent, limite de places (vocal).
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_kind_check;
ALTER TABLE channels
    ADD CONSTRAINT channels_kind_check CHECK (kind IN ('text', 'voice', 'category')),
    ADD COLUMN parent_id     UUID NULL REFERENCES channels(id) ON DELETE SET NULL,
    ADD COLUMN slowmode_secs INT NOT NULL DEFAULT 0,
    ADD COLUMN user_limit    INT NOT NULL DEFAULT 0;

-- Droits par salon (ou par catégorie, hérités par ses salons) : pour un rôle (target_id = id du rôle,
-- ou id du serveur pour @everyone) ou pour une personne.
CREATE TABLE channel_overwrites (
    channel_id  UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('role', 'member')),
    target_id   UUID NOT NULL,
    allow       BIGINT NOT NULL DEFAULT 0,
    deny        BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (channel_id, target_kind, target_id)
);

-- Journal d'audit : qui a fait quoi sur le serveur.
CREATE TABLE audit_log (
    id          UUID PRIMARY KEY,
    guild_id    UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    actor_id    UUID NULL REFERENCES users(id) ON DELETE SET NULL,
    action      TEXT NOT NULL,
    target_id   UUID NULL,
    target_name TEXT NOT NULL DEFAULT '',
    details     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_guild ON audit_log(guild_id, created_at DESC);

-- Emojis du serveur (utilisables par ses membres partout, « Nitro » offert).
CREATE TABLE guild_emojis (
    id         UUID PRIMARY KEY,
    guild_id   UUID NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    file_id    UUID NULL REFERENCES uploads(id) ON DELETE SET NULL,
    url        TEXT NOT NULL,
    created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (guild_id, name)
);

-- Messages épinglés.
ALTER TABLE messages
    ADD COLUMN pinned_at TIMESTAMPTZ NULL,
    ADD COLUMN pinned_by UUID NULL REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX messages_pinned ON messages(conversation_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;


-- Réactions avec un emoji de serveur : « <:nom:uuid> » (jusqu'à 72 octets).
ALTER TABLE reactions DROP CONSTRAINT IF EXISTS reactions_emoji_check;
ALTER TABLE reactions ADD CONSTRAINT reactions_emoji_check CHECK (octet_length(emoji) BETWEEN 1 AND 80);
