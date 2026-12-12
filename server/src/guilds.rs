//! Serveurs façon Discord (« guilds ») : membres, rôles et permissions (voir `perms`), catégories et salons,
//! salons privés, mode lent, invitations, bannissements, exclusions temporaires, journal d'audit.
//!
//! Un salon texte = une ligne `conversations` (guild_id non nul) dont les membres sont ceux qui
//! voient le salon (`sync_members`) : messages, non-lus, « écrit… » et temps réel passent par les
//! routes des discussions sans rien changer.
use std::{collections::HashMap, time::Duration};

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use rand::Rng;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    models::{ServerEvent, User, USER_COLS},
    perms::{self, Member, Overwrite},
    routes::{ev, get_user, share_presence},
    state::AppState,
    voice::{self, End},
};

const HOUR: Duration = Duration::from_secs(3600);
const MAX_GUILDS_PER_USER: i64 = 50;
const MAX_CHANNELS_PER_GUILD: i64 = 80;
const DEFAULT_INVITE_AGE_SECS: i64 = 7 * 24 * 3600;
const MAX_INVITE_AGE_SECS: i64 = 30 * 24 * 3600;
const MAX_TIMEOUT_SECS: i64 = 28 * 24 * 3600;
const MAX_SLOWMODE_SECS: i32 = 6 * 3600;
/// Pas de 0/O ni 1/I : codes faciles à recopier.
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/guilds", get(list_guilds).post(create_guild))
        .route("/api/guilds/{id}", patch(update_guild).delete(delete_guild))
        .route("/api/guilds/{id}/members", get(list_members))
        .route("/api/guilds/{id}/members/me", delete(leave_guild))
        .route("/api/guilds/{id}/members/{user_id}", patch(update_member).delete(kick_member))
        .route("/api/guilds/{id}/members/{user_id}/disconnect", post(disconnect_member))
        .route("/api/guilds/{id}/bans", get(list_bans))
        .route("/api/guilds/{id}/bans/{user_id}", put(ban_member).delete(unban_member))
        .route("/api/guilds/{id}/channels", post(create_channel))
        .route("/api/guilds/{id}/channels/order", put(order_channels))
        .route("/api/channels/{id}", patch(update_channel).delete(delete_channel))
        .route("/api/channels/{id}/overwrites/{target_id}", put(put_overwrite).delete(delete_overwrite))
        .route("/api/guilds/{id}/invites", get(list_invites).post(create_invite))
        .route("/api/invites/{code}", get(preview_invite).post(join_invite).delete(revoke_invite))
        .route("/api/guilds/{id}/audit-log", get(audit_log))
}

// ---------------------------------------------------------------- modèles

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Channel {
    pub id: Uuid,
    pub guild_id: Uuid,
    pub name: String,
    pub topic: String,
    /// "text" | "voice" | "category"
    pub kind: String,
    pub position: i32,
    pub conversation_id: Option<Uuid>,
    pub unread: i64,
    pub parent_id: Option<Uuid>,
    pub slowmode_secs: i32,
    pub user_limit: i32,
    /// Mes droits dans ce salon (bits de `perms`).
    #[sqlx(skip)]
    pub perms: i64,
    /// Droits du salon (envoyés seulement à ceux qui peuvent les modifier).
    #[sqlx(skip)]
    pub overwrites: Vec<Overwrite>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct RoleOut {
    pub id: Uuid,
    pub guild_id: Uuid,
    pub name: String,
    pub color: Option<String>,
    pub perms: i64,
    pub position: i32,
    pub hoist: bool,
    pub mentionable: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Emoji {
    pub id: Uuid,
    pub guild_id: Uuid,
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Guild {
    pub id: Uuid,
    pub name: String,
    pub owner_id: Uuid,
    /// "owner" | "admin" | "member"
    pub my_role: String,
    pub member_count: i64,
    pub description: String,
    pub icon_url: Option<String>,
    pub banner_url: Option<String>,
    pub everyone_perms: i64,
    pub timeout_until: Option<DateTime<Utc>>,
    pub nick: Option<String>,
    /// Mes droits dans le serveur.
    #[sqlx(skip)]
    pub my_perms: i64,
    /// Mon rang (rôle le plus haut) : je n'agis que sur ce qui est strictement en dessous.
    #[sqlx(skip)]
    pub my_rank: i64,
    #[sqlx(skip)]
    pub my_roles: Vec<Uuid>,
    #[sqlx(skip)]
    pub channels: Vec<Channel>,
    #[sqlx(skip)]
    pub roles: Vec<RoleOut>,
    #[sqlx(skip)]
    pub emojis: Vec<Emoji>,
}

#[derive(Serialize)]
pub struct GuildMember {
    pub user: User,
    pub role: String,
    pub nick: Option<String>,
    pub roles: Vec<Uuid>,
    pub timeout_until: Option<DateTime<Utc>>,
    pub voice_muted: bool,
    pub joined_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Invite {
    pub code: String,
    pub guild_id: Uuid,
    pub created_by: Uuid,
    pub expires_at: Option<DateTime<Utc>>,
    pub max_uses: Option<i32>,
    pub uses: i32,
}

#[derive(Serialize)]
pub struct InvitePreview {
    pub code: String,
    pub guild_id: Uuid,
    pub guild_name: String,
    pub member_count: i64,
    pub already_member: bool,
    pub icon_url: Option<String>,
    pub description: String,
}

#[derive(Deserialize)]
pub struct NameReq {
    pub name: String,
}

#[derive(Deserialize)]
pub struct CreateChannelReq {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub parent_id: Option<Uuid>,
}

/// Absent → None ; `null` → Some(None) ; valeur → Some(Some(v)).
pub fn double_option<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
pub struct UpdateChannelReq {
    pub name: Option<String>,
    pub topic: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub parent_id: Option<Option<Uuid>>,
    pub slowmode_secs: Option<i32>,
    pub user_limit: Option<i32>,
}

#[derive(Deserialize)]
pub struct UpdateGuildReq {
    pub name: Option<String>,
    pub description: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub icon_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "double_option")]
    pub banner_id: Option<Option<Uuid>>,
    pub everyone_perms: Option<i64>,
}

#[derive(Deserialize)]
pub struct UpdateMemberReq {
    /// Rôle de base : "owner" (transfert) | "admin" | "member". Propriétaire seulement.
    pub role: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub nick: Option<Option<String>>,
    /// Liste complète des rôles personnalisés de la personne.
    pub roles: Option<Vec<Uuid>>,
    /// Exclusion temporaire : durée en secondes, ou `null` / 0 pour la lever.
    #[serde(default, deserialize_with = "double_option")]
    pub timeout_secs: Option<Option<i64>>,
    /// Micro coupé par un modérateur (dans tous les salons vocaux du serveur).
    pub mute: Option<bool>,
}

#[derive(Deserialize)]
pub struct CreateInviteReq {
    /// Absent : 7 jours. `null` ou 0 : n'expire jamais. Sinon 60 s à 30 jours.
    #[serde(default, deserialize_with = "double_option")]
    pub max_age_secs: Option<Option<i64>>,
    /// Absent, `null` ou 0 : illimité. Sinon 1 à 1000.
    pub max_uses: Option<i32>,
}

#[derive(Deserialize)]
pub struct OrderItem {
    pub id: Uuid,
    pub position: i32,
    #[serde(default)]
    pub parent_id: Option<Uuid>,
}

#[derive(Deserialize)]
pub struct OverwriteReq {
    /// "role" (id d'un rôle, ou id du serveur pour @everyone) | "member"
    pub kind: String,
    pub allow: i64,
    pub deny: i64,
}

#[derive(Deserialize)]
pub struct AuditQuery {
    pub limit: Option<i64>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct AuditEntry {
    pub id: Uuid,
    pub actor_id: Option<Uuid>,
    pub action: String,
    pub target_id: Option<Uuid>,
    pub target_name: String,
    pub details: Value,
    pub created_at: DateTime<Utc>,
}

// ---------------------------------------------------------------- journal d'audit

/// Note une action dans le journal du serveur (un échec est journalisé, jamais bloquant).
pub async fn audit(state: &AppState, gid: Uuid, actor: Uuid, action: &str, target: Option<Uuid>, target_name: &str, details: Value) {
    let r = sqlx::query(
        "INSERT INTO audit_log (id, guild_id, actor_id, action, target_id, target_name, details) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::new_v4())
    .bind(gid)
    .bind(actor)
    .bind(action)
    .bind(target)
    .bind(target_name.chars().take(100).collect::<String>())
    .bind(details)
    .execute(&state.db)
    .await;
    if let Err(e) = r {
        tracing::warn!("journal d'audit : {e}");
    }
}

async fn user_name(state: &AppState, id: Uuid) -> String {
    sqlx::query_scalar("SELECT display_name FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
}

// ---------------------------------------------------------------- chargement

/// Mes serveurs (ou un seul), avec leurs salons visibles, rôles, emojis, mes droits et mes non-lus.
async fn load_guilds(state: &AppState, uid: Uuid, only: Option<Uuid>) -> AppResult<Vec<Guild>> {
    let mut guilds = sqlx::query_as::<_, Guild>(
        "SELECT g.id, g.name, g.owner_id, gm.role AS my_role,
                (SELECT count(*) FROM guild_members x WHERE x.guild_id = g.id) AS member_count,
                g.description, g.icon_url, g.banner_url, g.everyone_perms, gm.timeout_until, gm.nick
         FROM guilds g JOIN guild_members gm ON gm.guild_id = g.id AND gm.user_id = $1
         WHERE $2::uuid IS NULL OR g.id = $2
         ORDER BY gm.joined_at, g.id",
    )
    .bind(uid)
    .bind(only)
    .fetch_all(&state.db)
    .await?;
    if guilds.is_empty() {
        return Ok(guilds);
    }
    let ids: Vec<Uuid> = guilds.iter().map(|g| g.id).collect();
    let roles = sqlx::query_as::<_, RoleOut>(
        "SELECT id, guild_id, name, color, perms, position, hoist, mentionable FROM roles
         WHERE guild_id = ANY($1) ORDER BY position DESC",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let mine: Vec<(Uuid, Uuid)> =
        sqlx::query_as("SELECT guild_id, role_id FROM member_roles WHERE user_id = $1 AND guild_id = ANY($2)")
            .bind(uid)
            .bind(&ids)
            .fetch_all(&state.db)
            .await?;
    let emojis = sqlx::query_as::<_, Emoji>(
        "SELECT id, guild_id, name, url FROM guild_emojis WHERE guild_id = ANY($1) ORDER BY created_at",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let channels = sqlx::query_as::<_, Channel>(
        "SELECT ch.id, ch.guild_id, ch.name, ch.topic, ch.kind, ch.position, ch.conversation_id,
                COALESCE((SELECT count(*) FROM messages m
                          JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = $2
                          WHERE m.conversation_id = ch.conversation_id AND m.author_id <> $2
                            AND m.created_at > cm.last_read_at), 0) AS unread,
                ch.parent_id, ch.slowmode_secs, ch.user_limit
         FROM channels ch WHERE ch.guild_id = ANY($1)
         ORDER BY ch.position, ch.created_at",
    )
    .bind(&ids)
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    let ows = perms::overwrites(&state.db, &ids).await?;
    let mut by_guild: HashMap<Uuid, Vec<Channel>> = HashMap::new();
    for ch in channels {
        by_guild.entry(ch.guild_id).or_default().push(ch);
    }
    for g in guilds.iter_mut() {
        g.roles = roles.iter().filter(|r| r.guild_id == g.id).cloned().collect();
        g.emojis = emojis.iter().filter(|e| e.guild_id == g.id).cloned().collect();
        g.my_roles = mine.iter().filter(|(gid, _)| *gid == g.id).map(|(_, r)| *r).collect();
        let my = g.roles.iter().filter(|r| g.my_roles.contains(&r.id));
        let (rp, top) = my.fold((0i64, 0i64), |(p, t), r| (p | r.perms, t.max(r.position as i64)));
        let me = Member {
            guild_id: g.id,
            user_id: uid,
            base: g.my_role.clone(),
            roles: g.my_roles.clone(),
            perms: perms::guild_perms(&g.my_role, g.everyone_perms, rp),
            rank: perms::rank_of(&g.my_role, top),
            timeout_until: g.timeout_until,
            voice_muted: false,
        };
        g.my_perms = me.perms;
        g.my_rank = me.rank.min(1 << 40);
        let manager = me.has(perms::MANAGE_CHANNELS) || me.has(perms::MANAGE_ROLES);
        let mut list = by_guild.remove(&g.id).unwrap_or_default();
        let parents: HashMap<Uuid, Option<Uuid>> = list.iter().map(|c| (c.id, c.parent_id)).collect();
        for ch in list.iter_mut() {
            let parent = ch.parent_id.filter(|p| parents.contains_key(p));
            let merged = perms::merged(parent.and_then(|p| ows.get(&p)).map(|v| v.as_slice()), ows.get(&ch.id).map(|v| v.as_slice()));
            ch.perms = perms::channel_perms(&me, &merged);
            if manager {
                ch.overwrites = ows.get(&ch.id).cloned().unwrap_or_default();
            }
        }
        // Salons invisibles retirés ; une catégorie reste si on la voit ou si elle contient un salon visible.
        let visible: Vec<Uuid> = list.iter().filter(|c| c.kind != "category" && c.perms & perms::VIEW != 0).map(|c| c.id).collect();
        let kept_parents: Vec<Uuid> = list
            .iter()
            .filter(|c| visible.contains(&c.id))
            .filter_map(|c| c.parent_id)
            .collect();
        list.retain(|c| {
            if c.kind == "category" {
                c.perms & perms::VIEW != 0 || kept_parents.contains(&c.id) || manager
            } else {
                c.perms & perms::VIEW != 0
            }
        });
        g.channels = list;
    }
    Ok(guilds)
}

async fn load_guild(state: &AppState, gid: Uuid, uid: Uuid) -> AppResult<Guild> {
    load_guilds(state, uid, Some(gid)).await?.pop().ok_or(AppError::NotFound)
}

async fn load_channel(state: &AppState, cid: Uuid, uid: Uuid) -> AppResult<Channel> {
    let gid: Uuid = sqlx::query_scalar("SELECT guild_id FROM channels WHERE id = $1")
        .bind(cid)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    load_guild(state, gid, uid).await?.channels.into_iter().find(|c| c.id == cid).ok_or(AppError::NotFound)
}

async fn guild_member_ids(state: &AppState, gid: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar("SELECT user_id FROM guild_members WHERE guild_id = $1")
        .bind(gid)
        .fetch_all(&state.db)
        .await?)
}

/// Prévient tous les membres qu'il faut recharger les serveurs.
pub async fn notify_guild(state: &AppState, gid: Uuid) -> AppResult<()> {
    let e = ev(&ServerEvent::GuildsChanged { guild_id: gid });
    for m in guild_member_ids(state, gid).await? {
        state.send_to_user(m, &e);
    }
    Ok(())
}

fn send_removed(state: &AppState, gid: Uuid, user: Uuid) {
    state.send_to_user(user, &ev(&ServerEvent::GuildRemoved { guild_id: gid }));
}

/// Recalcule qui voit chaque salon texte (rôles, salons privés…) et met à jour les membres de
/// leurs conversations : on garde les lignes existantes (et donc les « lu jusqu'à »).
pub async fn sync_members(state: &AppState, gid: Uuid) -> AppResult<()> {
    let members = perms::all_members(&state.db, gid).await?;
    let channels: Vec<(Uuid, Option<Uuid>, Uuid)> = sqlx::query_as(
        "SELECT id, parent_id, conversation_id FROM channels WHERE guild_id = $1 AND kind = 'text' AND conversation_id IS NOT NULL",
    )
    .bind(gid)
    .fetch_all(&state.db)
    .await?;
    let ows = perms::overwrites(&state.db, &[gid]).await?;
    for (cid, parent, conv) in channels {
        let merged = perms::merged(parent.and_then(|p| ows.get(&p)).map(|v| v.as_slice()), ows.get(&cid).map(|v| v.as_slice()));
        let want: Vec<Uuid> = members.iter().filter(|m| perms::channel_perms(m, &merged) & perms::VIEW != 0).map(|m| m.user_id).collect();
        sqlx::query(
            "INSERT INTO conversation_members (conversation_id, user_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING",
        )
        .bind(conv)
        .bind(&want)
        .execute(&state.db)
        .await?;
        sqlx::query("DELETE FROM conversation_members WHERE conversation_id = $1 AND NOT (user_id = ANY($2))")
            .bind(conv)
            .bind(&want)
            .execute(&state.db)
            .await?;
    }
    Ok(())
}

// ---------------------------------------------------------------- validation

fn guild_name(raw: &str) -> AppResult<String> {
    let name: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
    let name = name.trim().to_owned();
    if !(1..=40).contains(&name.chars().count()) {
        return Err(AppError::BadRequest("nom du serveur : 1 à 40 caractères".into()));
    }
    Ok(name)
}

/// Salon texte : minuscules, espaces → tirets (« Mon Salon » → « mon-salon »).
/// Salon vocal / catégorie : espaces simplifiés, casse conservée (« Vocal »).
fn channel_name(raw: &str, kind: &str) -> AppResult<String> {
    let s: String = raw.trim().trim_start_matches('#').chars().filter(|c| !c.is_control()).collect();
    let words = s.split_whitespace();
    let name = if kind == "text" {
        words.map(str::to_lowercase).collect::<Vec<_>>().join("-")
    } else {
        words.collect::<Vec<_>>().join(" ")
    };
    if !(1..=32).contains(&name.chars().count()) {
        return Err(AppError::BadRequest("nom du salon : 1 à 32 caractères".into()));
    }
    Ok(name)
}

fn new_code() -> String {
    let mut rng = rand::thread_rng();
    (0..8).map(|_| CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())] as char).collect()
}

async fn check_guild_limit(state: &AppState, uid: Uuid) -> AppResult<()> {
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM guild_members WHERE user_id = $1")
        .bind(uid)
        .fetch_one(&state.db)
        .await?;
    if n >= MAX_GUILDS_PER_USER {
        return Err(AppError::BadRequest(format!("{MAX_GUILDS_PER_USER} serveurs maximum")));
    }
    Ok(())
}

/// Ne peut donner que des droits qu'on a soi-même (sauf propriétaire / admin).
pub fn check_grant(me: &Member, bits: i64) -> AppResult<()> {
    if bits & !perms::ALL != 0 {
        return Err(AppError::BadRequest("permissions inconnues".into()));
    }
    if !me.is_admin() && bits & !me.perms != 0 {
        return Err(AppError::ForbiddenMsg("tu ne peux pas donner des droits que tu n'as pas".into()));
    }
    Ok(())
}

/// Image envoyée par moi (icône, bannière, emoji) : renvoie son adresse publique.
pub async fn own_image(state: &AppState, uid: Uuid, id: Uuid) -> AppResult<String> {
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT mime, filename FROM uploads WHERE id = $1 AND owner_id = $2 AND message_id IS NULL")
            .bind(id)
            .bind(uid)
            .fetch_optional(&state.db)
            .await?;
    match row {
        Some((m, f)) if m.starts_with("image/") && crate::uploads::is_inline(&m) => {
            sqlx::query("UPDATE uploads SET used = true WHERE id = $1").bind(id).execute(&state.db).await?;
            Ok(crate::uploads::file_url(id, &f))
        }
        _ => Err(AppError::BadRequest("image introuvable (png, jpeg, webp, gif ou avif envoyée par toi)".into())),
    }
}

// ---------------------------------------------------------------- salons (helpers SQL)

/// Crée un salon (et, pour un salon texte, sa conversation ; ses membres sont posés par `sync_members`).
async fn insert_channel(conn: &mut PgConnection, gid: Uuid, name: &str, kind: &str, position: i32, parent: Option<Uuid>) -> AppResult<Uuid> {
    let conv = if kind == "text" {
        let c = Uuid::new_v4();
        sqlx::query("INSERT INTO conversations (id, name, is_group, guild_id) VALUES ($1, $2, true, $3)")
            .bind(c)
            .bind(name)
            .bind(gid)
            .execute(&mut *conn)
            .await?;
        Some(c)
    } else {
        None
    };
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO channels (id, guild_id, name, kind, position, conversation_id, parent_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(gid)
    .bind(name)
    .bind(kind)
    .bind(position)
    .bind(conv)
    .bind(parent)
    .execute(&mut *conn)
    .await?;
    Ok(id)
}

/// Ajoute un membre au serveur (ses salons : `sync_members` après la transaction).
/// Renvoie false s'il était déjà membre.
async fn add_member(conn: &mut PgConnection, gid: Uuid, uid: Uuid, role: &str) -> AppResult<bool> {
    let n = sqlx::query("INSERT INTO guild_members (guild_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
        .bind(gid)
        .bind(uid)
        .bind(role)
        .execute(&mut *conn)
        .await?
        .rows_affected();
    Ok(n > 0)
}

/// Retire un membre du serveur et des conversations de ses salons. Renvoie true s'il était membre.
async fn remove_member(conn: &mut PgConnection, gid: Uuid, uid: Uuid) -> AppResult<bool> {
    let n = sqlx::query("DELETE FROM guild_members WHERE guild_id = $1 AND user_id = $2")
        .bind(gid)
        .bind(uid)
        .execute(&mut *conn)
        .await?
        .rows_affected();
    sqlx::query(
        "DELETE FROM conversation_members WHERE user_id = $2
         AND conversation_id IN (SELECT id FROM conversations WHERE guild_id = $1)",
    )
    .bind(gid)
    .bind(uid)
    .execute(&mut *conn)
    .await?;
    Ok(n > 0)
}

// ---------------------------------------------------------------- serveurs

async fn list_guilds(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<Vec<Guild>>> {
    Ok(Json(load_guilds(&state, uid, None).await?))
}

async fn create_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Json(req): Json<NameReq>,
) -> AppResult<Json<Guild>> {
    let name = guild_name(&req.name)?;
    check_guild_limit(&state, uid).await?;
    if !state.limiter.check(&format!("guild-create:{uid}"), 10, HOUR) {
        return Err(AppError::TooMany);
    }
    let gid = Uuid::new_v4();
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO guilds (id, name, owner_id) VALUES ($1, $2, $3)")
        .bind(gid)
        .bind(&name)
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    add_member(&mut tx, gid, uid, "owner").await?;
    // Comme Discord : une catégorie « Salons textuels » et une « Salons vocaux ».
    let texts = insert_channel(&mut tx, gid, "Salons textuels", "category", 0, None).await?;
    let voices = insert_channel(&mut tx, gid, "Salons vocaux", "category", 1, None).await?;
    insert_channel(&mut tx, gid, "général", "text", 0, Some(texts)).await?;
    insert_channel(&mut tx, gid, "Vocal", "voice", 0, Some(voices)).await?;
    tx.commit().await?;
    sync_members(&state, gid).await?;
    audit(&state, gid, uid, "guild_create", Some(gid), &name, json!({})).await;
    notify_guild(&state, gid).await?;
    Ok(Json(load_guild(&state, gid, uid).await?))
}

/// PATCH /api/guilds/{id} : nom, description, icône, bannière (gérer le serveur), droits de @everyone (gérer les rôles).
async fn update_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<UpdateGuildReq>,
) -> AppResult<Json<Guild>> {
    let me = perms::member(&state.db, gid, uid).await?;
    let mut changes = serde_json::Map::new();
    if req.name.is_some() || req.description.is_some() || req.icon_id.is_some() || req.banner_id.is_some() {
        me.need(perms::MANAGE_GUILD)?;
    }
    if let Some(raw) = &req.name {
        let name = guild_name(raw)?;
        sqlx::query("UPDATE guilds SET name = $1 WHERE id = $2").bind(&name).bind(gid).execute(&state.db).await?;
        changes.insert("name".into(), json!(name));
    }
    if let Some(raw) = &req.description {
        let d: String = raw.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(300).collect();
        sqlx::query("UPDATE guilds SET description = $1 WHERE id = $2").bind(d.trim()).bind(gid).execute(&state.db).await?;
        changes.insert("description".into(), json!(d.trim()));
    }
    for (field, val) in [("icon", req.icon_id), ("banner", req.banner_id)] {
        let Some(v) = val else { continue };
        let url = match v {
            Some(id) => Some(own_image(&state, uid, id).await?),
            None => None,
        };
        sqlx::query(&format!("UPDATE guilds SET {field}_id = $1, {field}_url = $2 WHERE id = $3"))
            .bind(v)
            .bind(&url)
            .bind(gid)
            .execute(&state.db)
            .await?;
        changes.insert(field.into(), json!(url.is_some()));
    }
    if let Some(bits) = req.everyone_perms {
        me.need(perms::MANAGE_ROLES)?;
        check_grant(&me, bits)?;
        // @everyone ne peut pas recevoir « Administrateur ».
        let bits = bits & !perms::ADMIN;
        sqlx::query("UPDATE guilds SET everyone_perms = $1 WHERE id = $2").bind(bits).bind(gid).execute(&state.db).await?;
        changes.insert("everyone_perms".into(), json!(bits));
        sync_members(&state, gid).await?;
    }
    if !changes.is_empty() {
        let name: String = sqlx::query_scalar("SELECT name FROM guilds WHERE id = $1").bind(gid).fetch_one(&state.db).await?;
        audit(&state, gid, uid, "guild_update", Some(gid), &name, Value::Object(changes)).await;
        notify_guild(&state, gid).await?;
    }
    Ok(Json(load_guild(&state, gid, uid).await?))
}

async fn delete_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = perms::member(&state.db, gid, uid).await?;
    if !me.is_owner() {
        return Err(AppError::ForbiddenMsg("seul le propriétaire peut supprimer le serveur".into()));
    }
    let members = guild_member_ids(&state, gid).await?;
    let voice_channels: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM channels WHERE guild_id = $1 AND kind = 'voice'")
        .bind(gid)
        .fetch_all(&state.db)
        .await?;
    // Cascade : salons, conversations des salons (et leurs messages), membres, rôles, invitations, bannis…
    sqlx::query("DELETE FROM guilds WHERE id = $1").bind(gid).execute(&state.db).await?;
    for ch in voice_channels {
        voice::drop_room(&state, ch, End::Deleted).await;
    }
    for m in members {
        send_removed(&state, gid, m);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- membres

async fn list_members(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<Json<Vec<GuildMember>>> {
    perms::member(&state.db, gid, uid).await?;
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(flatten)]
        user: User,
        role: String,
        nick: Option<String>,
        timeout_until: Option<DateTime<Utc>>,
        voice_muted: bool,
        joined_at: DateTime<Utc>,
        roles: Vec<Uuid>,
    }
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT {USER_COLS}, gm.role, gm.nick, gm.timeout_until, gm.voice_muted, gm.joined_at,
                COALESCE(array_agg(mr.role_id) FILTER (WHERE mr.role_id IS NOT NULL), '{{}}') AS roles
         FROM guild_members gm
         JOIN users u ON u.id = gm.user_id
         LEFT JOIN member_roles mr ON mr.guild_id = gm.guild_id AND mr.user_id = gm.user_id
         WHERE gm.guild_id = $1
         GROUP BY u.id, gm.guild_id, gm.user_id
         ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
                  lower(COALESCE(gm.nick, u.display_name)), u.username"
    ))
    .bind(gid)
    .fetch_all(&state.db)
    .await?;
    let now = Utc::now();
    Ok(Json(
        rows.into_iter()
            .map(|r| GuildMember {
                user: User { self_view: r.user.id == uid, ..r.user },
                role: r.role,
                nick: r.nick,
                roles: r.roles,
                timeout_until: r.timeout_until.filter(|t| *t > now),
                voice_muted: r.voice_muted,
                joined_at: r.joined_at,
            })
            .collect(),
    ))
}

async fn leave_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<StatusCode> {
    let me = perms::member(&state.db, gid, uid).await?;
    if me.is_owner() {
        return Err(AppError::BadRequest("tu es propriétaire : transfère ou supprime le serveur".into()));
    }
    let mut tx = state.db.begin().await?;
    remove_member(&mut tx, gid, uid).await?;
    tx.commit().await?;
    voice::drop_from_guild(&state, gid, uid, End::Left).await;
    send_removed(&state, gid, uid);
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn clean_nick(raw: &str) -> AppResult<Option<String>> {
    let s: String = raw.chars().filter(|c| !c.is_control()).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() {
        return Ok(None);
    }
    if s.chars().count() > 32 {
        return Err(AppError::BadRequest("surnom : 32 caractères maximum".into()));
    }
    Ok(Some(s))
}

/// PATCH /api/guilds/{id}/members/{user} : rôle de base, surnom, rôles, exclusion temporaire, micro coupé.
async fn update_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
    Json(req): Json<UpdateMemberReq>,
) -> AppResult<StatusCode> {
    let me = perms::member(&state.db, gid, uid).await?;
    let them = perms::member(&state.db, gid, target).await?;
    let name = user_name(&state, target).await;
    let mut resync = false;

    if let Some(raw) = &req.role {
        if !me.is_owner() {
            return Err(AppError::ForbiddenMsg("seul le propriétaire nomme les admins".into()));
        }
        if target == uid {
            return Err(AppError::BadRequest("tu ne peux pas changer ton propre rôle".into()));
        }
        let new_role = match raw.as_str() {
            "owner" | "admin" | "member" => raw.as_str(),
            _ => return Err(AppError::BadRequest("rôle inconnu".into())),
        };
        let mut tx = state.db.begin().await?;
        sqlx::query("UPDATE guild_members SET role = $3 WHERE guild_id = $1 AND user_id = $2")
            .bind(gid)
            .bind(target)
            .bind(new_role)
            .execute(&mut *tx)
            .await?;
        if new_role == "owner" {
            // Transfert de propriété : l'ancien propriétaire devient admin.
            sqlx::query("UPDATE guild_members SET role = 'admin' WHERE guild_id = $1 AND user_id = $2")
                .bind(gid)
                .bind(uid)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE guilds SET owner_id = $2 WHERE id = $1").bind(gid).bind(target).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        audit(&state, gid, uid, "member_base_role", Some(target), &name, json!({ "role": new_role })).await;
        resync = true;
    }

    if let Some(nick) = &req.nick {
        if target == uid {
            me.need(perms::CHANGE_NICK)?;
        } else {
            me.need(perms::MANAGE_NICKS)?;
            me.above(&them)?;
        }
        let nick = match nick { Some(n) => clean_nick(n)?, None => None };
        sqlx::query("UPDATE guild_members SET nick = $3 WHERE guild_id = $1 AND user_id = $2")
            .bind(gid)
            .bind(target)
            .bind(&nick)
            .execute(&state.db)
            .await?;
        if target != uid {
            audit(&state, gid, uid, "member_nick", Some(target), &name, json!({ "nick": nick })).await;
        }
    }

    if let Some(wanted) = &req.roles {
        me.need(perms::MANAGE_ROLES)?;
        if target != uid {
            me.above(&them)?;
        }
        let all: Vec<(Uuid, i32, String)> = sqlx::query_as("SELECT id, position, name FROM roles WHERE guild_id = $1")
            .bind(gid)
            .fetch_all(&state.db)
            .await?;
        let mut want: Vec<Uuid> = wanted.iter().copied().filter(|r| all.iter().any(|x| x.0 == *r)).collect();
        want.sort();
        want.dedup();
        let added: Vec<&(Uuid, i32, String)> = all.iter().filter(|r| want.contains(&r.0) && !them.roles.contains(&r.0)).collect();
        let removed: Vec<&(Uuid, i32, String)> = all.iter().filter(|r| !want.contains(&r.0) && them.roles.contains(&r.0)).collect();
        // On ne donne / retire que des rôles plus bas que son propre rang.
        if added.iter().chain(removed.iter()).any(|r| r.1 as i64 >= me.rank) {
            return Err(AppError::ForbiddenMsg("ce rôle est égal ou supérieur au tien".into()));
        }
        let mut tx = state.db.begin().await?;
        sqlx::query("DELETE FROM member_roles WHERE guild_id = $1 AND user_id = $2").bind(gid).bind(target).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO member_roles (guild_id, user_id, role_id) SELECT $1, $2, unnest($3::uuid[])")
            .bind(gid)
            .bind(target)
            .bind(&want)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        if !added.is_empty() || !removed.is_empty() {
            let names = |v: &Vec<&(Uuid, i32, String)>| v.iter().map(|r| r.2.clone()).collect::<Vec<_>>();
            audit(&state, gid, uid, "member_roles", Some(target), &name, json!({ "added": names(&added), "removed": names(&removed) })).await;
        }
        resync = true;
    }

    if let Some(t) = req.timeout_secs {
        me.need(perms::MODERATE)?;
        if target == uid {
            return Err(AppError::BadRequest("action impossible sur toi-même".into()));
        }
        me.above(&them)?;
        if them.is_admin() {
            return Err(AppError::BadRequest("impossible d'exclure un admin".into()));
        }
        let until = match t {
            None | Some(0) => None,
            Some(s) if (1..=MAX_TIMEOUT_SECS).contains(&s) => Some(Utc::now() + chrono::Duration::seconds(s)),
            Some(_) => return Err(AppError::BadRequest("exclusion : de 1 seconde à 28 jours".into())),
        };
        sqlx::query("UPDATE guild_members SET timeout_until = $3 WHERE guild_id = $1 AND user_id = $2")
            .bind(gid)
            .bind(target)
            .bind(until)
            .execute(&state.db)
            .await?;
        if until.is_some() {
            // Exclu : plus le droit de parler, il sort du vocal.
            voice::drop_from_guild(&state, gid, target, End::Moderated).await;
        }
        audit(&state, gid, uid, if until.is_some() { "member_timeout" } else { "member_timeout_end" }, Some(target), &name, json!({ "until": until })).await;
    }

    if let Some(mute) = req.mute {
        me.need(perms::MUTE_MEMBERS)?;
        if target != uid {
            me.above(&them)?;
        }
        sqlx::query("UPDATE guild_members SET voice_muted = $3 WHERE guild_id = $1 AND user_id = $2")
            .bind(gid)
            .bind(target)
            .bind(mute)
            .execute(&state.db)
            .await?;
        voice::set_server_mute(&state, gid, target, mute).await;
        audit(&state, gid, uid, if mute { "member_mute" } else { "member_unmute" }, Some(target), &name, json!({})).await;
    }

    if resync {
        sync_members(&state, gid).await?;
    }
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sortir quelqu'un du salon vocal où il est (comme « Déconnecter » sur Discord).
async fn disconnect_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let me = perms::member(&state.db, gid, uid).await?;
    me.need(perms::MOVE_MEMBERS)?;
    let them = perms::member(&state.db, gid, target).await?;
    if target != uid {
        me.above(&them)?;
    }
    voice::drop_from_guild(&state, gid, target, End::Moderated).await;
    audit(&state, gid, uid, "member_disconnect", Some(target), &user_name(&state, target).await, json!({})).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Vérifie que `uid` peut agir sur `target` avec le droit `bit`. Renvoie la cible si elle est membre.
async fn check_moderation(state: &AppState, gid: Uuid, uid: Uuid, target: Uuid, bit: i64) -> AppResult<Option<Member>> {
    let me = perms::member(&state.db, gid, uid).await?;
    me.need(bit)?;
    if target == uid {
        return Err(AppError::BadRequest("action impossible sur toi-même".into()));
    }
    let them = perms::find_member(&state.db, gid, target).await?;
    if let Some(t) = &them {
        me.above(t)?;
    }
    Ok(them)
}

async fn kick_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    if check_moderation(&state, gid, uid, target, perms::KICK).await?.is_none() {
        return Err(AppError::NotFound);
    }
    let mut tx = state.db.begin().await?;
    remove_member(&mut tx, gid, target).await?;
    tx.commit().await?;
    voice::drop_from_guild(&state, gid, target, End::Kicked).await;
    send_removed(&state, gid, target);
    audit(&state, gid, uid, "member_kick", Some(target), &user_name(&state, target).await, json!({})).await;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ban_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    check_moderation(&state, gid, uid, target, perms::BAN).await?;
    get_user(&state, target).await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO bans (guild_id, user_id, banned_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
        .bind(gid)
        .bind(target)
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    let was_member = remove_member(&mut tx, gid, target).await?;
    tx.commit().await?;
    voice::drop_from_guild(&state, gid, target, End::Kicked).await;
    if was_member {
        send_removed(&state, gid, target);
    }
    audit(&state, gid, uid, "member_ban", Some(target), &user_name(&state, target).await, json!({})).await;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unban_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    perms::member(&state.db, gid, uid).await?.need(perms::BAN)?;
    let n = sqlx::query("DELETE FROM bans WHERE guild_id = $1 AND user_id = $2")
        .bind(gid)
        .bind(target)
        .execute(&state.db)
        .await?
        .rows_affected();
    if n > 0 {
        audit(&state, gid, uid, "member_unban", Some(target), &user_name(&state, target).await, json!({})).await;
    }
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_bans(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<Json<Vec<User>>> {
    perms::member(&state.db, gid, uid).await?.need(perms::BAN)?;
    Ok(Json(
        sqlx::query_as::<_, User>(&format!(
            "SELECT {USER_COLS} FROM bans b JOIN users u ON u.id = b.user_id
             WHERE b.guild_id = $1 ORDER BY b.created_at DESC"
        ))
        .bind(gid)
        .fetch_all(&state.db)
        .await?,
    ))
}

// ---------------------------------------------------------------- salons

/// Catégorie valable de ce serveur (ou None).
async fn check_parent(state: &AppState, gid: Uuid, parent: Option<Uuid>) -> AppResult<Option<Uuid>> {
    let Some(p) = parent else { return Ok(None) };
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND guild_id = $2 AND kind = 'category')")
        .bind(p)
        .bind(gid)
        .fetch_one(&state.db)
        .await?;
    if !ok {
        return Err(AppError::BadRequest("catégorie introuvable".into()));
    }
    Ok(Some(p))
}

async fn create_channel(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<CreateChannelReq>,
) -> AppResult<Json<Channel>> {
    perms::member(&state.db, gid, uid).await?.need(perms::MANAGE_CHANNELS)?;
    let kind = req.kind.as_str();
    if !matches!(kind, "text" | "voice" | "category") {
        return Err(AppError::BadRequest("type de salon : text, voice ou category".into()));
    }
    let name = channel_name(&req.name, kind)?;
    let parent = if kind == "category" { None } else { check_parent(&state, gid, req.parent_id).await? };
    if !state.limiter.check(&format!("channel:{uid}"), 60, HOUR) {
        return Err(AppError::TooMany);
    }
    let mut tx = state.db.begin().await?;
    let (count, max_pos): (i64, Option<i32>) = sqlx::query_as(
        "SELECT count(*), max(position) FROM channels WHERE guild_id = $1 AND parent_id IS NOT DISTINCT FROM $2 AND (kind = 'category') = $3",
    )
    .bind(gid)
    .bind(parent)
    .bind(kind == "category")
    .fetch_one(&mut *tx)
    .await?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM channels WHERE guild_id = $1").bind(gid).fetch_one(&mut *tx).await?;
    if total >= MAX_CHANNELS_PER_GUILD {
        return Err(AppError::BadRequest(format!("{MAX_CHANNELS_PER_GUILD} salons maximum")));
    }
    let _ = count;
    let id = insert_channel(&mut tx, gid, &name, kind, max_pos.map_or(0, |p| p + 1), parent).await?;
    tx.commit().await?;
    sync_members(&state, gid).await?;
    audit(&state, gid, uid, "channel_create", Some(id), &name, json!({ "kind": kind })).await;
    notify_guild(&state, gid).await?;
    Ok(Json(load_channel(&state, id, uid).await?))
}

async fn update_channel(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(cid): Path<Uuid>,
    Json(req): Json<UpdateChannelReq>,
) -> AppResult<Json<Channel>> {
    let row = perms::channel_row(&state.db, cid).await?;
    let (_, p) = perms::in_channel(&state.db, &row, uid).await?;
    if p & perms::MANAGE_CHANNELS == 0 {
        return Err(AppError::ForbiddenMsg("tu n'as pas la permission pour ça".into()));
    }
    let gid = row.guild_id;
    let mut changes = serde_json::Map::new();
    let mut resync = false;
    let mut tx = state.db.begin().await?;
    if let Some(raw) = &req.name {
        let name = channel_name(raw, &row.kind)?;
        sqlx::query("UPDATE channels SET name = $2 WHERE id = $1").bind(cid).bind(&name).execute(&mut *tx).await?;
        if let Some(conv) = row.conversation_id {
            sqlx::query("UPDATE conversations SET name = $2 WHERE id = $1").bind(conv).bind(&name).execute(&mut *tx).await?;
        }
        changes.insert("name".into(), json!(name));
    }
    if let Some(raw) = &req.topic {
        let topic: String = raw.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(300).collect();
        sqlx::query("UPDATE channels SET topic = $2 WHERE id = $1").bind(cid).bind(topic.trim()).execute(&mut *tx).await?;
        changes.insert("topic".into(), json!(topic.trim()));
    }
    if let Some(s) = req.slowmode_secs {
        if !(0..=MAX_SLOWMODE_SECS).contains(&s) {
            return Err(AppError::BadRequest("mode lent : de 0 à 6 heures".into()));
        }
        sqlx::query("UPDATE channels SET slowmode_secs = $2 WHERE id = $1").bind(cid).bind(s).execute(&mut *tx).await?;
        changes.insert("slowmode_secs".into(), json!(s));
    }
    if let Some(n) = req.user_limit {
        if !(0..=99).contains(&n) {
            return Err(AppError::BadRequest("limite de places : de 0 (illimité) à 99".into()));
        }
        sqlx::query("UPDATE channels SET user_limit = $2 WHERE id = $1").bind(cid).bind(n).execute(&mut *tx).await?;
        changes.insert("user_limit".into(), json!(n));
    }
    if let Some(parent) = req.parent_id {
        if row.kind == "category" && parent.is_some() {
            return Err(AppError::BadRequest("une catégorie ne va pas dans une catégorie".into()));
        }
        let parent = check_parent(&state, gid, parent).await?;
        sqlx::query("UPDATE channels SET parent_id = $2 WHERE id = $1").bind(cid).bind(parent).execute(&mut *tx).await?;
        changes.insert("parent_id".into(), json!(parent));
        resync = true;
    }
    tx.commit().await?;
    if resync {
        sync_members(&state, gid).await?;
    }
    if !changes.is_empty() {
        let name: String = sqlx::query_scalar("SELECT name FROM channels WHERE id = $1").bind(cid).fetch_one(&state.db).await?;
        audit(&state, gid, uid, "channel_update", Some(cid), &name, Value::Object(changes)).await;
    }
    notify_guild(&state, gid).await?;
    Ok(Json(load_channel(&state, cid, uid).await?))
}

/// Glisser-déposer : nouvelles positions (et catégories) de plusieurs salons d'un coup.
async fn order_channels(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(items): Json<Vec<OrderItem>>,
) -> AppResult<StatusCode> {
    perms::member(&state.db, gid, uid).await?.need(perms::MANAGE_CHANNELS)?;
    if items.len() > MAX_CHANNELS_PER_GUILD as usize {
        return Err(AppError::BadRequest("trop de salons".into()));
    }
    let kinds: HashMap<Uuid, String> = sqlx::query_as::<_, (Uuid, String)>("SELECT id, kind FROM channels WHERE guild_id = $1")
        .bind(gid)
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .collect();
    let mut tx = state.db.begin().await?;
    for it in &items {
        let Some(kind) = kinds.get(&it.id) else { return Err(AppError::BadRequest("salon inconnu".into())) };
        let parent = match it.parent_id {
            Some(p) if kind != "category" && kinds.get(&p).map(String::as_str) == Some("category") => Some(p),
            Some(_) => return Err(AppError::BadRequest("catégorie invalide".into())),
            None => None,
        };
        sqlx::query("UPDATE channels SET position = $2, parent_id = $3 WHERE id = $1")
            .bind(it.id)
            .bind(it.position.clamp(0, 10_000))
            .bind(parent)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    sync_members(&state, gid).await?;
    audit(&state, gid, uid, "channel_order", None, "", json!({ "count": items.len() })).await;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_channel(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(cid): Path<Uuid>,
) -> AppResult<StatusCode> {
    let row = perms::channel_row(&state.db, cid).await?;
    let (_, p) = perms::in_channel(&state.db, &row, uid).await?;
    if p & perms::MANAGE_CHANNELS == 0 {
        return Err(AppError::ForbiddenMsg("tu n'as pas la permission pour ça".into()));
    }
    let name: String = sqlx::query_scalar("SELECT name FROM channels WHERE id = $1").bind(cid).fetch_one(&state.db).await?;
    let mut tx = state.db.begin().await?;
    if row.kind == "text" {
        let texts: i64 = sqlx::query_scalar("SELECT count(*) FROM channels WHERE guild_id = $1 AND kind = 'text'")
            .bind(row.guild_id)
            .fetch_one(&mut *tx)
            .await?;
        if texts <= 1 {
            return Err(AppError::BadRequest("impossible de supprimer le dernier salon texte".into()));
        }
    }
    // Catégorie supprimée : ses salons restent, sans catégorie (ON DELETE SET NULL).
    sqlx::query("DELETE FROM channels WHERE id = $1").bind(cid).execute(&mut *tx).await?;
    if let Some(conv) = row.conversation_id {
        sqlx::query("DELETE FROM conversations WHERE id = $1").bind(conv).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    if row.kind == "voice" {
        voice::drop_room(&state, cid, End::Deleted).await;
    }
    if row.kind == "category" {
        sync_members(&state, row.guild_id).await?;
    }
    audit(&state, row.guild_id, uid, "channel_delete", Some(cid), &name, json!({ "kind": row.kind })).await;
    notify_guild(&state, row.guild_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Droits d'un rôle / d'une personne dans un salon ou une catégorie (comme « Permissions » sur Discord).
async fn put_overwrite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((cid, target)): Path<(Uuid, Uuid)>,
    Json(req): Json<OverwriteReq>,
) -> AppResult<StatusCode> {
    let row = perms::channel_row(&state.db, cid).await?;
    let me = perms::member(&state.db, row.guild_id, uid).await?;
    me.need(perms::MANAGE_ROLES)?;
    check_grant(&me, req.allow | req.deny)?;
    let target_name = match req.kind.as_str() {
        "role" if target == row.guild_id => "@everyone".to_owned(),
        "role" => sqlx::query_scalar::<_, String>("SELECT name FROM roles WHERE id = $1 AND guild_id = $2")
            .bind(target)
            .bind(row.guild_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::BadRequest("rôle introuvable".into()))?,
        "member" => {
            perms::find_member(&state.db, row.guild_id, target).await?.ok_or_else(|| AppError::BadRequest("membre introuvable".into()))?;
            user_name(&state, target).await
        }
        _ => return Err(AppError::BadRequest("cible : role ou member".into())),
    };
    let (allow, deny) = (req.allow & !perms::ADMIN, req.deny & !perms::ADMIN & !req.allow);
    if allow == 0 && deny == 0 {
        sqlx::query("DELETE FROM channel_overwrites WHERE channel_id = $1 AND target_kind = $2 AND target_id = $3")
            .bind(cid)
            .bind(&req.kind)
            .bind(target)
            .execute(&state.db)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO channel_overwrites (channel_id, target_kind, target_id, allow, deny) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET allow = $4, deny = $5",
        )
        .bind(cid)
        .bind(&req.kind)
        .bind(target)
        .bind(allow)
        .bind(deny)
        .execute(&state.db)
        .await?;
    }
    sync_members(&state, row.guild_id).await?;
    audit(&state, row.guild_id, uid, "channel_perms", Some(cid), &target_name, json!({ "allow": allow, "deny": deny })).await;
    notify_guild(&state, row.guild_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_overwrite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((cid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let row = perms::channel_row(&state.db, cid).await?;
    perms::member(&state.db, row.guild_id, uid).await?.need(perms::MANAGE_ROLES)?;
    sqlx::query("DELETE FROM channel_overwrites WHERE channel_id = $1 AND target_id = $2")
        .bind(cid)
        .bind(target)
        .execute(&state.db)
        .await?;
    sync_members(&state, row.guild_id).await?;
    audit(&state, row.guild_id, uid, "channel_perms_reset", Some(cid), "", json!({ "target": target })).await;
    notify_guild(&state, row.guild_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- journal d'audit

async fn audit_log(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Query(q): Query<AuditQuery>,
) -> AppResult<Json<Vec<AuditEntry>>> {
    perms::member(&state.db, gid, uid).await?.need(perms::VIEW_AUDIT)?;
    Ok(Json(
        sqlx::query_as::<_, AuditEntry>(
            "SELECT id, actor_id, action, target_id, target_name, details, created_at FROM audit_log
             WHERE guild_id = $1 ORDER BY created_at DESC LIMIT $2",
        )
        .bind(gid)
        .bind(q.limit.unwrap_or(100).clamp(1, 200))
        .fetch_all(&state.db)
        .await?,
    ))
}

// ---------------------------------------------------------------- invitations

const VALID_INVITE: &str = "(i.expires_at IS NULL OR i.expires_at > now()) AND (i.max_uses IS NULL OR i.uses < i.max_uses)";

pub(crate) fn norm_code(code: &str) -> String {
    code.trim().to_ascii_uppercase()
}

/// Serveur d'une invitation encore valable.
pub(crate) async fn valid_invite_guild(state: &AppState, code: &str) -> AppResult<Uuid> {
    sqlx::query_scalar::<_, Uuid>(&format!("SELECT i.guild_id FROM invites i WHERE i.code = $1 AND {VALID_INVITE}"))
        .bind(code)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(not_found_invite)
}

fn not_found_invite() -> AppError {
    AppError::NotFoundMsg("invitation expirée ou invalide".into())
}

async fn create_invite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<CreateInviteReq>,
) -> AppResult<Json<Invite>> {
    perms::member(&state.db, gid, uid).await?.need(perms::CREATE_INVITE)?;
    let max_age = match req.max_age_secs {
        None => Some(DEFAULT_INVITE_AGE_SECS),
        Some(None) | Some(Some(0)) => None,
        Some(Some(s)) if (60..=MAX_INVITE_AGE_SECS).contains(&s) => Some(s),
        Some(Some(_)) => return Err(AppError::BadRequest("durée : de 1 minute à 30 jours".into())),
    };
    let max_uses = match req.max_uses {
        None | Some(0) => None,
        Some(n) if (1..=1000).contains(&n) => Some(n),
        Some(_) => return Err(AppError::BadRequest("utilisations : de 1 à 1000".into())),
    };
    if !state.limiter.check(&format!("invite:{uid}"), 30, HOUR) {
        return Err(AppError::TooMany);
    }
    for _ in 0..5 {
        let res = sqlx::query_as::<_, Invite>(
            "INSERT INTO invites (code, guild_id, created_by, expires_at, max_uses)
             VALUES ($1, $2, $3, CASE WHEN $4::bigint IS NULL THEN NULL ELSE now() + make_interval(secs => $4::bigint) END, $5)
             RETURNING code, guild_id, created_by, expires_at, max_uses, uses",
        )
        .bind(new_code())
        .bind(gid)
        .bind(uid)
        .bind(max_age)
        .bind(max_uses)
        .fetch_one(&state.db)
        .await;
        match res {
            Err(sqlx::Error::Database(e)) if e.is_unique_violation() => continue,
            r => {
                let inv = r?;
                audit(&state, gid, uid, "invite_create", None, &inv.code, json!({ "max_uses": max_uses, "max_age_secs": max_age })).await;
                return Ok(Json(inv));
            }
        }
    }
    Err(AppError::Internal("impossible de générer un code d'invitation".into()))
}

async fn list_invites(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<Json<Vec<Invite>>> {
    perms::member(&state.db, gid, uid).await?.need(perms::MANAGE_GUILD)?;
    Ok(Json(
        sqlx::query_as::<_, Invite>(&format!(
            "SELECT i.code, i.guild_id, i.created_by, i.expires_at, i.max_uses, i.uses FROM invites i
             WHERE i.guild_id = $1 AND {VALID_INVITE} ORDER BY i.created_at DESC"
        ))
        .bind(gid)
        .fetch_all(&state.db)
        .await?,
    ))
}

async fn revoke_invite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(code): Path<String>,
) -> AppResult<StatusCode> {
    let code = norm_code(&code);
    let (gid, by): (Uuid, Uuid) = sqlx::query_as("SELECT guild_id, created_by FROM invites WHERE code = $1")
        .bind(&code)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(not_found_invite)?;
    let me = perms::member(&state.db, gid, uid).await?;
    if by != uid {
        me.need(perms::MANAGE_GUILD)?;
    }
    sqlx::query("DELETE FROM invites WHERE code = $1").bind(&code).execute(&state.db).await?;
    audit(&state, gid, uid, "invite_delete", None, &code, json!({})).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn preview_invite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(code): Path<String>,
) -> AppResult<Json<InvitePreview>> {
    if !state.limiter.check(&format!("invite-look:{uid}"), 60, Duration::from_secs(600)) {
        return Err(AppError::TooMany);
    }
    let code = norm_code(&code);
    let gid = valid_invite_guild(&state, &code).await?;
    let (guild_name, member_count, already_member, icon_url, description): (String, i64, bool, Option<String>, String) = sqlx::query_as(
        "SELECT g.name,
                (SELECT count(*) FROM guild_members WHERE guild_id = g.id),
                EXISTS(SELECT 1 FROM guild_members WHERE guild_id = g.id AND user_id = $2),
                g.icon_url, g.description
         FROM guilds g WHERE g.id = $1",
    )
    .bind(gid)
    .bind(uid)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(InvitePreview { code, guild_id: gid, guild_name, member_count, already_member, icon_url, description }))
}

async fn join_invite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(code): Path<String>,
) -> AppResult<Json<Guild>> {
    if !state.limiter.check(&format!("invite-join:{uid}"), 30, HOUR) {
        return Err(AppError::TooMany);
    }
    Ok(Json(join_with_code(&state, uid, &code).await?))
}

/// Entre dans le serveur d'une invitation encore valable (aussi utilisé à l'inscription par lien d'invitation).
pub(crate) async fn join_with_code(state: &AppState, uid: Uuid, code: &str) -> AppResult<Guild> {
    let state = state.clone();
    let code = norm_code(code);
    let gid = valid_invite_guild(&state, &code).await?;
    if perms::find_member(&state.db, gid, uid).await?.is_some() {
        return load_guild(&state, gid, uid).await;
    }
    let banned: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM bans WHERE guild_id = $1 AND user_id = $2)")
        .bind(gid)
        .bind(uid)
        .fetch_one(&state.db)
        .await?;
    if banned {
        return Err(AppError::ForbiddenMsg("tu as été banni de ce serveur".into()));
    }
    check_guild_limit(&state, uid).await?;
    let mut tx = state.db.begin().await?;
    // Compte l'utilisation seulement si l'invitation est encore valable (course entre deux arrivées).
    let used = sqlx::query(&format!("UPDATE invites i SET uses = uses + 1 WHERE i.code = $1 AND {VALID_INVITE}"))
        .bind(&code)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if used == 0 {
        return Err(not_found_invite());
    }
    if !add_member(&mut tx, gid, uid, "member").await? {
        drop(tx);
        return load_guild(&state, gid, uid).await;
    }
    tx.commit().await?;
    sync_members(&state, gid).await?;
    share_presence(&state, uid, &guild_member_ids(&state, gid).await?);
    audit(&state, gid, uid, "member_join", Some(uid), &user_name(&state, uid).await, json!({ "invite": code })).await;
    notify_guild(&state, gid).await?;
    load_guild(&state, gid, uid).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(channel_name("Mon Salon", "text").unwrap(), "mon-salon");
        assert_eq!(channel_name("  Salons   vocaux ", "category").unwrap(), "Salons vocaux");
        assert!(channel_name("", "voice").is_err());
        assert_eq!(clean_nick("  Le   Boss ").unwrap().as_deref(), Some("Le Boss"));
        assert_eq!(clean_nick("   ").unwrap(), None);
    }
}
