//! Appels vocaux et partage d'écran.
//!
//! Le son et la vidéo ne passent PAS par ce serveur : ils passent par LiveKit (serveur média).
//! Fiscord vérifie seulement qui a le droit d'entrer dans quel appel, délivre un « ticket »
//! LiveKit signé (JWT), et dit à tout le monde qui est dans quel appel (pour l'afficher et faire sonner).
//!
//! Un appel = soit une discussion privée / un groupe (on peut appeler, ça sonne chez les autres),
//! soit un salon vocal de serveur (on entre et on sort librement).
//!
//! Source de vérité : LiveKit prévient ce serveur (webhooks) quand quelqu'un entre ou sort
//! vraiment d'une salle. Quand le serveur sort quelqu'un d'un appel (salon supprimé, expulsion…),
//! il le retire aussi de LiveKit (API RoomService) et lui envoie `voice_ended`.
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64},
    Engine,
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    models::ServerEvent,
    routes::ev,
    state::{AppState, VoiceEntry, VoiceRoom},
};

/// Durée de validité d'un ticket d'appel. L'app ne renouvelle pas encore ses tickets ;
/// une personne exclue est de toute façon sortie de LiveKit (RemoveParticipant + webhook).
const TOKEN_SECS: i64 = 6 * 3600;
/// Un webhook « parti » qui ne correspond à aucune session LiveKit connue n'est pris en compte
/// que si l'entrée dans l'appel date d'au moins ce délai (sinon c'est l'écho d'une ancienne session).
const STALE_GRACE_SECS: i64 = 15;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/voice/join", post(join))
        .route("/api/voice/leave", post(leave))
        .route("/api/voice/states", get(states))
        .route("/api/calls", get(recent_calls))
        .route("/api/livekit/webhook", post(webhook))
}

/// Pourquoi le serveur sort quelqu'un d'un appel (champ `reason` de `voice_ended`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// Salon vocal ou serveur supprimé.
    Deleted,
    /// Expulsé ou banni du serveur.
    Kicked,
    /// A quitté le serveur ou le groupe, ou LiveKit l'a perdu.
    Left,
    /// A rejoint un autre appel (peut-être depuis un autre appareil).
    Replaced,
    /// Sorti par un modérateur (déconnecté, ou exclu temporairement).
    Moderated,
}

impl End {
    pub fn as_str(self) -> &'static str {
        match self {
            End::Deleted => "deleted",
            End::Kicked => "kicked",
            End::Left => "left",
            End::Replaced => "replaced",
            End::Moderated => "moderated",
        }
    }
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
struct JoinReq {
    /// Id d'une discussion (MP / groupe) ou d'un salon vocal de serveur.
    room_id: Uuid,
    /// false : rejoindre sans faire sonner les autres (reconnexion après une coupure). Défaut : true.
    #[serde(default = "yes")]
    ring: bool,
}

/// Corps facultatif de /api/voice/leave : ne quitter que si l'on est encore dans cet appel
/// (et, si `sid` est donné, dans cette session LiveKit). Évite qu'un ancien appareil
/// raccroche l'appel qu'on vient de rejoindre ailleurs.
#[derive(Deserialize, Default)]
struct LeaveReq {
    room_id: Option<Uuid>,
    sid: Option<String>,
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

/// Ce que je peux faire dans un appel : parler, partager mon écran / ma caméra.
#[derive(Clone, Copy)]
pub struct Rights {
    pub speak: bool,
    pub stream: bool,
}

/// Résout ce qu'est `id` pour cet utilisateur et vérifie qu'il a le droit d'y entrer.
async fn resolve(state: &AppState, id: Uuid, user: Uuid) -> AppResult<(VoiceRoom, Rights)> {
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
        if crate::routes::dm_blocked(state, id).await? {
            return Err(AppError::ForbiddenMsg("appel impossible avec cette personne".into()));
        }
        return Ok((VoiceRoom { id, guild: None }, Rights { speak: true, stream: true }));
    }
    // Salon vocal de serveur : il faut le voir et pouvoir s'y connecter, et qu'il reste de la place.
    let ch = crate::perms::channel_row(&state.db, id).await?;
    if ch.kind != "voice" {
        return Err(AppError::BadRequest("ce salon n'est pas un salon vocal".into()));
    }
    let (me, p) = crate::perms::in_channel(&state.db, &ch, user).await?;
    if p & crate::perms::VIEW == 0 {
        return Err(AppError::NotFound);
    }
    if me.timed_out() {
        return Err(AppError::ForbiddenMsg("tu es exclu temporairement de ce serveur".into()));
    }
    crate::perms::need(p, crate::perms::CONNECT, "tu n'as pas le droit de rejoindre ce salon vocal")?;
    if ch.user_limit > 0 && p & crate::perms::MOVE_MEMBERS == 0 {
        let inside = participants(state, id);
        if !inside.contains(&user) && inside.len() as i32 >= ch.user_limit {
            return Err(AppError::ForbiddenMsg(format!("salon plein ({} places)", ch.user_limit)));
        }
    }
    let rights = Rights { speak: p & crate::perms::SPEAK != 0 && !me.voice_muted, stream: p & crate::perms::STREAM != 0 };
    Ok((VoiceRoom { id, guild: Some(ch.guild_id) }, rights))
}

/// Sources que LiveKit laisse publier selon mes droits.
fn sources(r: Rights) -> Vec<&'static str> {
    let mut v = Vec::new();
    if r.speak {
        v.push("microphone");
    }
    if r.stream {
        v.extend(["camera", "screen_share", "screen_share_audio"]);
    }
    v
}

/// Micro coupé / rendu par un modérateur pendant l'appel (UpdateParticipant chez LiveKit).
pub async fn set_server_mute(state: &AppState, guild: Uuid, user: Uuid, mute: bool) {
    let room = state.voice.get(&user).filter(|e| e.room.guild == Some(guild)).map(|e| e.room.id);
    let Some(room) = room else { return };
    let rights = match resolve(state, room, user).await {
        Ok((_, r)) => r,
        Err(_) => Rights { speak: false, stream: false },
    };
    let rights = Rights { speak: rights.speak && !mute, ..rights };
    let src: Vec<String> = sources(rights).iter().map(|s| s.to_uppercase()).collect();
    room_service(
        state,
        "UpdateParticipant",
        room,
        serde_json::json!({
            "room": room.to_string(),
            "identity": user.to_string(),
            "permission": { "canSubscribe": true, "canPublish": !src.is_empty(), "canPublishData": true, "canPublishSources": src }
        }),
    );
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
        .filter(|e| e.value().room.id == room)
        .map(|e| (*e.key(), e.value().since))
        .collect();
    v.sort_by_key(|x| x.1);
    v.into_iter().map(|x| x.0).collect()
}

async fn broadcast(state: &AppState, room: &VoiceRoom) {
    let user_ids = participants(state, room.id);
    log_call(state, room, &user_ids).await;
    let e = ev(&ServerEvent::VoiceState { room_id: room.id, kind: kind(room), user_ids: &user_ids });
    state.send_to_users(&audience(state, room).await, &e);
}

/// Tient à jour le journal des appels de discussion (pas les salons vocaux de serveur) :
/// le premier arrivé ouvre l'appel, chaque arrivant s'ajoute aux participants, le dernier qui part le ferme.
/// Appelé avant d'envoyer `voice_state`, pour que les apps qui rechargent l'historique le voient déjà à jour.
async fn log_call(state: &AppState, room: &VoiceRoom, now_in: &[Uuid]) {
    if room.guild.is_some() {
        return;
    }
    let r = if now_in.is_empty() {
        sqlx::query("UPDATE calls SET ended_at = now() WHERE conversation_id = $1 AND ended_at IS NULL")
            .bind(room.id)
            .execute(&state.db)
            .await
    } else {
        sqlx::query(
            "INSERT INTO calls (conversation_id, started_by, participants) VALUES ($1, $2, $3) \
             ON CONFLICT (conversation_id) WHERE ended_at IS NULL \
             DO UPDATE SET participants = ARRAY(SELECT DISTINCT unnest(calls.participants || EXCLUDED.participants))",
        )
        .bind(room.id)
        .bind(now_in[0])
        .bind(now_in)
        .execute(&state.db)
        .await
    };
    if let Err(e) = r {
        tracing::warn!("journal des appels : {e}");
    }
}

/// Au démarrage, plus personne n'est en appel (l'état est en mémoire) : on ferme les appels restés ouverts.
pub async fn close_open_calls(db: &sqlx::PgPool) {
    if let Err(e) = sqlx::query("UPDATE calls SET ended_at = now() WHERE ended_at IS NULL").execute(db).await {
        tracing::warn!("journal des appels : {e}");
    }
}

fn send_ended(state: &AppState, user: Uuid, room_id: Uuid, reason: End) {
    state.send_to_user(user, &ev(&ServerEvent::VoiceEnded { room_id, reason: reason.as_str() }));
}

/// Toutes les apps de l'utilisateur ont fermé leur connexion temps réel : on le sort de son appel
/// et on prévient les autres, sauf si LiveKit l'a vu entrer (webhook) : c'est alors LiveKit qui dira
/// quand il part vraiment (une simple coupure du gateway ne coupe pas l'appel).
pub async fn drop_user(state: &AppState, user: Uuid) {
    if let Some((_, e)) = state.voice.remove_if(&user, |_, e| e.lk_sid.is_none()) {
        broadcast(state, &e.room).await;
    }
}

/// Sort `user` de l'appel `room_id` s'il y est : `voice_ended` pour lui, `voice_state` pour les autres,
/// et sortie de LiveKit. Renvoie true s'il y était.
pub async fn drop_member(state: &AppState, room_id: Uuid, user: Uuid, reason: End) -> bool {
    let Some((_, e)) = state.voice.remove_if(&user, |_, e| e.room.id == room_id) else {
        return false;
    };
    send_ended(state, user, room_id, reason);
    broadcast(state, &e.room).await;
    remove_participant(state, room_id, user);
    true
}

/// Sort `user` de l'appel où il est, quel qu'il soit (déconnexion de partout) : voir `drop_member`.
pub async fn drop_everywhere(state: &AppState, user: Uuid, reason: End) {
    let current = state.voice.get(&user).map(|e| e.room.id);
    if let Some(room_id) = current {
        drop_member(state, room_id, user, reason).await;
    }
}

/// Vide un appel (salon vocal ou serveur supprimé) : `voice_ended` pour chacun, `voice_state` vide,
/// et fermeture de la salle LiveKit (ce qui sort aussi ceux que le serveur ne connaissait pas).
pub async fn drop_room(state: &AppState, room_id: Uuid, reason: End) {
    let users: Vec<Uuid> = state.voice.iter().filter(|e| e.value().room.id == room_id).map(|e| *e.key()).collect();
    let mut room = None;
    for u in users {
        if let Some((_, e)) = state.voice.remove_if(&u, |_, e| e.room.id == room_id) {
            send_ended(state, u, room_id, reason);
            room = Some(e.room);
        }
    }
    if let Some(r) = room {
        broadcast(state, &r).await;
    }
    delete_room(state, room_id);
}

/// `user` n'est plus membre du serveur `guild_id` (expulsé, banni, parti) : on le sort de son
/// appel s'il est dans un salon vocal de ce serveur, et de LiveKit pour tous les salons vocaux du serveur.
pub async fn drop_from_guild(state: &AppState, guild_id: Uuid, user: Uuid, reason: End) {
    let current = state.voice.get(&user).filter(|e| e.room.guild == Some(guild_id)).map(|e| e.room.id);
    if let Some(rid) = current {
        drop_member(state, rid, user, reason).await;
    }
    if state.livekit.is_none() {
        return;
    }
    // Par sécurité (état perdu après un redémarrage, appli modifiée…), sortie de LiveKit partout dans le serveur.
    let voice_channels: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM channels WHERE guild_id = $1 AND kind = 'voice'")
        .bind(guild_id)
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
    for ch in voice_channels.into_iter().filter(|c| Some(*c) != current) {
        remove_participant(state, ch, user);
    }
}

// ---------------------------------------------------------------- LiveKit : jetons et API

/// JWT HS256 signé avec le secret de l'API LiveKit.
fn sign_jwt(secret: &str, claims: &serde_json::Value) -> String {
    let header = B64.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let payload = B64.encode(claims.to_string());
    let signing = format!("{header}.{payload}");
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepte toute clé");
    mac.update(signing.as_bytes());
    let sig = B64.encode(mac.finalize().into_bytes());
    format!("{signing}.{sig}")
}

/// Ticket LiveKit (JWT HS256) : autorise à entrer dans une seule salle.
fn livekit_token(key: &str, secret: &str, room: &str, identity: &str, name: &str, rights: Rights) -> String {
    let now = chrono::Utc::now().timestamp();
    sign_jwt(
        secret,
        &serde_json::json!({
            "iss": key,
            "sub": identity,
            "name": name,
            "nbf": now - 10,
            "exp": now + TOKEN_SECS,
            "video": {
                "room": room,
                "roomJoin": true,
                "canPublish": !sources(rights).is_empty(),
                "canPublishSources": sources(rights),
                "canSubscribe": true,
                "canPublishData": true
            }
        }),
    )
}

/// Jeton d'administration d'une salle (API RoomService), valable 10 minutes.
fn admin_token(key: &str, secret: &str, room: &str) -> String {
    let now = chrono::Utc::now().timestamp();
    sign_jwt(
        secret,
        &serde_json::json!({
            "iss": key,
            "nbf": now - 10,
            "exp": now + 600,
            "video": { "room": room, "roomAdmin": true, "roomCreate": true }
        }),
    )
}

/// Appel de l'API Twirp de LiveKit, en tâche de fond : un échec est journalisé, jamais bloquant.
fn room_service(state: &AppState, method: &'static str, room: Uuid, body: serde_json::Value) {
    let Some(lk) = state.livekit.clone() else { return };
    tokio::spawn(async move {
        let url = format!("{}/twirp/livekit.RoomService/{method}", lk.http_url);
        let token = admin_token(&lk.key, &lk.secret, &room.to_string());
        let res = lk
            .http
            .post(&url)
            .bearer_auth(token)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await;
        match res {
            Ok(r) if r.status().is_success() => tracing::info!("LiveKit {method} {body} : ok"),
            // Personne / salle inconnue : rien à faire.
            Ok(r) if r.status() == reqwest::StatusCode::NOT_FOUND => tracing::debug!("LiveKit {method} {body} : introuvable"),
            Ok(r) => {
                let status = r.status();
                let text = r.text().await.unwrap_or_default();
                tracing::warn!("LiveKit {method} {body} : {status} {}", text.chars().take(200).collect::<String>());
            }
            Err(e) => tracing::warn!("LiveKit {method} injoignable ({url}) : {e}"),
        }
    });
}

/// Sort une personne d'une salle LiveKit (RemoveParticipant).
pub fn remove_participant(state: &AppState, room: Uuid, user: Uuid) {
    room_service(
        state,
        "RemoveParticipant",
        room,
        serde_json::json!({ "room": room.to_string(), "identity": user.to_string() }),
    );
}

/// Ferme une salle LiveKit et en sort tout le monde (DeleteRoom).
pub fn delete_room(state: &AppState, room: Uuid) {
    room_service(state, "DeleteRoom", room, serde_json::json!({ "room": room.to_string() }));
}

/// Adresse HTTP de l'API LiveKit : LIVEKIT_HTTP_URL si défini, sinon LIVEKIT_URL (wss → https, ws → http).
pub fn http_url(ws_url: &str, explicit: Option<&str>) -> String {
    let url = match explicit.map(str::trim).filter(|s| !s.is_empty()) {
        Some(u) => u.to_owned(),
        None => {
            let u = ws_url.trim();
            if let Some(rest) = u.strip_prefix("wss://") {
                format!("https://{rest}")
            } else if let Some(rest) = u.strip_prefix("ws://") {
                format!("http://{rest}")
            } else {
                u.to_owned()
            }
        }
    };
    url.trim_end_matches('/').to_owned()
}

// ---------------------------------------------------------------- routes

async fn join(State(state): State<AppState>, AuthUser(me): AuthUser, Json(req): Json<JoinReq>) -> AppResult<Json<JoinRes>> {
    let Some(lk) = state.livekit.clone() else {
        return Err(AppError::BadRequest("les appels ne sont pas encore activés sur ce serveur".into()));
    };
    if !state.limiter.check(&format!("voice:{me}"), 30, std::time::Duration::from_secs(60)) {
        return Err(AppError::TooMany);
    }
    let (room, rights) = resolve(&state, req.room_id, me).await?;
    let user = crate::routes::get_user(&state, me).await?;

    // Quitte l'appel précédent s'il est différent (y compris sur un autre appareil).
    let previous = state.voice.get(&me).map(|e| e.room.id);
    if let Some(prev) = previous {
        if prev != room.id {
            drop_member(&state, prev, me, End::Replaced).await;
        }
    }
    let was_empty = participants(&state, room.id).is_empty();
    state
        .voice
        .entry(me)
        .or_insert(VoiceEntry { room: room.clone(), since: chrono::Utc::now(), lk_sid: None });
    broadcast(&state, &room).await;

    // Premier arrivé dans un appel de discussion : ça sonne chez les autres (sauf ring: false).
    if req.ring && was_empty && room.guild.is_none() {
        let e = ev(&ServerEvent::CallRing { conversation_id: room.id, from: me });
        for u in audience(&state, &room).await.into_iter().filter(|u| *u != me) {
            state.send_to_user(u, &e);
        }
    }

    let token = livekit_token(&lk.key, &lk.secret, &room.id.to_string(), &me.to_string(), &user.display_name, rights);
    Ok(Json(JoinRes { url: lk.url.clone(), token, room_id: room.id, kind: kind(&room) }))
}

async fn leave(State(state): State<AppState>, AuthUser(me): AuthUser, body: Bytes) -> AppResult<StatusCode> {
    let req: LeaveReq = if body.iter().all(u8::is_ascii_whitespace) {
        LeaveReq::default()
    } else {
        serde_json::from_slice::<Option<LeaveReq>>(&body)
            .map_err(|_| AppError::BadRequest("requête invalide".into()))?
            .unwrap_or_default()
    };
    let current = state.voice.get(&me).map(|e| (e.room.id, e.lk_sid.clone()));
    let Some((room_id, lk_sid)) = current else { return Ok(StatusCode::NO_CONTENT) };
    if req.room_id.is_some_and(|r| r != room_id) {
        return Ok(StatusCode::NO_CONTENT);
    }
    if let (Some(want), Some(have)) = (&req.sid, &lk_sid) {
        if want != have {
            return Ok(StatusCode::NO_CONTENT);
        }
    }
    if let Some((_, e)) = state.voice.remove_if(&me, |_, e| e.room.id == room_id) {
        broadcast(&state, &e.room).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct CallsQuery {
    limit: Option<i64>,
}

#[derive(Serialize, sqlx::FromRow)]
struct CallOut {
    id: Uuid,
    conversation_id: Uuid,
    started_by: Uuid,
    started_at: chrono::DateTime<chrono::Utc>,
    ended_at: Option<chrono::DateTime<chrono::Utc>>,
    participants: Vec<Uuid>,
}

/// Mes derniers appels (discussions dont je fais partie), du plus récent au plus ancien.
async fn recent_calls(State(state): State<AppState>, AuthUser(me): AuthUser, Query(q): Query<CallsQuery>) -> AppResult<Json<Vec<CallOut>>> {
    let limit = q.limit.unwrap_or(40).clamp(1, 100);
    let rows: Vec<CallOut> = sqlx::query_as(
        "SELECT c.id, c.conversation_id, c.started_by, c.started_at, c.ended_at, c.participants \
         FROM calls c JOIN conversation_members m ON m.conversation_id = c.conversation_id AND m.user_id = $1 \
         ORDER BY c.started_at DESC LIMIT $2",
    )
    .bind(me)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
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
    let mut rooms: Vec<VoiceRoom> = state.voice.iter().map(|e| e.value().room.clone()).collect();
    rooms.sort_by_key(|r| r.id);
    rooms.dedup_by_key(|r| r.id);
    let out = rooms
        .into_iter()
        .filter(|r| match r.guild { Some(g) => guilds.contains(&g), None => convs.contains(&r.id) })
        .map(|r| VoiceStateOut { room_id: r.id, kind: kind(&r), user_ids: participants(&state, r.id) })
        .collect();
    Ok(Json(out))
}

// ---------------------------------------------------------------- webhooks LiveKit

#[derive(Deserialize, Default)]
struct LkRoom {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize, Default)]
struct LkParticipant {
    #[serde(default)]
    identity: String,
    #[serde(default)]
    sid: String,
}

/// Événement webhook LiveKit (JSON protobuf, champs en camelCase ; seuls ceux utiles ici).
#[derive(Deserialize)]
struct WebhookEvent {
    event: String,
    #[serde(default)]
    room: Option<LkRoom>,
    #[serde(default)]
    participant: Option<LkParticipant>,
}

fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    B64.decode(s.trim_end_matches('=')).ok()
}

/// Vérifie l'en-tête Authorization d'un webhook LiveKit : JWT HS256 signé avec le secret de l'API,
/// émis par notre clé, encore valable, dont la revendication `sha256` est l'empreinte (base64) du corps.
fn verify_webhook(key: &str, secret: &str, auth: &str, body: &[u8], now: i64) -> Result<(), &'static str> {
    let token = auth.trim();
    let token = token.strip_prefix("Bearer ").unwrap_or(token).trim();
    let mut parts = token.split('.');
    let (Some(h), Some(p), Some(s), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err("jeton absent ou malformé");
    };
    let header: serde_json::Value =
        b64url_decode(h).and_then(|b| serde_json::from_slice(&b).ok()).ok_or("en-tête illisible")?;
    if header["alg"] != "HS256" {
        return Err("algorithme refusé");
    }
    let sig = b64url_decode(s).ok_or("signature illisible")?;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| "secret invalide")?;
    mac.update(h.as_bytes());
    mac.update(b".");
    mac.update(p.as_bytes());
    mac.verify_slice(&sig).map_err(|_| "signature fausse")?;
    let claims: serde_json::Value =
        b64url_decode(p).and_then(|b| serde_json::from_slice(&b).ok()).ok_or("revendications illisibles")?;
    if claims["iss"].as_str() != Some(key) {
        return Err("clé d'API inconnue");
    }
    let exp = claims["exp"].as_i64().ok_or("expiration absente")?;
    if now > exp + 60 {
        return Err("jeton expiré");
    }
    if claims["nbf"].as_i64().is_some_and(|nbf| nbf > now + 60) {
        return Err("jeton pas encore valable");
    }
    let expected = STANDARD.encode(Sha256::digest(body));
    if claims["sha256"].as_str() != Some(expected.as_str()) {
        return Err("empreinte du corps différente");
    }
    Ok(())
}

async fn webhook(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> StatusCode {
    let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    let verdict = match &state.livekit {
        Some(lk) => verify_webhook(&lk.key, &lk.secret, auth, &body, chrono::Utc::now().timestamp()),
        None => Err("appels désactivés"),
    };
    if let Err(why) = verdict {
        if state.limiter.check("lk-webhook-refused", 20, std::time::Duration::from_secs(60)) {
            tracing::warn!("webhook LiveKit refusé : {why}");
        }
        return StatusCode::UNAUTHORIZED;
    }
    let event: WebhookEvent = match serde_json::from_slice(&body) {
        Ok(e) => e,
        Err(e) => {
            tracing::warn!("webhook LiveKit illisible : {e}");
            return StatusCode::BAD_REQUEST;
        }
    };
    handle_webhook(&state, event).await;
    StatusCode::OK
}

async fn handle_webhook(state: &AppState, event: WebhookEvent) {
    let room = event.room.unwrap_or_default();
    // Nos salles s'appellent comme l'id de l'appel ; le reste ne nous concerne pas.
    let Ok(room_id) = Uuid::parse_str(&room.name) else { return };
    let p = event.participant.unwrap_or_default();
    let user = Uuid::parse_str(&p.identity).ok();
    tracing::debug!("webhook LiveKit : {} salle {room_id} participant {:?}", event.event, user);
    match (event.event.as_str(), user) {
        ("participant_joined", Some(u)) => lk_joined(state, room_id, u, p.sid).await,
        ("participant_left" | "participant_connection_aborted", Some(u)) => lk_left(state, room_id, u, &p.sid).await,
        ("room_finished", _) => lk_room_finished(state, room_id).await,
        _ => {}
    }
}

fn stale(e: &VoiceEntry) -> bool {
    (chrono::Utc::now() - e.since).num_seconds() >= STALE_GRACE_SECS
}

/// Quelqu'un est vraiment entré dans une salle LiveKit.
async fn lk_joined(state: &AppState, room_id: Uuid, user: Uuid, sid: String) {
    if let Some(mut e) = state.voice.get_mut(&user) {
        if e.room.id == room_id {
            e.lk_sid = Some(sid);
            return;
        }
        // Déjà dans un autre appel : un seul appel à la fois (ancien appareil qui se reconnecte…).
        drop(e);
        tracing::info!("{user} entre dans {room_id} alors qu'il est dans un autre appel : sorti de LiveKit");
        remove_participant(state, room_id, user);
        return;
    }
    match resolve(state, room_id, user).await {
        // Présent dans LiveKit mais inconnu ici (redémarrage du serveur, reconnexion) : on l'ajoute.
        Ok((room, _)) => {
            state
                .voice
                .entry(user)
                .or_insert(VoiceEntry { room: room.clone(), since: chrono::Utc::now(), lk_sid: Some(sid) });
            broadcast(state, &room).await;
        }
        Err(AppError::Internal(e)) => tracing::warn!("webhook LiveKit : {e}"),
        // N'a plus le droit d'y être (expulsé avec un ancien ticket…) : dehors.
        Err(_) => {
            tracing::info!("{user} n'a plus accès à {room_id} : sorti de LiveKit");
            remove_participant(state, room_id, user);
        }
    }
}

/// LiveKit a perdu quelqu'un (raccroché, réseau coupé, appli fermée…).
async fn lk_left(state: &AppState, room_id: Uuid, user: Uuid, sid: &str) {
    let removed = state.voice.remove_if(&user, |_, e| {
        e.room.id == room_id
            && match &e.lk_sid {
                Some(s) => s == sid,
                None => stale(e),
            }
    });
    if let Some((_, e)) = removed {
        send_ended(state, user, room_id, End::Left);
        broadcast(state, &e.room).await;
    }
}

/// La salle LiveKit est fermée (vide depuis un moment, ou supprimée) : plus personne dedans.
async fn lk_room_finished(state: &AppState, room_id: Uuid) {
    let users: Vec<Uuid> = state.voice.iter().filter(|e| e.value().room.id == room_id).map(|e| *e.key()).collect();
    let mut room = None;
    for u in users {
        // Une entrée toute récente sans session LiveKit : la personne est en train d'arriver.
        if let Some((_, e)) = state.voice.remove_if(&u, |_, e| e.room.id == room_id && (e.lk_sid.is_some() || stale(e))) {
            send_ended(state, u, room_id, End::Left);
            room = Some(e.room);
        }
    }
    if let Some(r) = room {
        broadcast(state, &r).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_has_three_parts() {
        let t = livekit_token("k", "s", "room", "id", "Nom", Rights { speak: true, stream: false });
        assert_eq!(t.split('.').count(), 3);
    }

    #[test]
    fn http_url_from_ws() {
        assert_eq!(http_url("wss://lk.example.org/", None), "https://lk.example.org");
        assert_eq!(http_url("ws://127.0.0.1:7880", None), "http://127.0.0.1:7880");
        assert_eq!(http_url("wss://lk.example.org", Some("http://livekit:7880/")), "http://livekit:7880");
        assert_eq!(http_url("wss://lk.example.org", Some("  ")), "https://lk.example.org");
    }

    fn webhook_auth(key: &str, secret: &str, body: &[u8], exp: i64) -> String {
        let sha = STANDARD.encode(Sha256::digest(body));
        sign_jwt(secret, &serde_json::json!({ "iss": key, "exp": exp, "nbf": exp - 300, "sha256": sha }))
    }

    #[test]
    fn webhook_signature() {
        let (key, secret) = ("cle", "un-secret-tres-long-0123456789abcdef0123");
        let body = br#"{"event":"participant_left","room":{"name":"x"}}"#;
        let now = 1_700_000_000;
        let good = webhook_auth(key, secret, body, now + 300);
        assert_eq!(verify_webhook(key, secret, &good, body, now), Ok(()));
        assert_eq!(verify_webhook(key, secret, &format!("Bearer {good}"), body, now), Ok(()));
        // Corps modifié, mauvais secret, mauvaise clé, expiré, absent.
        assert!(verify_webhook(key, secret, &good, br#"{"event":"room_finished"}"#, now).is_err());
        assert!(verify_webhook(key, "autre-secret-tres-long-0123456789abcdef", &good, body, now).is_err());
        assert!(verify_webhook("autre", secret, &good, body, now).is_err());
        assert!(verify_webhook(key, secret, &good, body, now + 3600).is_err());
        assert!(verify_webhook(key, secret, "", body, now).is_err());
        assert!(verify_webhook(key, secret, "a.b.c", body, now).is_err());
    }
}
