-- Fichiers envoyés (images, GIF, vidéos, fichiers), pièces jointes, profils et statuts, aperçus de liens.

-- Le fichier est sur le disque du serveur, nommé par son id (128 bits aléatoires : c'est le secret de son URL).
CREATE TABLE uploads (
    id         UUID PRIMARY KEY,
    owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename   TEXT NOT NULL,
    -- Type lu dans les octets du fichier (affiché dans l'app seulement s'il est dans la liste autorisée).
    mime       TEXT NOT NULL,
    size       BIGINT NOT NULL,
    width      INT NULL,
    height     INT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Pièce jointe d'un message. Si le message disparaît par cascade (salon supprimé…), message_id
    -- repasse à NULL avec used = true : le ménage périodique efface alors le fichier.
    message_id UUID NULL REFERENCES messages(id) ON DELETE SET NULL,
    position   SMALLINT NOT NULL DEFAULT 0,
    -- Déjà utilisé (pièce jointe, avatar ou bannière) : ne peut plus être joint à un message.
    used       BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX uploads_message ON uploads(message_id) WHERE message_id IS NOT NULL;
CREATE INDEX uploads_loose ON uploads(created_at) WHERE message_id IS NULL;

-- Profil et statut, visibles par les amis et les membres des mêmes discussions / serveurs.
ALTER TABLE users
    ADD COLUMN bio                      TEXT NULL,
    ADD COLUMN pronouns                 TEXT NULL,
    ADD COLUMN avatar_id                UUID NULL REFERENCES uploads(id) ON DELETE SET NULL,
    ADD COLUMN banner                   JSONB NULL,
    ADD COLUMN accent                   TEXT NULL,
    ADD COLUMN deco                     TEXT NULL,
    ADD COLUMN effect                   TEXT NULL,
    ADD COLUMN custom_deco_code         TEXT NULL,
    ADD COLUMN custom_effect_code       TEXT NULL,
    ADD COLUMN custom_banner_code       TEXT NULL,
    ADD COLUMN status                   TEXT NOT NULL DEFAULT 'online'
        CHECK (status IN ('online', 'idle', 'dnd', 'invisible')),
    ADD COLUMN custom_status_text       TEXT NULL,
    ADD COLUMN custom_status_emoji      TEXT NULL,
    ADD COLUMN custom_status_expires_at TIMESTAMPTZ NULL;

-- Aperçus de liens déjà calculés (24 h), ou échecs (data NULL, 1 h).
CREATE TABLE link_previews (
    url        TEXT PRIMARY KEY,
    data       JSONB NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Réglages internes du serveur (clé de signature des URL du proxy d'images…).
CREATE TABLE server_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
