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
}

#[derive(Debug, Clone, Serialize)]
pub struct Conversation {
    pub id: Uuid,
    pub name: Option<String>,
    pub is_group: bool,
    pub members: Vec<User>,
    pub last_message: Option<Message>,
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
    ConversationCreated { conversation: &'a Conversation },
    Typing { conversation_id: Uuid, user_id: Uuid },
    Presence { user_id: Uuid, online: bool },
    UserUpdated { user: &'a User },
}

/// Events clients send over the gateway.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientEvent {
    Typing { conversation_id: Uuid },
    Ping,
}
