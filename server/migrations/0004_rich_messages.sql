-- Chat riche : messages modifiés, réponses, réactions emoji.
ALTER TABLE messages ADD COLUMN edited_at TIMESTAMPTZ NULL;
-- Si le message cité est supprimé, la réponse reste (sans citation).
ALTER TABLE messages ADD COLUMN reply_to_id UUID NULL REFERENCES messages(id) ON DELETE SET NULL;
CREATE INDEX messages_reply_to ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;

CREATE TABLE reactions (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL CHECK (octet_length(emoji) BETWEEN 1 AND 32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id, emoji)
);
