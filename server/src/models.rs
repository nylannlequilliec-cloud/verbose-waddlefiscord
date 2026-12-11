use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Colonnes d'un `User` (table `users` aliasée `u`).
pub const USER_COLS: &str = "u.id, u.username, u.display_name, u.avatar_id, u.accent, u.status, \
     u.custom_status_text, u.custom_status_emoji, u.custom_status_expires_at";

/// Une personne telle que les autres la voient. JSON : {id, username, display_name, avatar_url,
/// accent, status, custom_status}. Un statut « invisible » apparaît « offline » aux autres.
#[derive(Debug, Clone, Default, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    #[sqlx(default)]
    pub avatar_id: Option<Uuid>,
    #[sqlx(default)]
    pub accent: Option<String>,
    /// Statut choisi : online | idle | dnd | invisible.
    #[sqlx(default)]
    pub status: Option<String>,
    #[sqlx(default)]
    pub custom_status_text: Option<String>,
    #[sqlx(default)]
    pub custom_status_emoji: Option<String>,
    #[sqlx(default)]
    pub custom_status_expires_at: Option<DateTime<Utc>>,
    /// Vue de la personne elle-même : son vrai statut (« invisible » compris).
    #[sqlx(skip)]
    pub self_view: bool,
}

/// Statut personnalisé (null s'il a expiré).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CustomStatus {
    pub text: Option<String>,
    pub emoji: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
}

impl CustomStatus {
    pub fn new(text: Option<String>, emoji: Option<String>, expires_at: Option<DateTime<Utc>>) -> Option<Self> {
        if text.is_none() && emoji.is_none() {
            return None;
        }
        Some(CustomStatus { text, emoji, expires_at })
    }

    pub fn live(&self) -> bool {
        self.expires_at.map_or(true, |e| e > Utc::now())
    }
}

impl User {
    /// La même personne, vue par elle-même.
    pub fn me(mut self) -> Self {
        self.self_view = true;
        self
    }

    pub fn raw_status(&self) -> &str {
        self.status.as_deref().unwrap_or("online")
    }

    pub fn invisible(&self) -> bool {
        self.raw_status() == "invisible"
    }

    /// Statut personnalisé enregistré, même expiré.
    pub fn stored_custom_status(&self) -> Option<CustomStatus> {
        CustomStatus::new(
            self.custom_status_text.clone(),
            self.custom_status_emoji.clone(),
            self.custom_status_expires_at,
        )
    }

    pub fn avatar_url(&self) -> Option<String> {
        self.avatar_id.map(|id| format!("/files/{id}/avatar"))
    }
}

impl Serialize for User {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let hidden = self.invisible() && !self.self_view;
        let status = if hidden { "offline" } else { self.raw_status() };
        let custom = if hidden { None } else { self.stored_custom_status().filter(CustomStatus::live) };
        let mut st = s.serialize_struct("User", 7)?;
        st.serialize_field("id", &self.id)?;
        st.serialize_field("username", &self.username)?;
        st.serialize_field("display_name", &self.display_name)?;
        st.serialize_field("avatar_url", &self.avatar_url())?;
        st.serialize_field("accent", &self.accent)?;
        st.serialize_field("status", status)?;
        st.serialize_field("custom_status", &custom)?;
        st.end()
    }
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
    /// Pièces jointes, dans l'ordre d'envoi (remplies par `messages::hydrate`).
    #[sqlx(skip)]
    pub attachments: Vec<Attachment>,
    /// Épinglé dans la discussion.
    #[sqlx(default)]
    pub pinned: bool,
}

/// Fichier envoyé. `url` est relative au serveur : /files/{id}/{nom}.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Attachment {
    pub id: Uuid,
    #[sqlx(skip)]
    pub url: String,
    pub filename: String,
    pub mime: String,
    pub size: i64,
    pub width: Option<i32>,
    pub height: Option<i32>,
    #[serde(skip)]
    #[sqlx(default)]
    pub message_id: Option<Uuid>,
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
    /// Personnes que j'ai bloquées.
    pub blocked: Vec<User>,
}

#[derive(Serialize)]
pub struct SearchHit {
    #[serde(flatten)]
    pub user: User,
    /// none | friend | incoming | outgoing | blocked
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
    /// Peut être vide s'il y a des pièces jointes.
    #[serde(default)]
    pub content: String,
    /// Fichiers envoyés par moi (POST /api/uploads), 10 au plus, jamais encore utilisés.
    #[serde(default)]
    pub attachment_ids: Vec<Uuid>,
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
    /// `statuses` : statut (online | idle | dnd) de chaque personne de `online`.
    Hello { user: &'a User, online: Vec<Uuid>, statuses: std::collections::HashMap<Uuid, String> },
    MessageCreated { message: &'a Message },
    /// Message modifié ou réactions changées : message complet.
    MessageUpdated { message: &'a Message },
    MessageDeleted { conversation_id: Uuid, message_id: Uuid },
    ConversationCreated { conversation: &'a Conversation },
    Typing { conversation_id: Uuid, user_id: Uuid },
    /// status : online | idle | dnd | offline (une personne invisible apparaît offline).
    Presence { user_id: Uuid, online: bool, status: &'a str, custom_status: Option<&'a CustomStatus> },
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
