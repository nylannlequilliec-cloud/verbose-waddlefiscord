//! Permissions façon Discord : bits par rôle, @everyone, droits par salon (et par catégorie),
//! rangs (on ne touche qu'à ce qui est en dessous de soi), exclusion temporaire.
//!
//! Ordre de calcul dans un salon (comme Discord) :
//! droits du serveur (@everyone | rôles) → droits @everyone du salon → droits des rôles du salon
//! (refus puis accords) → droits de la personne dans le salon. Le propriétaire et les admins ont tout.
//! Un salon hérite des droits de sa catégorie, sauf ceux qu'il redéfinit pour le même rôle / la même personne.
use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgExecutor;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

pub const VIEW: i64 = 1 << 0;
pub const SEND: i64 = 1 << 1;
pub const MANAGE_MESSAGES: i64 = 1 << 2;
pub const ATTACH: i64 = 1 << 3;
pub const REACT: i64 = 1 << 4;
/// Le client décide de faire sonner @everyone / @here selon ce droit (affiché dans les réglages).
#[allow(dead_code)]
pub const MENTION_EVERYONE: i64 = 1 << 5;
pub const CONNECT: i64 = 1 << 6;
pub const SPEAK: i64 = 1 << 7;
pub const STREAM: i64 = 1 << 8;
pub const MUTE_MEMBERS: i64 = 1 << 9;
pub const MOVE_MEMBERS: i64 = 1 << 10;
pub const CREATE_INVITE: i64 = 1 << 11;
pub const MANAGE_CHANNELS: i64 = 1 << 12;
pub const MANAGE_ROLES: i64 = 1 << 13;
pub const MANAGE_GUILD: i64 = 1 << 14;
pub const KICK: i64 = 1 << 15;
pub const BAN: i64 = 1 << 16;
pub const MODERATE: i64 = 1 << 17;
pub const MANAGE_NICKS: i64 = 1 << 18;
pub const CHANGE_NICK: i64 = 1 << 19;
pub const VIEW_AUDIT: i64 = 1 << 20;
pub const MANAGE_EMOJIS: i64 = 1 << 21;
pub const ADMIN: i64 = 1 << 30;

/// Tous les bits connus.
pub const ALL: i64 = ((1 << 22) - 1) | ADMIN;
/// Ce que @everyone peut faire dans un nouveau serveur (= défaut de la colonne guilds.everyone_perms).
#[allow(dead_code)]
pub const DEFAULT_EVERYONE: i64 = VIEW | SEND | ATTACH | REACT | MENTION_EVERYONE | CONNECT | SPEAK | STREAM | CREATE_INVITE | CHANGE_NICK;
/// Rang des admins « de base » (au-dessus de tous les rôles personnalisés).
pub const ADMIN_RANK: i64 = 1_000_000;
pub const OWNER_RANK: i64 = i64::MAX;
/// Une personne exclue temporairement ne peut plus que lire.
const TIMEOUT_KEEP: i64 = VIEW;

/// Qui je suis dans un serveur.
#[derive(Debug, Clone)]
pub struct Member {
    pub guild_id: Uuid,
    pub user_id: Uuid,
    /// "owner" | "admin" | "member"
    pub base: String,
    pub roles: Vec<Uuid>,
    /// Droits du serveur (sans les salons).
    pub perms: i64,
    pub rank: i64,
    pub timeout_until: Option<DateTime<Utc>>,
    pub voice_muted: bool,
}

impl Member {
    pub fn is_admin(&self) -> bool {
        self.base == "owner" || self.base == "admin" || self.perms & ADMIN != 0
    }
    pub fn is_owner(&self) -> bool {
        self.base == "owner"
    }
    pub fn timed_out(&self) -> bool {
        !self.is_admin() && self.timeout_until.is_some_and(|t| t > Utc::now())
    }
    pub fn has(&self, bits: i64) -> bool {
        self.perms & bits == bits
    }
    pub fn need(&self, bits: i64) -> AppResult<()> {
        if self.has(bits) { Ok(()) } else { Err(AppError::ForbiddenMsg("tu n'as pas la permission pour ça".into())) }
    }
    /// Agir sur quelqu'un (expulser, rôles, surnom…) : il faut être strictement au-dessus de lui.
    pub fn above(&self, other: &Member) -> AppResult<()> {
        if other.is_owner() || self.rank <= other.rank {
            Err(AppError::ForbiddenMsg("cette personne a un rôle égal ou supérieur au tien".into()))
        } else {
            Ok(())
        }
    }
}

/// Droits du serveur à partir du rôle de base, de @everyone et des rôles.
pub fn guild_perms(base: &str, everyone: i64, role_perms: i64) -> i64 {
    if base == "owner" || base == "admin" {
        return ALL;
    }
    let p = everyone | role_perms;
    if p & ADMIN != 0 { ALL } else { p }
}

pub fn rank_of(base: &str, top_role_position: i64) -> i64 {
    match base {
        "owner" => OWNER_RANK,
        "admin" => ADMIN_RANK,
        _ => top_role_position.max(0),
    }
}

#[derive(sqlx::FromRow)]
struct MemberRow {
    role: String,
    timeout_until: Option<DateTime<Utc>>,
    voice_muted: bool,
    everyone_perms: i64,
    role_perms: i64,
    top: i32,
    role_ids: Vec<Uuid>,
}

/// Moi dans ce serveur ; 404 si je n'en suis pas membre (ou s'il n'existe pas).
pub async fn member(db: impl PgExecutor<'_>, gid: Uuid, uid: Uuid) -> AppResult<Member> {
    find_member(db, gid, uid).await?.ok_or(AppError::NotFound)
}

pub async fn find_member(db: impl PgExecutor<'_>, gid: Uuid, uid: Uuid) -> AppResult<Option<Member>> {
    let row: Option<MemberRow> = sqlx::query_as(
        "SELECT gm.role, gm.timeout_until, gm.voice_muted, g.everyone_perms,
                COALESCE(bit_or(r.perms), 0)::bigint AS role_perms,
                COALESCE(max(r.position), 0)::int AS top,
                COALESCE(array_agg(r.id) FILTER (WHERE r.id IS NOT NULL), '{}') AS role_ids
         FROM guild_members gm
         JOIN guilds g ON g.id = gm.guild_id
         LEFT JOIN member_roles mr ON mr.guild_id = gm.guild_id AND mr.user_id = gm.user_id
         LEFT JOIN roles r ON r.id = mr.role_id
         WHERE gm.guild_id = $1 AND gm.user_id = $2
         GROUP BY gm.role, gm.timeout_until, gm.voice_muted, g.everyone_perms",
    )
    .bind(gid)
    .bind(uid)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|r| Member {
        guild_id: gid,
        user_id: uid,
        perms: guild_perms(&r.role, r.everyone_perms, r.role_perms),
        rank: rank_of(&r.role, r.top as i64),
        base: r.role,
        roles: r.role_ids,
        timeout_until: r.timeout_until,
        voice_muted: r.voice_muted,
    }))
}

/// Tous les membres d'un serveur (pour recalculer qui voit quels salons).
pub async fn all_members(db: impl PgExecutor<'_>, gid: Uuid) -> AppResult<Vec<Member>> {
    #[derive(sqlx::FromRow)]
    struct Row {
        user_id: Uuid,
        #[sqlx(flatten)]
        m: MemberRow,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT gm.user_id, gm.role, gm.timeout_until, gm.voice_muted, g.everyone_perms,
                COALESCE(bit_or(r.perms), 0)::bigint AS role_perms,
                COALESCE(max(r.position), 0)::int AS top,
                COALESCE(array_agg(r.id) FILTER (WHERE r.id IS NOT NULL), '{}') AS role_ids
         FROM guild_members gm
         JOIN guilds g ON g.id = gm.guild_id
         LEFT JOIN member_roles mr ON mr.guild_id = gm.guild_id AND mr.user_id = gm.user_id
         LEFT JOIN roles r ON r.id = mr.role_id
         WHERE gm.guild_id = $1
         GROUP BY gm.user_id, gm.role, gm.timeout_until, gm.voice_muted, g.everyone_perms",
    )
    .bind(gid)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|Row { user_id, m: r }| Member {
            guild_id: gid,
            user_id,
            perms: guild_perms(&r.role, r.everyone_perms, r.role_perms),
            rank: rank_of(&r.role, r.top as i64),
            base: r.role,
            roles: r.role_ids,
            timeout_until: r.timeout_until,
            voice_muted: r.voice_muted,
        })
        .collect())
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Overwrite {
    pub channel_id: Uuid,
    /// "role" | "member"
    pub target_kind: String,
    pub target_id: Uuid,
    pub allow: i64,
    pub deny: i64,
}

/// Droits d'un salon (et de sa catégorie) : tous les salons d'un ou plusieurs serveurs.
pub async fn overwrites(db: impl PgExecutor<'_>, guilds: &[Uuid]) -> AppResult<HashMap<Uuid, Vec<Overwrite>>> {
    let rows: Vec<Overwrite> = sqlx::query_as(
        "SELECT o.channel_id, o.target_kind, o.target_id, o.allow, o.deny
         FROM channel_overwrites o JOIN channels c ON c.id = o.channel_id WHERE c.guild_id = ANY($1)",
    )
    .bind(guilds)
    .fetch_all(db)
    .await?;
    let mut map: HashMap<Uuid, Vec<Overwrite>> = HashMap::new();
    for o in rows {
        map.entry(o.channel_id).or_default().push(o);
    }
    Ok(map)
}

/// Droits hérités : ceux de la catégorie, remplacés par ceux du salon pour la même cible.
pub fn merged<'a>(parent: Option<&'a [Overwrite]>, own: Option<&'a [Overwrite]>) -> Vec<&'a Overwrite> {
    let mut out: Vec<&Overwrite> = Vec::new();
    for o in parent.unwrap_or(&[]) {
        if !own.unwrap_or(&[]).iter().any(|x| x.target_kind == o.target_kind && x.target_id == o.target_id) {
            out.push(o);
        }
    }
    out.extend(own.unwrap_or(&[]).iter());
    out
}

/// Droits d'un membre dans un salon.
pub fn channel_perms(m: &Member, ows: &[&Overwrite]) -> i64 {
    if m.is_admin() {
        return ALL;
    }
    let mut p = m.perms;
    // @everyone (cible = id du serveur).
    for o in ows.iter().filter(|o| o.target_kind == "role" && o.target_id == m.guild_id) {
        p = (p & !o.deny) | o.allow;
    }
    let (mut allow, mut deny) = (0, 0);
    for o in ows.iter().filter(|o| o.target_kind == "role" && m.roles.contains(&o.target_id)) {
        allow |= o.allow;
        deny |= o.deny;
    }
    p = (p & !deny) | allow;
    for o in ows.iter().filter(|o| o.target_kind == "member" && o.target_id == m.user_id) {
        p = (p & !o.deny) | o.allow;
    }
    if p & VIEW == 0 {
        return 0;
    }
    if m.timed_out() {
        p &= TIMEOUT_KEEP;
    }
    p
}

/// Salon d'un serveur vu par un membre : (id du serveur, droits dans le salon, salon).
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ChannelRow {
    pub id: Uuid,
    pub guild_id: Uuid,
    pub kind: String,
    pub parent_id: Option<Uuid>,
    pub conversation_id: Option<Uuid>,
    pub slowmode_secs: i32,
    pub user_limit: i32,
}

pub async fn channel_row(db: impl PgExecutor<'_>, cid: Uuid) -> AppResult<ChannelRow> {
    sqlx::query_as("SELECT id, guild_id, kind, parent_id, conversation_id, slowmode_secs, user_limit FROM channels WHERE id = $1")
        .bind(cid)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

/// Le salon d'une conversation de serveur (None pour une discussion privée ou un groupe).
pub async fn channel_of_conv(db: impl PgExecutor<'_>, conv: Uuid) -> AppResult<Option<ChannelRow>> {
    Ok(sqlx::query_as(
        "SELECT id, guild_id, kind, parent_id, conversation_id, slowmode_secs, user_limit FROM channels WHERE conversation_id = $1",
    )
    .bind(conv)
    .fetch_optional(db)
    .await?)
}

/// Mes droits dans un salon (0 si je n'en suis pas membre du serveur ou si je ne le vois pas).
pub async fn in_channel(db: &sqlx::PgPool, ch: &ChannelRow, uid: Uuid) -> AppResult<(Member, i64)> {
    let m = member(db, ch.guild_id, uid).await?;
    let ows = overwrites(db, &[ch.guild_id]).await?;
    let list = merged(ch.parent_id.and_then(|p| ows.get(&p)).map(|v| v.as_slice()), ows.get(&ch.id).map(|v| v.as_slice()));
    let p = channel_perms(&m, &list);
    Ok((m, p))
}

pub fn need(p: i64, bits: i64, what: &str) -> AppResult<()> {
    if p & bits == bits { Ok(()) } else { Err(AppError::ForbiddenMsg(what.into())) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(base: &str, roles: Vec<Uuid>, perms: i64) -> Member {
        Member {
            guild_id: Uuid::nil(),
            user_id: Uuid::from_u128(9),
            base: base.into(),
            roles,
            perms,
            rank: 1,
            timeout_until: None,
            voice_muted: false,
        }
    }
    fn ow(kind: &str, target: Uuid, allow: i64, deny: i64) -> Overwrite {
        Overwrite { channel_id: Uuid::from_u128(1), target_kind: kind.into(), target_id: target, allow, deny }
    }

    #[test]
    fn base_roles() {
        assert_eq!(guild_perms("owner", 0, 0), ALL);
        assert_eq!(guild_perms("admin", 0, 0), ALL);
        assert_eq!(guild_perms("member", VIEW, SEND), VIEW | SEND);
        assert_eq!(guild_perms("member", VIEW, ADMIN), ALL);
        assert_eq!(DEFAULT_EVERYONE, 526843, "doit rester égal au défaut de la migration 0006");
    }

    #[test]
    fn private_channel() {
        let modo = Uuid::from_u128(5);
        let everyone = Uuid::nil();
        // Salon privé : @everyone ne voit pas, le rôle modo voit.
        let list = [ow("role", everyone, 0, VIEW), ow("role", modo, VIEW, 0)];
        let refs: Vec<&Overwrite> = list.iter().collect();
        assert_eq!(channel_perms(&m("member", vec![], DEFAULT_EVERYONE), &refs), 0);
        assert!(channel_perms(&m("member", vec![modo], DEFAULT_EVERYONE), &refs) & VIEW != 0);
        assert_eq!(channel_perms(&m("admin", vec![], DEFAULT_EVERYONE), &refs), ALL);
    }

    #[test]
    fn read_only_and_member_override() {
        let me = Uuid::from_u128(9);
        let list = [ow("role", Uuid::nil(), 0, SEND), ow("member", me, SEND, 0)];
        let refs: Vec<&Overwrite> = list[..1].iter().collect();
        let p = channel_perms(&m("member", vec![], DEFAULT_EVERYONE), &refs);
        assert!(p & VIEW != 0 && p & SEND == 0);
        let refs: Vec<&Overwrite> = list.iter().collect();
        assert!(channel_perms(&m("member", vec![], DEFAULT_EVERYONE), &refs) & SEND != 0);
    }

    #[test]
    fn category_inheritance() {
        let parent = [ow("role", Uuid::nil(), 0, VIEW)];
        let own = [ow("role", Uuid::nil(), VIEW, 0)];
        let only_parent = merged(Some(&parent), None);
        assert_eq!(channel_perms(&m("member", vec![], DEFAULT_EVERYONE), &only_parent), 0);
        let both = merged(Some(&parent), Some(&own));
        assert!(channel_perms(&m("member", vec![], DEFAULT_EVERYONE), &both) & VIEW != 0);
    }

    #[test]
    fn timeout_read_only() {
        let mut x = m("member", vec![], DEFAULT_EVERYONE);
        x.timeout_until = Some(Utc::now() + chrono::Duration::minutes(5));
        assert_eq!(channel_perms(&x, &[]), VIEW);
        x.timeout_until = Some(Utc::now() - chrono::Duration::minutes(5));
        assert_eq!(channel_perms(&x, &[]), DEFAULT_EVERYONE);
    }
}
