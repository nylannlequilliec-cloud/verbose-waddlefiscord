use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Message {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub author_id: Uuid,
    pub content: String,
    pub created_at: DateTime<Utc>,
    /// Date de la dernière modification (null si jamais modifié).
    #[sqlx(default)]
    pub edited_at: Option<DateTime<Utc>>,
    #[sqlx(default)]
    #[serde(skip)]
    pub reply_to_id: Option<Uuid>,
    /// Message auquel celui-ci répond (rempli par `messages::hydrate`).
    #[sqlx(skip)]
    pub reply_to: Option<ReplyRef>,
    /// Réactions groupées par emoji (remplies par `messages::hydrate`).
    #[sqlx(skip)]
    pub reactions: Vec<ReactionGroup>,
}

/// Aperçu du message cité dans une réponse (contenu tronqué à 120 caractères).
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReplyRef {
    pub id: Uuid,
    pub author_id: Uuid,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReactionGroup {
    pub emoji: String,
    pub user_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Conversation {
    pub id: Uuid,
    pub name: Option<String>,
    pub is_group: bool,
    pub members: Vec<User>,
    pub last_message: Option<Message>,
    pub unread: i64,
    /// Toujours false (ancien groupe « Général » automatique), gardé pour les clients existants.
    pub is_default: bool,
}

#[derive(Deserialize)]
pub struct RegisterReq {
    pub username: String,
    pub display_name: Option<String>,
    pub password: String,
    pub invite: String,
}

#[derive(Deserialize)]
pub struct LoginReq {
    pub username: String,
    pub password: String,
}

#[derive(Serialize)]
pub struct AuthResp {
    pub token: String,
    pub user: User,
}

#[derive(Deserialize)]
pub struct PasswordReq {
    pub current: String,
    pub new: String,
}

#[derive(Deserialize)]
pub struct FriendReq {
    pub username: String,
}

#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: String,
}

#[derive(Serialize)]
pub struct Friends {
    pub friends: Vec<User>,
    pub incoming: Vec<User>,
    pub outgoing: Vec<User>,
}

#[derive(Serialize)]
pub struct SearchHit {
    #[serde(flatten)]
    pub user: User,
    /// none | friend | incoming | outgoing
    pub relation: &'static str,
}

/// Nombre maximum de personnes dans un groupe (créateur compris).
pub const MAX_GROUP_MEMBERS: usize = 25;

#[derive(Deserialize)]
pub struct AddMembersReq {
    pub member_ids: Vec<Uuid>,
}

#[derive(Deserialize)]
pub struct RenameReq {
    pub name: String,
}

#[derive(Deserialize)]
pub struct UpdateMeReq {
    pub display_name: String,
}

#[derive(Deserialize)]
pub struct CreateConversationReq {
    pub member_ids: Vec<Uuid>,
    pub name: Option<String>,
}

#[derive(Deserialize)]
pub struct SendMessageReq {
    pub content: String,
    /// Répondre à un message de la même discussion.
    #[serde(default)]
    pub reply_to_id: Option<Uuid>,
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    pub before: Option<DateTime<Utc>>,
    pub limit: Option<i64>,
}

/// Events pushed to clients over the WebSocket gateway.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerEvent<'a> {
    Hello { user: &'a User, online: Vec<Uuid> },
    MessageCreated { message: &'a Message },
    /// Message modifié ou réactions changées : message complet.
    MessageUpdated { message: &'a Message },
    MessageDeleted { conversation_id: Uuid, message_id: Uuid },
    ConversationCreated { conversation: &'a Conversation },
    Typing { conversation_id: Uuid, user_id: Uuid },
    Presence { user_id: Uuid, online: bool },
    UserUpdated { user: &'a User },
    FriendsChanged,
    ConversationRemoved { conversation_id: Uuid },
    /// Un serveur a changé (salons, nom, membres, rôles…) : le client refait GET /api/guilds.
    GuildsChanged { guild_id: Uuid },
    /// Je ne fais plus partie de ce serveur (parti, expulsé, banni, ou serveur supprimé).
    GuildRemoved { guild_id: Uuid },
    /// Qui est dans un appel (discussion ou salon vocal). Liste vide = appel terminé.
    VoiceState { room_id: Uuid, kind: &'static str, user_ids: &'a [Uuid] },
    /// Quelqu'un lance un appel dans une discussion dont je fais partie : ça sonne.
    CallRing { conversation_id: Uuid, from: Uuid },
    /// Le serveur m'a sorti de l'appel `room_id` (et de LiveKit) : l'app raccroche si c'est son appel.
    /// reason : "deleted" (salon / serveur supprimé), "kicked" (expulsé ou banni),
    /// "left" (j'ai quitté le serveur / le groupe, ou LiveKit m'a perdu),
    /// "replaced" (j'ai rejoint un autre appel, peut-être depuis un autre appareil).
    VoiceEnded { room_id: Uuid, reason: &'static str },
}

/// Events clients send over the gateway.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientEvent {
    Typing { conversation_id: Uuid },
    Ping,
}
