//! Chat riche : modifier / supprimer un message, réactions emoji, et « hydratation »
//! des messages (citation de la réponse + réactions groupées) en requêtes groupées.
use std::{collections::HashMap, time::Duration};

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch, put},
    Json, Router,
};
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    perms,
    models::{Message, ReactionGroup, ReplyRef, ServerEvent},
    routes::{clean, ev, is_blank, is_member, member_ids},
    state::AppState,
};

/// Colonnes d'un message (à passer à `hydrate` ensuite).
pub const MSG_COLS: &str = "id, conversation_id, author_id, content, created_at, edited_at, reply_to_id, (pinned_at IS NOT NULL) AS pinned";
const MAX_PINS: i64 = 50;
const MAX_EMOJIS_PER_MESSAGE: i64 = 20;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/messages/{id}", patch(edit_message).delete(delete_message))
        .route("/api/messages/{id}/reactions/{emoji}", put(add_reaction).delete(remove_reaction))
        .route("/api/messages/{id}/pin", put(pin).delete(unpin))
        .route("/api/conversations/{id}/pins", get(list_pins))
}

/// Remplit `reply_to`, `reactions` et `attachments` : 3 requêtes au total, quel que soit le nombre de messages.
pub async fn hydrate(state: &AppState, msgs: &mut [Message]) -> AppResult<()> {
    if msgs.is_empty() {
        return Ok(());
    }
    let reply_ids: Vec<Uuid> = msgs.iter().filter_map(|m| m.reply_to_id).collect();
    if !reply_ids.is_empty() {
        let refs: HashMap<Uuid, ReplyRef> = sqlx::query_as::<_, ReplyRef>(
            "SELECT id, author_id, left(content, 120) AS content FROM messages WHERE id = ANY($1)",
        )
        .bind(&reply_ids)
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(|r| (r.id, r))
        .collect();
        for m in msgs.iter_mut() {
            m.reply_to = m.reply_to_id.and_then(|id| refs.get(&id).cloned());
        }
    }
    let ids: Vec<Uuid> = msgs.iter().map(|m| m.id).collect();
    let rows: Vec<(Uuid, String, Vec<Uuid>)> = sqlx::query_as(
        "SELECT message_id, emoji, array_agg(user_id ORDER BY created_at, user_id)
         FROM reactions WHERE message_id = ANY($1)
         GROUP BY message_id, emoji ORDER BY min(created_at), emoji",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let mut by_msg: HashMap<Uuid, Vec<ReactionGroup>> = HashMap::new();
    for (mid, emoji, user_ids) in rows {
        by_msg.entry(mid).or_default().push(ReactionGroup { emoji, user_ids });
    }
    for m in msgs.iter_mut() {
        m.reactions = by_msg.remove(&m.id).unwrap_or_default();
    }
    crate::uploads::hydrate_attachments(state, msgs).await
}

/// Un message complet (citation + réactions).
pub async fn load_message(state: &AppState, id: Uuid) -> AppResult<Message> {
    let m = sqlx::query_as::<_, Message>(&format!("SELECT {MSG_COLS} FROM messages WHERE id = $1"))
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let mut one = [m];
    hydrate(state, &mut one).await?;
    let [m] = one;
    Ok(m)
}

async fn broadcast(state: &AppState, conv: Uuid, e: &ServerEvent<'_>) -> AppResult<()> {
    let payload = ev(e);
    for m in member_ids(state, conv).await? {
        state.send_to_user(m, &payload);
    }
    Ok(())
}

async fn broadcast_updated(state: &AppState, msg: &Message) -> AppResult<()> {
    broadcast(state, msg.conversation_id, &ServerEvent::MessageUpdated { message: msg }).await
}

/// (discussion, auteur, serveur éventuel) ; 404 si le message n'existe pas ou si je ne vois pas la discussion.
async fn message_ctx(state: &AppState, id: Uuid, uid: Uuid) -> AppResult<(Uuid, Uuid, Option<Uuid>)> {
    let row: (Uuid, Uuid, Option<Uuid>) = sqlx::query_as(
        "SELECT m.conversation_id, m.author_id, c.guild_id FROM messages m
         JOIN conversations c ON c.id = m.conversation_id WHERE m.id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if !is_member(state, row.0, uid).await? {
        return Err(AppError::NotFound);
    }
    Ok(row)
}

#[derive(Deserialize)]
pub struct EditMessageReq {
    pub content: String,
}

/// Valide le texte d'un message (mêmes règles à l'envoi et à la modification).
pub fn check_content(raw: &str) -> AppResult<String> {
    let content = clean(raw);
    if is_blank(&content) {
        return Err(AppError::BadRequest("message vide".into()));
    }
    if content.chars().count() > 4000 {
        return Err(AppError::BadRequest("4000 caractères maximum".into()));
    }
    Ok(content)
}

async fn edit_message(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<EditMessageReq>,
) -> AppResult<Json<Message>> {
    if !state.limiter.check(&format!("edit:{uid}"), 30, Duration::from_secs(10)) {
        return Err(AppError::TooMany);
    }
    let (_, author, _) = message_ctx(&state, id, uid).await?;
    if author != uid {
        return Err(AppError::ForbiddenMsg("tu ne peux modifier que tes messages".into()));
    }
    // Un message avec pièces jointes peut n'avoir aucun texte.
    let content = match check_content(&req.content) {
        Err(_) if is_blank(&clean(&req.content)) && has_attachments(&state, id).await? => String::new(),
        r => r?,
    };
    let changed = sqlx::query("UPDATE messages SET content = $1, edited_at = now() WHERE id = $2 AND content <> $1")
        .bind(&content)
        .bind(id)
        .execute(&state.db)
        .await?
        .rows_affected()
        > 0;
    let msg = load_message(&state, id).await?;
    if changed {
        broadcast_updated(&state, &msg).await?;
    }
    Ok(Json(msg))
}

async fn delete_message(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let (conv, author, guild) = message_ctx(&state, id, uid).await?;
    if author != uid {
        // Dans un salon, ceux qui ont « Gérer les messages » modèrent.
        let allowed = match guild {
            Some(_) => chan_perms(&state, conv, uid).await? & perms::MANAGE_MESSAGES != 0,
            None => false,
        };
        if !allowed {
            return Err(AppError::ForbiddenMsg("tu ne peux supprimer que tes messages".into()));
        }
    }
    let mut tx = state.db.begin().await?;
    let files: Vec<Uuid> = sqlx::query_scalar("DELETE FROM uploads WHERE message_id = $1 RETURNING id")
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
    let n = sqlx::query("DELETE FROM messages WHERE id = $1").bind(id).execute(&mut *tx).await?.rows_affected();
    tx.commit().await?;
    crate::uploads::remove_files(&state, &files).await;
    if n > 0 {
        broadcast(&state, conv, &ServerEvent::MessageDeleted { conversation_id: conv, message_id: id }).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn has_attachments(state: &AppState, id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM uploads WHERE message_id = $1)")
        .bind(id)
        .fetch_one(&state.db)
        .await?)
}

/// Un emoji : 1 à 32 octets, sans lettres, espaces ni caractères de contrôle, et pas du simple ASCII ;
/// ou un emoji de serveur `<:nom:id>`.
fn valid_emoji(e: &str) -> bool {
    if let Some(inner) = e.strip_prefix("<:").and_then(|x| x.strip_suffix('>')) {
        return match inner.split_once(':') {
            Some((name, id)) => {
                (2..=32).contains(&name.len()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && Uuid::parse_str(id).is_ok()
            }
            None => false,
        };
    }
    (1..=32).contains(&e.len())
        && !e.is_ascii()
        && !e.chars().any(|c| c.is_alphabetic() || c.is_whitespace() || c.is_control())
}

/// Mes droits dans la discussion : tout (discussion privée / groupe) ou ceux du salon.
async fn chan_perms(state: &AppState, conv: Uuid, uid: Uuid) -> AppResult<i64> {
    match perms::channel_of_conv(&state.db, conv).await? {
        Some(ch) => Ok(perms::in_channel(&state.db, &ch, uid).await?.1),
        None => Ok(perms::ALL & !perms::ADMIN),
    }
}

async fn react(state: &AppState, uid: Uuid, id: Uuid, emoji: &str, add: bool) -> AppResult<Json<Message>> {
    if !state.limiter.check(&format!("react:{uid}"), 40, Duration::from_secs(10)) {
        return Err(AppError::TooMany);
    }
    if !valid_emoji(emoji) {
        return Err(AppError::BadRequest("réaction invalide : un emoji seulement".into()));
    }
    let (conv, _, guild) = message_ctx(state, id, uid).await?;
    if add && guild.is_some() {
        let p = chan_perms(state, conv, uid).await?;
        // Comme Discord : sans « Ajouter des réactions », on peut seulement rejoindre une réaction existante.
        if p & perms::REACT == 0 {
            let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM reactions WHERE message_id = $1 AND emoji = $2)")
                .bind(id)
                .bind(emoji)
                .fetch_one(&state.db)
                .await?;
            if !exists || p & perms::VIEW == 0 || p == perms::VIEW {
                return Err(AppError::ForbiddenMsg("tu n'as pas le droit de réagir ici".into()));
            }
        }
    }
    let changed = if add {
        let (present, distinct): (bool, i64) = sqlx::query_as(
            "SELECT bool_or(emoji = $2) IS TRUE, count(DISTINCT emoji) FROM reactions WHERE message_id = $1",
        )
        .bind(id)
        .bind(emoji)
        .fetch_one(&state.db)
        .await?;
        if !present && distinct >= MAX_EMOJIS_PER_MESSAGE {
            return Err(AppError::BadRequest(format!("{MAX_EMOJIS_PER_MESSAGE} réactions différentes maximum")));
        }
        sqlx::query("INSERT INTO reactions (message_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
            .bind(id)
            .bind(uid)
            .bind(emoji)
            .execute(&state.db)
            .await?
            .rows_affected()
    } else {
        sqlx::query("DELETE FROM reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3")
            .bind(id)
            .bind(uid)
            .bind(emoji)
            .execute(&state.db)
            .await?
            .rows_affected()
    } > 0;
    let msg = load_message(state, id).await?;
    if changed {
        broadcast_updated(state, &msg).await?;
    }
    Ok(Json(msg))
}

async fn add_reaction(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((id, emoji)): Path<(Uuid, String)>,
) -> AppResult<Json<Message>> {
    react(&state, uid, id, &emoji, true).await
}

async fn remove_reaction(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((id, emoji)): Path<(Uuid, String)>,
) -> AppResult<Json<Message>> {
    react(&state, uid, id, &emoji, false).await
}

// ---------------------------------------------------------------- épingles

async fn set_pin(state: &AppState, uid: Uuid, id: Uuid, on: bool) -> AppResult<Json<Message>> {
    let (conv, _, guild) = message_ctx(state, id, uid).await?;
    if let Some(g) = guild {
        if chan_perms(state, conv, uid).await? & perms::MANAGE_MESSAGES == 0 {
            return Err(AppError::ForbiddenMsg("il faut « Gérer les messages » pour épingler".into()));
        }
        let _ = g;
    }
    if on {
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM messages WHERE conversation_id = $1 AND pinned_at IS NOT NULL")
            .bind(conv)
            .fetch_one(&state.db)
            .await?;
        if n >= MAX_PINS {
            return Err(AppError::BadRequest(format!("{MAX_PINS} messages épinglés maximum")));
        }
    }
    let changed = sqlx::query(if on {
        "UPDATE messages SET pinned_at = now(), pinned_by = $2 WHERE id = $1 AND pinned_at IS NULL"
    } else {
        "UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = $1 AND pinned_at IS NOT NULL AND $2::uuid IS NOT NULL"
    })
    .bind(id)
    .bind(uid)
    .execute(&state.db)
    .await?
    .rows_affected()
        > 0;
    let msg = load_message(state, id).await?;
    if changed {
        broadcast_updated(state, &msg).await?;
        if let Some(g) = guild {
            let excerpt: String = msg.content.chars().take(60).collect();
            crate::guilds::audit(state, g, uid, if on { "message_pin" } else { "message_unpin" }, Some(id), &excerpt, serde_json::json!({ "conversation_id": conv })).await;
        }
    }
    Ok(Json(msg))
}

async fn pin(State(state): State<AppState>, AuthUser(uid): AuthUser, Path(id): Path<Uuid>) -> AppResult<Json<Message>> {
    set_pin(&state, uid, id, true).await
}

async fn unpin(State(state): State<AppState>, AuthUser(uid): AuthUser, Path(id): Path<Uuid>) -> AppResult<Json<Message>> {
    set_pin(&state, uid, id, false).await
}

/// Messages épinglés d'une discussion, du plus récemment épinglé au plus ancien.
async fn list_pins(State(state): State<AppState>, AuthUser(uid): AuthUser, Path(conv): Path<Uuid>) -> AppResult<Json<Vec<Message>>> {
    if !is_member(&state, conv, uid).await? {
        return Err(AppError::Forbidden);
    }
    let mut msgs = sqlx::query_as::<_, Message>(&format!(
        "SELECT {MSG_COLS} FROM messages WHERE conversation_id = $1 AND pinned_at IS NOT NULL ORDER BY pinned_at DESC LIMIT {MAX_PINS}"
    ))
    .bind(conv)
    .fetch_all(&state.db)
    .await?;
    hydrate(&state, &mut msgs).await?;
    Ok(Json(msgs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emojis() {
        assert!(valid_emoji("👍"));
        assert!(valid_emoji("<:pog_chat:2f1c4b8e-0000-4000-8000-000000000001>"));
        assert!(!valid_emoji("<:é:2f1c4b8e-0000-4000-8000-000000000001>"));
        assert!(!valid_emoji("<:pog:pas-un-id>"));
        assert!(!valid_emoji("abc"));
    }
}
