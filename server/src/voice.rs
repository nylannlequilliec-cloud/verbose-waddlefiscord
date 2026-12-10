//! Appels vocaux et partage d'écran.
//!
//! Le son et la vidéo ne passent PAS par ce serveur : ils passent par LiveKit (serveur média).
//! Fiscord vérifie seulement qui a le droit d'entrer dans quel appel, délivre un « ticket »
//! LiveKit signé (JWT), et dit à tout le monde qui est dans quel appel (pour l'afficher et faire sonner).
//!
//! Un appel = soit une discussion privée / un groupe (on peut appeler, ça sonne chez les autres),
//! soit un salon vocal de serveur (on entre et on sort librement).
use axum::{extract::State, routing::{get, post}, Json, Router};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    models::ServerEvent,
    state::{AppState, VoiceRoom},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/voice/join", post(join))
        .route("/api/voice/leave", post(leave))
        .route("/api/voice/states", get(states))
}

#[derive(Deserialize)]
struct JoinReq {
    /// Id d'une discussion (MP / groupe) ou d'un salon vocal de serveur.
    room_id: Uuid,
}

#[derive(Serialize)]
struct JoinRes {
    url: String,
    token: String,
    room_id: Uuid,
    kind: &'static str,
}

#[derive(Serialize)]
pub struct VoiceStateOut {
    pub room_id: Uuid,
    pub kind: &'static str,
    pub user_ids: Vec<Uuid>,
}

/// Résout ce qu'est `id` pour cet utilisateur et vérifie qu'il a le droit d'y entrer.
async fn resolve(state: &AppState, id: Uuid, user: Uuid) -> AppResult<VoiceRoom> {
    // Discussion privée ou groupe (pas un salon texte de serveur).
    let conv: Option<(Option<Uuid>,)> = sqlx::query_as("SELECT guild_id FROM conversations WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?;
    if let Some((guild,)) = conv {
        if guild.is_some() {
            return Err(AppError::BadRequest("on ne peut pas appeler dans un salon texte : utilise un salon vocal".into()));
        }
        if !crate::routes::is_member(state, id, user).await? {
            return Err(AppError::NotFound);
        }
        return Ok(VoiceRoom { id, guild: None });
    }
    // Salon vocal de serveur.
    let ch: Option<(Uuid, String)> = sqlx::query_as("SELECT guild_id, kind FROM channels WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?;
    let Some((guild, kind)) = ch else { return Err(AppError::NotFound) };
    if kind != "voice" {
        return Err(AppError::BadRequest("ce salon n'est pas un salon vocal".into()));
    }
    crate::guilds::guild_role(&state.db, guild, user).await?; // 404 si pas membre
    Ok(VoiceRoom { id, guild: Some(guild) })
}

/// Qui doit être prévenu des changements d'un appel.
async fn audience(state: &AppState, room: &VoiceRoom) -> Vec<Uuid> {
    let q = match room.guild {
        Some(g) => sqlx::query_scalar("SELECT user_id FROM guild_members WHERE guild_id = $1").bind(g),
        None => sqlx::query_scalar("SELECT user_id FROM conversation_members WHERE conversation_id = $1").bind(room.id),
    };
    q.fetch_all(&state.db).await.unwrap_or_default()
}

fn kind(room: &VoiceRoom) -> &'static str {
    if room.guild.is_some() { "channel" } else { "conv" }
}

pub fn participants(state: &AppState, room: Uuid) -> Vec<Uuid> {
    let mut v: Vec<(Uuid, chrono::DateTime<chrono::Utc>)> = state
        .voice
        .iter()
        .filter(|e| e.value().0.id == room)
        .map(|e| (*e.key(), e.value().1))
        .collect();
    v.sort_by_key(|x| x.1);
    v.into_iter().map(|x| x.0).collect()
}

async fn broadcast(state: &AppState, room: &VoiceRoom) {
    let user_ids = participants(state, room.id);
    let ev = serde_json::to_string(&ServerEvent::VoiceState { room_id: room.id, kind: kind(room), user_ids: &user_ids }).unwrap();
    for u in audience(state, room).await {
        state.send_to_user(u, &ev);
    }
}

/// Retire l'utilisateur de son appel en cours (s'il y en a un) et prévient les autres.
pub async fn drop_user(state: &AppState, user: Uuid) {
    if let Some((_, (room, _))) = state.voice.remove(&user) {
        broadcast(state, &room).await;
    }
}

/// Ticket LiveKit (JWT HS256) : autorise à entrer dans une seule salle, pour 6 heures.
fn livekit_token(key: &str, secret: &str, room: &str, identity: &str, name: &str) -> String {
    let now = chrono::Utc::now().timestamp();
    let header = B64.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let claims = serde_json::json!({
        "iss": key,
        "sub": identity,
        "name": name,
        "nbf": now - 10,
        "exp": now + 6 * 3600,
        "video": {
            "room": room,
            "roomJoin": true,
            "canPublish": true,
            "canSubscribe": true,
            "canPublishData": true
        }
    });
    let payload = B64.encode(claims.to_string());
    let signing = format!("{header}.{payload}");
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepte toute clé");
    mac.update(signing.as_bytes());
    let sig = B64.encode(mac.finalize().into_bytes());
    format!("{signing}.{sig}")
}

async fn join(State(state): State<AppState>, AuthUser(me): AuthUser, Json(req): Json<JoinReq>) -> AppResult<Json<JoinRes>> {
    let Some(lk) = state.livekit.clone() else {
        return Err(AppError::BadRequest("les appels ne sont pas encore activés sur ce serveur".into()));
    };
    if !state.limiter.check(&format!("voice:{me}"), 30, std::time::Duration::from_secs(60)) {
        return Err(AppError::TooMany);
    }
    let room = resolve(&state, req.room_id, me).await?;
    let user = crate::routes::get_user(&state, me).await?;

    // Quitte l'appel précédent s'il est différent.
    let previous = state.voice.get(&me).map(|e| e.value().0.clone());
    if let Some(prev) = previous {
        if prev.id != room.id {
            drop_user(&state, me).await;
        }
    }
    let was_empty = participants(&state, room.id).is_empty();
    state.voice.entry(me).or_insert((room.clone(), chrono::Utc::now()));
    broadcast(&state, &room).await;

    // Premier arrivé dans un appel de discussion : ça sonne chez les autres.
    if was_empty && room.guild.is_none() {
        let ev = serde_json::to_string(&ServerEvent::CallRing { conversation_id: room.id, from: me }).unwrap();
        for u in audience(&state, &room).await.into_iter().filter(|u| *u != me) {
            state.send_to_user(u, &ev);
        }
    }

    let token = livekit_token(&lk.key, &lk.secret, &room.id.to_string(), &me.to_string(), &user.display_name);
    Ok(Json(JoinRes { url: lk.url.clone(), token, room_id: room.id, kind: kind(&room) }))
}

async fn leave(State(state): State<AppState>, AuthUser(me): AuthUser) -> AppResult<axum::http::StatusCode> {
    drop_user(&state, me).await;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// Tous les appels en cours que je peux voir (mes discussions + salons vocaux de mes serveurs).
async fn states(State(state): State<AppState>, AuthUser(me): AuthUser) -> AppResult<Json<Vec<VoiceStateOut>>> {
    let convs: Vec<Uuid> = sqlx::query_scalar("SELECT conversation_id FROM conversation_members WHERE user_id = $1")
        .bind(me)
        .fetch_all(&state.db)
        .await?;
    let guilds: Vec<Uuid> = sqlx::query_scalar("SELECT guild_id FROM guild_members WHERE user_id = $1")
        .bind(me)
        .fetch_all(&state.db)
        .await?;
    let mut rooms: Vec<VoiceRoom> = state.voice.iter().map(|e| e.value().0.clone()).collect();
    rooms.sort_by_key(|r| r.id);
    rooms.dedup_by_key(|r| r.id);
    let out = rooms
        .into_iter()
        .filter(|r| match r.guild { Some(g) => guilds.contains(&g), None => convs.contains(&r.id) })
        .map(|r| VoiceStateOut { room_id: r.id, kind: kind(&r), user_ids: participants(&state, r.id) })
        .collect();
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    #[test]
    fn token_has_three_parts() {
        let t = super::livekit_token("k", "s", "room", "id", "Nom");
        assert_eq!(t.split('.').count(), 3);
    }
}
