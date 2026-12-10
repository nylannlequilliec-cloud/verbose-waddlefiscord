//! Serveurs façon Discord (« guilds ») : membres et rôles, salons, invitations, bannissements.
//!
//! Un salon texte = une ligne `conversations` (guild_id non nul) dont les membres sont tous les
//! membres du serveur : messages, non-lus, « écrit… » et temps réel passent par les routes
//! des discussions sans rien changer.
use std::time::Duration;

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use rand::Rng;
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    models::{ServerEvent, User, USER_COLS},
    routes::{ev, get_user, share_presence},
    state::AppState,
    voice::{self, End},
};

const HOUR: Duration = Duration::from_secs(3600);
const MAX_GUILDS_PER_USER: i64 = 50;
const MAX_CHANNELS_PER_GUILD: i64 = 50;
const DEFAULT_INVITE_AGE_SECS: i64 = 7 * 24 * 3600;
const MAX_INVITE_AGE_SECS: i64 = 30 * 24 * 3600;
/// Pas de 0/O ni 1/I : codes faciles à recopier.
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/guilds", get(list_guilds).post(create_guild))
        .route("/api/guilds/{id}", patch(rename_guild).delete(delete_guild))
        .route("/api/guilds/{id}/members", get(list_members))
        .route("/api/guilds/{id}/members/me", delete(leave_guild))
        .route("/api/guilds/{id}/members/{user_id}", patch(set_role).delete(kick_member))
        .route("/api/guilds/{id}/bans", get(list_bans))
        .route("/api/guilds/{id}/bans/{user_id}", put(ban_member).delete(unban_member))
        .route("/api/guilds/{id}/channels", post(create_channel))
        .route("/api/channels/{id}", patch(update_channel).delete(delete_channel))
        .route("/api/guilds/{id}/invites", get(list_invites).post(create_invite))
        .route("/api/invites/{code}", get(preview_invite).post(join_invite).delete(revoke_invite))
}

// ---------------------------------------------------------------- droits

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Role {
    Member,
    Admin,
    Owner,
}

impl Role {
    fn parse(s: &str) -> Option<Role> {
        match s {
            "owner" => Some(Role::Owner),
            "admin" => Some(Role::Admin),
            "member" => Some(Role::Member),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Role::Owner => "owner",
            Role::Admin => "admin",
            Role::Member => "member",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum Action {
    /// Créer une invitation.
    Invite,
    Leave,
    ManageChannels,
    RenameGuild,
    /// Voir toutes les invitations, révoquer celles des autres.
    ManageInvites,
    /// Voir la liste des bannis, débannir.
    ManageBans,
    /// Supprimer les messages des autres dans les salons.
    ManageMessages,
    /// Expulser / bannir quelqu'un qui a ce rôle.
    Moderate(Role),
    /// Nommer / retirer des admins, transférer la propriété.
    SetRoles,
    DeleteGuild,
}

/// La seule table des droits. Lire et écrire dans les salons : tout membre
/// (vérifié par l'appartenance à la conversation du salon).
pub fn can(role: Role, action: Action) -> bool {
    match action {
        Action::Invite => true,
        Action::Leave => role != Role::Owner,
        Action::ManageChannels
        | Action::RenameGuild
        | Action::ManageInvites
        | Action::ManageBans
        | Action::ManageMessages => {
            role >= Role::Admin
        }
        // Admin > membre, propriétaire > admin ; personne ne touche au propriétaire.
        Action::Moderate(target) => target != Role::Owner && role > target,
        Action::SetRoles | Action::DeleteGuild => role == Role::Owner,
    }
}

fn require(role: Role, action: Action) -> AppResult<()> {
    if can(role, action) {
        Ok(())
    } else {
        Err(AppError::Forbidden)
    }
}

async fn role_of(db: impl sqlx::PgExecutor<'_>, guild: Uuid, user: Uuid) -> AppResult<Option<Role>> {
    let r: Option<String> = sqlx::query_scalar("SELECT role FROM guild_members WHERE guild_id = $1 AND user_id = $2")
        .bind(guild)
        .bind(user)
        .fetch_optional(db)
        .await?;
    Ok(r.as_deref().and_then(Role::parse))
}

/// Mon rôle dans le serveur ; 404 si je n'en suis pas membre (ou s'il n'existe pas).
pub async fn guild_role(db: &sqlx::PgPool, guild: Uuid, user: Uuid) -> AppResult<Role> {
    role_of(db, guild, user).await?.ok_or(AppError::NotFound)
}

// ---------------------------------------------------------------- modèles

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Channel {
    pub id: Uuid,
    pub guild_id: Uuid,
    pub name: String,
    pub topic: String,
    /// "text" | "voice"
    pub kind: String,
    pub position: i32,
    pub conversation_id: Option<Uuid>,
    pub unread: i64,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Guild {
    pub id: Uuid,
    pub name: String,
    pub owner_id: Uuid,
    /// "owner" | "admin" | "member"
    pub my_role: String,
    pub member_count: i64,
    #[sqlx(skip)]
    pub channels: Vec<Channel>,
}

#[derive(Serialize)]
pub struct GuildMember {
    pub user: User,
    pub role: &'static str,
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
}

#[derive(Deserialize)]
pub struct NameReq {
    pub name: String,
}

#[derive(Deserialize)]
pub struct CreateChannelReq {
    pub name: String,
    pub kind: String,
}

#[derive(Deserialize)]
pub struct UpdateChannelReq {
    pub name: Option<String>,
    pub topic: Option<String>,
}

#[derive(Deserialize)]
pub struct RoleReq {
    pub role: String,
}

/// Absent → None ; `null` → Some(None) ; valeur → Some(Some(v)).
fn double_option<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
pub struct CreateInviteReq {
    /// Absent : 7 jours. `null` ou 0 : n'expire jamais. Sinon 60 s à 30 jours.
    #[serde(default, deserialize_with = "double_option")]
    pub max_age_secs: Option<Option<i64>>,
    /// Absent, `null` ou 0 : illimité. Sinon 1 à 1000.
    pub max_uses: Option<i32>,
}

// ---------------------------------------------------------------- chargement

/// Mes serveurs (ou un seul), avec leurs salons et mes non-lus.
async fn load_guilds(state: &AppState, uid: Uuid, only: Option<Uuid>) -> AppResult<Vec<Guild>> {
    let mut guilds = sqlx::query_as::<_, Guild>(
        "SELECT g.id, g.name, g.owner_id, gm.role AS my_role,
                (SELECT count(*) FROM guild_members x WHERE x.guild_id = g.id) AS member_count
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
    let channels = sqlx::query_as::<_, Channel>(
        "SELECT ch.id, ch.guild_id, ch.name, ch.topic, ch.kind, ch.position, ch.conversation_id,
                COALESCE((SELECT count(*) FROM messages m
                          JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = $2
                          WHERE m.conversation_id = ch.conversation_id AND m.author_id <> $2
                            AND m.created_at > cm.last_read_at), 0) AS unread
         FROM channels ch WHERE ch.guild_id = ANY($1)
         ORDER BY ch.position, ch.created_at",
    )
    .bind(&ids)
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    for ch in channels {
        if let Some(g) = guilds.iter_mut().find(|g| g.id == ch.guild_id) {
            g.channels.push(ch);
        }
    }
    Ok(guilds)
}

async fn load_guild(state: &AppState, gid: Uuid, uid: Uuid) -> AppResult<Guild> {
    load_guilds(state, uid, Some(gid)).await?.pop().ok_or(AppError::NotFound)
}

async fn load_channel(state: &AppState, cid: Uuid, uid: Uuid) -> AppResult<Channel> {
    sqlx::query_as::<_, Channel>(
        "SELECT ch.id, ch.guild_id, ch.name, ch.topic, ch.kind, ch.position, ch.conversation_id,
                COALESCE((SELECT count(*) FROM messages m
                          JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = $2
                          WHERE m.conversation_id = ch.conversation_id AND m.author_id <> $2
                            AND m.created_at > cm.last_read_at), 0) AS unread
         FROM channels ch WHERE ch.id = $1",
    )
    .bind(cid)
    .bind(uid)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

async fn guild_member_ids(state: &AppState, gid: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar("SELECT user_id FROM guild_members WHERE guild_id = $1")
        .bind(gid)
        .fetch_all(&state.db)
        .await?)
}

/// Prévient tous les membres qu'il faut recharger les serveurs.
async fn notify_guild(state: &AppState, gid: Uuid) -> AppResult<()> {
    let e = ev(&ServerEvent::GuildsChanged { guild_id: gid });
    for m in guild_member_ids(state, gid).await? {
        state.send_to_user(m, &e);
    }
    Ok(())
}

fn send_removed(state: &AppState, gid: Uuid, user: Uuid) {
    state.send_to_user(user, &ev(&ServerEvent::GuildRemoved { guild_id: gid }));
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
/// Salon vocal : espaces simplifiés, casse conservée (« Vocal »).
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

// ---------------------------------------------------------------- salons (helpers SQL)

/// Crée un salon (et, pour un salon texte, sa conversation avec tous les membres du serveur).
async fn insert_channel(conn: &mut PgConnection, gid: Uuid, name: &str, kind: &str, position: i32) -> AppResult<Uuid> {
    let conv = if kind == "text" {
        let c = Uuid::new_v4();
        sqlx::query("INSERT INTO conversations (id, name, is_group, guild_id) VALUES ($1, $2, true, $3)")
            .bind(c)
            .bind(name)
            .bind(gid)
            .execute(&mut *conn)
            .await?;
        sqlx::query(
            "INSERT INTO conversation_members (conversation_id, user_id)
             SELECT $1, user_id FROM guild_members WHERE guild_id = $2",
        )
        .bind(c)
        .bind(gid)
        .execute(&mut *conn)
        .await?;
        Some(c)
    } else {
        None
    };
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO channels (id, guild_id, name, kind, position, conversation_id) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(gid)
    .bind(name)
    .bind(kind)
    .bind(position)
    .bind(conv)
    .execute(&mut *conn)
    .await?;
    Ok(id)
}

/// Ajoute un membre au serveur et à toutes les conversations de ses salons texte.
/// Renvoie false s'il était déjà membre.
async fn add_member(conn: &mut PgConnection, gid: Uuid, uid: Uuid, role: Role) -> AppResult<bool> {
    let n = sqlx::query("INSERT INTO guild_members (guild_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
        .bind(gid)
        .bind(uid)
        .bind(role.as_str())
        .execute(&mut *conn)
        .await?
        .rows_affected();
    if n == 0 {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO conversation_members (conversation_id, user_id)
         SELECT conversation_id, $2 FROM channels WHERE guild_id = $1 AND conversation_id IS NOT NULL
         ON CONFLICT DO NOTHING",
    )
    .bind(gid)
    .bind(uid)
    .execute(&mut *conn)
    .await?;
    Ok(true)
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
    add_member(&mut tx, gid, uid, Role::Owner).await?;
    insert_channel(&mut tx, gid, "général", "text", 0).await?;
    insert_channel(&mut tx, gid, "Vocal", "voice", 1).await?;
    tx.commit().await?;
    notify_guild(&state, gid).await?;
    Ok(Json(load_guild(&state, gid, uid).await?))
}

async fn rename_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<NameReq>,
) -> AppResult<Json<Guild>> {
    require(guild_role(&state.db, gid, uid).await?, Action::RenameGuild)?;
    let name = guild_name(&req.name)?;
    sqlx::query("UPDATE guilds SET name = $1 WHERE id = $2")
        .bind(&name)
        .bind(gid)
        .execute(&state.db)
        .await?;
    notify_guild(&state, gid).await?;
    Ok(Json(load_guild(&state, gid, uid).await?))
}

async fn delete_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<StatusCode> {
    require(guild_role(&state.db, gid, uid).await?, Action::DeleteGuild)?;
    let members = guild_member_ids(&state, gid).await?;
    let voice_channels: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM channels WHERE guild_id = $1 AND kind = 'voice'")
        .bind(gid)
        .fetch_all(&state.db)
        .await?;
    // Cascade : salons, conversations des salons (et leurs messages), membres, invitations, bannis.
    sqlx::query("DELETE FROM guilds WHERE id = $1").bind(gid).execute(&state.db).await?;
    // Ceux qui étaient en appel dans un salon vocal du serveur en sont sortis (et de LiveKit).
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
    guild_role(&state.db, gid, uid).await?;
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(flatten)]
        user: User,
        role: String,
    }
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT {USER_COLS}, gm.role FROM guild_members gm
         JOIN users u ON u.id = gm.user_id WHERE gm.guild_id = $1
         ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
                  lower(u.display_name), u.username"
    ))
    .bind(gid)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|Row { user, role }| GuildMember {
                user: User { self_view: user.id == uid, ..user },
                role: Role::parse(&role).unwrap_or(Role::Member).as_str(),
            })
            .collect(),
    ))
}

async fn leave_guild(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<StatusCode> {
    let role = guild_role(&state.db, gid, uid).await?;
    if !can(role, Action::Leave) {
        return Err(AppError::BadRequest(
            "tu es propriétaire : transfère ou supprime le serveur".into(),
        ));
    }
    let mut tx = state.db.begin().await?;
    remove_member(&mut tx, gid, uid).await?;
    tx.commit().await?;
    voice::drop_from_guild(&state, gid, uid, End::Left).await;
    send_removed(&state, gid, uid);
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn set_role(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
    Json(req): Json<RoleReq>,
) -> AppResult<StatusCode> {
    require(guild_role(&state.db, gid, uid).await?, Action::SetRoles)?;
    let new_role = Role::parse(&req.role).ok_or_else(|| AppError::BadRequest("rôle inconnu".into()))?;
    if target == uid {
        return Err(AppError::BadRequest("tu ne peux pas changer ton propre rôle".into()));
    }
    let mut tx = state.db.begin().await?;
    if role_of(&mut *tx, gid, target).await?.is_none() {
        return Err(AppError::NotFound);
    }
    sqlx::query("UPDATE guild_members SET role = $3 WHERE guild_id = $1 AND user_id = $2")
        .bind(gid)
        .bind(target)
        .bind(new_role.as_str())
        .execute(&mut *tx)
        .await?;
    if new_role == Role::Owner {
        // Transfert de propriété : l'ancien propriétaire devient admin.
        sqlx::query("UPDATE guild_members SET role = 'admin' WHERE guild_id = $1 AND user_id = $2")
            .bind(gid)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE guilds SET owner_id = $2 WHERE id = $1")
            .bind(gid)
            .bind(target)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Vérifie que `uid` peut expulser / bannir `target`. Renvoie le rôle actuel de la cible (None si non membre).
async fn check_moderation(state: &AppState, gid: Uuid, uid: Uuid, target: Uuid) -> AppResult<Option<Role>> {
    let role = guild_role(&state.db, gid, uid).await?;
    if target == uid {
        return Err(AppError::BadRequest("action impossible sur toi-même".into()));
    }
    let target_role = role_of(&state.db, gid, target).await?;
    require(role, Action::Moderate(target_role.unwrap_or(Role::Member)))?;
    Ok(target_role)
}

async fn kick_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    if check_moderation(&state, gid, uid, target).await?.is_none() {
        return Err(AppError::NotFound);
    }
    let mut tx = state.db.begin().await?;
    remove_member(&mut tx, gid, target).await?;
    tx.commit().await?;
    // Expulsé pendant un appel du serveur : sorti de l'appel et de LiveKit.
    voice::drop_from_guild(&state, gid, target, End::Kicked).await;
    send_removed(&state, gid, target);
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ban_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    check_moderation(&state, gid, uid, target).await?;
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
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unban_member(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path((gid, target)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    require(guild_role(&state.db, gid, uid).await?, Action::ManageBans)?;
    sqlx::query("DELETE FROM bans WHERE guild_id = $1 AND user_id = $2")
        .bind(gid)
        .bind(target)
        .execute(&state.db)
        .await?;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_bans(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<Json<Vec<User>>> {
    require(guild_role(&state.db, gid, uid).await?, Action::ManageBans)?;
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

async fn create_channel(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<CreateChannelReq>,
) -> AppResult<Json<Channel>> {
    require(guild_role(&state.db, gid, uid).await?, Action::ManageChannels)?;
    let kind = req.kind.as_str();
    if kind != "text" && kind != "voice" {
        return Err(AppError::BadRequest("type de salon : text ou voice".into()));
    }
    let name = channel_name(&req.name, kind)?;
    if !state.limiter.check(&format!("channel:{uid}"), 60, HOUR) {
        return Err(AppError::TooMany);
    }
    let mut tx = state.db.begin().await?;
    let (count, max_pos): (i64, Option<i32>) =
        sqlx::query_as("SELECT count(*), max(position) FROM channels WHERE guild_id = $1")
            .bind(gid)
            .fetch_one(&mut *tx)
            .await?;
    if count >= MAX_CHANNELS_PER_GUILD {
        return Err(AppError::BadRequest(format!("{MAX_CHANNELS_PER_GUILD} salons maximum")));
    }
    let id = insert_channel(&mut tx, gid, &name, kind, max_pos.map_or(0, |p| p + 1)).await?;
    tx.commit().await?;
    notify_guild(&state, gid).await?;
    Ok(Json(load_channel(&state, id, uid).await?))
}

async fn update_channel(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(cid): Path<Uuid>,
    Json(req): Json<UpdateChannelReq>,
) -> AppResult<Json<Channel>> {
    let ch = load_channel(&state, cid, uid).await?;
    require(guild_role(&state.db, ch.guild_id, uid).await?, Action::ManageChannels)?;
    let mut tx = state.db.begin().await?;
    if let Some(raw) = &req.name {
        let name = channel_name(raw, &ch.kind)?;
        sqlx::query("UPDATE channels SET name = $2 WHERE id = $1")
            .bind(cid)
            .bind(&name)
            .execute(&mut *tx)
            .await?;
        if let Some(conv) = ch.conversation_id {
            sqlx::query("UPDATE conversations SET name = $2 WHERE id = $1")
                .bind(conv)
                .bind(&name)
                .execute(&mut *tx)
                .await?;
        }
    }
    if let Some(raw) = &req.topic {
        let topic: String = raw.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(300).collect();
        sqlx::query("UPDATE channels SET topic = $2 WHERE id = $1")
            .bind(cid)
            .bind(topic.trim())
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    notify_guild(&state, ch.guild_id).await?;
    Ok(Json(load_channel(&state, cid, uid).await?))
}

async fn delete_channel(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(cid): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ch = load_channel(&state, cid, uid).await?;
    require(guild_role(&state.db, ch.guild_id, uid).await?, Action::ManageChannels)?;
    let mut tx = state.db.begin().await?;
    if ch.kind == "text" {
        let texts: i64 = sqlx::query_scalar("SELECT count(*) FROM channels WHERE guild_id = $1 AND kind = 'text'")
            .bind(ch.guild_id)
            .fetch_one(&mut *tx)
            .await?;
        if texts <= 1 {
            return Err(AppError::BadRequest("impossible de supprimer le dernier salon texte".into()));
        }
    }
    sqlx::query("DELETE FROM channels WHERE id = $1").bind(cid).execute(&mut *tx).await?;
    if let Some(conv) = ch.conversation_id {
        sqlx::query("DELETE FROM conversations WHERE id = $1").bind(conv).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    // Salon vocal supprimé pendant un appel : tout le monde en est sorti (et de LiveKit).
    if ch.kind == "voice" {
        voice::drop_room(&state, cid, End::Deleted).await;
    }
    notify_guild(&state, ch.guild_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- invitations

const VALID_INVITE: &str = "(i.expires_at IS NULL OR i.expires_at > now()) AND (i.max_uses IS NULL OR i.uses < i.max_uses)";

fn norm_code(code: &str) -> String {
    code.trim().to_ascii_uppercase()
}

/// Serveur d'une invitation encore valable.
async fn valid_invite_guild(state: &AppState, code: &str) -> AppResult<Uuid> {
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
    require(guild_role(&state.db, gid, uid).await?, Action::Invite)?;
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
            r => return Ok(Json(r?)),
        }
    }
    Err(AppError::Internal("impossible de générer un code d'invitation".into()))
}

async fn list_invites(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
) -> AppResult<Json<Vec<Invite>>> {
    require(guild_role(&state.db, gid, uid).await?, Action::ManageInvites)?;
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
    let role = guild_role(&state.db, gid, uid).await?;
    if by != uid {
        require(role, Action::ManageInvites)?;
    }
    sqlx::query("DELETE FROM invites WHERE code = $1").bind(&code).execute(&state.db).await?;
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
    let (guild_name, member_count, already_member): (String, i64, bool) = sqlx::query_as(
        "SELECT g.name,
                (SELECT count(*) FROM guild_members WHERE guild_id = g.id),
                EXISTS(SELECT 1 FROM guild_members WHERE guild_id = g.id AND user_id = $2)
         FROM guilds g WHERE g.id = $1",
    )
    .bind(gid)
    .bind(uid)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(InvitePreview { code, guild_id: gid, guild_name, member_count, already_member }))
}

async fn join_invite(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(code): Path<String>,
) -> AppResult<Json<Guild>> {
    if !state.limiter.check(&format!("invite-join:{uid}"), 30, HOUR) {
        return Err(AppError::TooMany);
    }
    let code = norm_code(&code);
    let gid = valid_invite_guild(&state, &code).await?;
    if role_of(&state.db, gid, uid).await?.is_some() {
        return Ok(Json(load_guild(&state, gid, uid).await?));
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
    if !add_member(&mut tx, gid, uid, Role::Member).await? {
        // Double clic : déjà membre entre-temps (la transaction est annulée, uses inchangé).
        drop(tx);
        return Ok(Json(load_guild(&state, gid, uid).await?));
    }
    tx.commit().await?;
    // Le nouveau venu et les membres apprennent qui est en ligne.
    share_presence(&state, uid, &guild_member_ids(&state, gid).await?);
    notify_guild(&state, gid).await?;
    Ok(Json(load_guild(&state, gid, uid).await?))
}
