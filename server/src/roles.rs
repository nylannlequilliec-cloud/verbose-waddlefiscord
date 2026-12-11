//! Rôles personnalisés (nom, couleur, permissions, affichés à part, mentionnables, ordre) et
//! emojis des serveurs.
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    guilds::{audit, check_grant, double_option, notify_guild, own_image, sync_members, Emoji, RoleOut},
    perms,
    state::AppState,
};

const MAX_ROLES: i64 = 50;
const MAX_EMOJIS: i64 = 100;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/guilds/{id}/roles", post(create_role))
        .route("/api/guilds/{id}/roles/order", put(order_roles))
        .route("/api/roles/{id}", patch(update_role).delete(delete_role))
        .route("/api/guilds/{id}/emojis", post(create_emoji))
        .route("/api/emojis/{id}", patch(rename_emoji).delete(delete_emoji))
        .route("/api/emojis", get(my_emojis))
}

#[derive(Deserialize)]
struct RoleReq {
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    color: Option<Option<String>>,
    perms: Option<i64>,
    hoist: Option<bool>,
    mentionable: Option<bool>,
}

fn role_name(raw: &str) -> AppResult<String> {
    let s: String = raw.chars().filter(|c| !c.is_control()).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let s = s.trim_start_matches('@').to_owned();
    if !(1..=32).contains(&s.chars().count()) {
        return Err(AppError::BadRequest("nom du rôle : 1 à 32 caractères".into()));
    }
    if s.eq_ignore_ascii_case("everyone") || s.eq_ignore_ascii_case("here") {
        return Err(AppError::BadRequest("ce nom est réservé".into()));
    }
    Ok(s)
}

fn color(raw: Option<String>) -> AppResult<Option<String>> {
    match raw {
        None => Ok(None),
        Some(c) => {
            let c = c.trim().to_ascii_lowercase();
            if c.is_empty() {
                return Ok(None);
            }
            if c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()) {
                Ok(Some(c))
            } else {
                Err(AppError::BadRequest("couleur : #rrggbb".into()))
            }
        }
    }
}

async fn load_role(state: &AppState, id: Uuid) -> AppResult<RoleOut> {
    sqlx::query_as::<_, RoleOut>("SELECT id, guild_id, name, color, perms, position, hoist, mentionable FROM roles WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)
}

async fn create_role(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<RoleReq>,
) -> AppResult<Json<RoleOut>> {
    let me = perms::member(&state.db, gid, uid).await?;
    me.need(perms::MANAGE_ROLES)?;
    let name = role_name(req.name.as_deref().unwrap_or("nouveau rôle"))?;
    let bits = req.perms.unwrap_or(0);
    check_grant(&me, bits)?;
    let color = color(req.color.flatten())?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM roles WHERE guild_id = $1").bind(gid).fetch_one(&state.db).await?;
    if n >= MAX_ROLES {
        return Err(AppError::BadRequest(format!("{MAX_ROLES} rôles maximum")));
    }
    // Comme Discord : un nouveau rôle arrive en bas de la liste (juste au-dessus de @everyone).
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE roles SET position = position + 1 WHERE guild_id = $1").bind(gid).execute(&mut *tx).await?;
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO roles (id, guild_id, name, color, perms, position, hoist, mentionable) VALUES ($1, $2, $3, $4, $5, 1, $6, $7)",
    )
    .bind(id)
    .bind(gid)
    .bind(&name)
    .bind(&color)
    .bind(bits)
    .bind(req.hoist.unwrap_or(false))
    .bind(req.mentionable.unwrap_or(true))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    audit(&state, gid, uid, "role_create", Some(id), &name, json!({ "perms": bits, "color": color })).await;
    notify_guild(&state, gid).await?;
    Ok(Json(load_role(&state, id).await?))
}

async fn update_role(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<RoleReq>,
) -> AppResult<Json<RoleOut>> {
    let role = load_role(&state, id).await?;
    let me = perms::member(&state.db, role.guild_id, uid).await?;
    me.need(perms::MANAGE_ROLES)?;
    if role.position as i64 >= me.rank {
        return Err(AppError::ForbiddenMsg("ce rôle est égal ou supérieur au tien".into()));
    }
    let mut changes = serde_json::Map::new();
    let mut tx = state.db.begin().await?;
    if let Some(n) = &req.name {
        let n = role_name(n)?;
        sqlx::query("UPDATE roles SET name = $2 WHERE id = $1").bind(id).bind(&n).execute(&mut *tx).await?;
        changes.insert("name".into(), json!(n));
    }
    if let Some(c) = req.color.clone() {
        let c = color(c)?;
        sqlx::query("UPDATE roles SET color = $2 WHERE id = $1").bind(id).bind(&c).execute(&mut *tx).await?;
        changes.insert("color".into(), json!(c));
    }
    if let Some(bits) = req.perms {
        // On peut retirer un droit qu'on n'a pas, mais pas en ajouter un.
        check_grant(&me, bits & !role.perms)?;
        sqlx::query("UPDATE roles SET perms = $2 WHERE id = $1").bind(id).bind(bits).execute(&mut *tx).await?;
        changes.insert("perms".into(), json!(bits));
    }
    if let Some(h) = req.hoist {
        sqlx::query("UPDATE roles SET hoist = $2 WHERE id = $1").bind(id).bind(h).execute(&mut *tx).await?;
        changes.insert("hoist".into(), json!(h));
    }
    if let Some(m) = req.mentionable {
        sqlx::query("UPDATE roles SET mentionable = $2 WHERE id = $1").bind(id).bind(m).execute(&mut *tx).await?;
        changes.insert("mentionable".into(), json!(m));
    }
    tx.commit().await?;
    if req.perms.is_some() {
        sync_members(&state, role.guild_id).await?;
    }
    if !changes.is_empty() {
        audit(&state, role.guild_id, uid, "role_update", Some(id), &role.name, serde_json::Value::Object(changes)).await;
        notify_guild(&state, role.guild_id).await?;
    }
    Ok(Json(load_role(&state, id).await?))
}

async fn delete_role(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let role = load_role(&state, id).await?;
    let me = perms::member(&state.db, role.guild_id, uid).await?;
    me.need(perms::MANAGE_ROLES)?;
    if role.position as i64 >= me.rank {
        return Err(AppError::ForbiddenMsg("ce rôle est égal ou supérieur au tien".into()));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM roles WHERE id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM channel_overwrites WHERE target_kind = 'role' AND target_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("UPDATE roles SET position = position - 1 WHERE guild_id = $1 AND position > $2")
        .bind(role.guild_id)
        .bind(role.position)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    sync_members(&state, role.guild_id).await?;
    audit(&state, role.guild_id, uid, "role_delete", Some(id), &role.name, json!({})).await;
    notify_guild(&state, role.guild_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct OrderReq {
    /// Ids des rôles, du plus bas au plus haut.
    ids: Vec<Uuid>,
}

/// Nouvel ordre des rôles (le propriétaire et les admins seulement : c'est l'ordre de tout le serveur).
async fn order_roles(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<OrderReq>,
) -> AppResult<StatusCode> {
    let me = perms::member(&state.db, gid, uid).await?;
    if me.rank < perms::ADMIN_RANK {
        return Err(AppError::ForbiddenMsg("seuls le propriétaire et les admins réordonnent les rôles".into()));
    }
    let all: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM roles WHERE guild_id = $1").bind(gid).fetch_all(&state.db).await?;
    if req.ids.len() != all.len() || !req.ids.iter().all(|i| all.contains(i)) {
        return Err(AppError::BadRequest("il faut donner tous les rôles du serveur, une fois chacun".into()));
    }
    let mut tx = state.db.begin().await?;
    for (i, id) in req.ids.iter().enumerate() {
        sqlx::query("UPDATE roles SET position = $2 WHERE id = $1").bind(id).bind(i as i32 + 1).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    audit(&state, gid, uid, "role_order", None, "", json!({})).await;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- emojis

#[derive(Deserialize)]
struct EmojiReq {
    name: String,
    upload_id: Option<Uuid>,
}

fn emoji_name(raw: &str) -> AppResult<String> {
    let s = raw.trim().trim_matches(':');
    if !(2..=32).contains(&s.len()) || !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(AppError::BadRequest("nom d'emoji : 2 à 32 lettres, chiffres ou _ (sans accents)".into()));
    }
    Ok(s.to_owned())
}

async fn create_emoji(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(gid): Path<Uuid>,
    Json(req): Json<EmojiReq>,
) -> AppResult<Json<Emoji>> {
    perms::member(&state.db, gid, uid).await?.need(perms::MANAGE_EMOJIS)?;
    let name = emoji_name(&req.name)?;
    let file = req.upload_id.ok_or_else(|| AppError::BadRequest("image manquante".into()))?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM guild_emojis WHERE guild_id = $1").bind(gid).fetch_one(&state.db).await?;
    if n >= MAX_EMOJIS {
        return Err(AppError::BadRequest(format!("{MAX_EMOJIS} emojis maximum")));
    }
    let size: Option<i64> = sqlx::query_scalar("SELECT size FROM uploads WHERE id = $1").bind(file).fetch_optional(&state.db).await?;
    if size.unwrap_or(0) > 512 * 1024 {
        return Err(AppError::BadRequest("emoji : 512 Ko maximum".into()));
    }
    let url = own_image(&state, uid, file).await?;
    let id = Uuid::new_v4();
    let r = sqlx::query("INSERT INTO guild_emojis (id, guild_id, name, file_id, url, created_by) VALUES ($1, $2, $3, $4, $5, $6)")
        .bind(id)
        .bind(gid)
        .bind(&name)
        .bind(file)
        .bind(&url)
        .bind(uid)
        .execute(&state.db)
        .await;
    match r {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(AppError::Conflict(format!("il y a déjà un emoji :{name}: sur ce serveur")))
        }
        r => r?,
    };
    audit(&state, gid, uid, "emoji_create", Some(id), &name, json!({})).await;
    notify_guild(&state, gid).await?;
    Ok(Json(Emoji { id, guild_id: gid, name, url }))
}

async fn emoji_guild(state: &AppState, id: Uuid) -> AppResult<(Uuid, String)> {
    sqlx::query_as("SELECT guild_id, name FROM guild_emojis WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)
}

#[derive(Deserialize)]
struct RenameReq {
    name: String,
}

async fn rename_emoji(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<RenameReq>,
) -> AppResult<StatusCode> {
    let (gid, old) = emoji_guild(&state, id).await?;
    perms::member(&state.db, gid, uid).await?.need(perms::MANAGE_EMOJIS)?;
    let name = emoji_name(&req.name)?;
    let r = sqlx::query("UPDATE guild_emojis SET name = $2 WHERE id = $1").bind(id).bind(&name).execute(&state.db).await;
    match r {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(AppError::Conflict(format!("il y a déjà un emoji :{name}: sur ce serveur")))
        }
        r => r?,
    };
    audit(&state, gid, uid, "emoji_update", Some(id), &name, json!({ "old": old })).await;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_emoji(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let (gid, name) = emoji_guild(&state, id).await?;
    perms::member(&state.db, gid, uid).await?.need(perms::MANAGE_EMOJIS)?;
    sqlx::query("DELETE FROM guild_emojis WHERE id = $1").bind(id).execute(&state.db).await?;
    audit(&state, gid, uid, "emoji_delete", Some(id), &name, json!({})).await;
    notify_guild(&state, gid).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Emojis de tous mes serveurs.
async fn my_emojis(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<Vec<Emoji>>> {
    Ok(Json(
        sqlx::query_as::<_, Emoji>(
            "SELECT e.id, e.guild_id, e.name, e.url FROM guild_emojis e
             JOIN guild_members gm ON gm.guild_id = e.guild_id AND gm.user_id = $1 ORDER BY e.created_at",
        )
        .bind(uid)
        .fetch_all(&state.db)
        .await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(role_name(" @Modos ").unwrap(), "Modos");
        assert!(role_name("everyone").is_err());
        assert_eq!(emoji_name(":pog_chat:").unwrap(), "pog_chat");
        assert!(emoji_name("é").is_err());
        assert_eq!(color(Some("#FF6B4A".into())).unwrap().as_deref(), Some("#ff6b4a"));
        assert!(color(Some("rouge".into())).is_err());
    }
}
