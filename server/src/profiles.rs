//! Profils (bio, pronoms, avatar, bannière, couleurs, décorations) et statuts, visibles par les
//! amis et les membres des mêmes discussions / serveurs.
use std::time::Duration;

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    models::{ServerEvent, User, USER_COLS},
    routes::{contacts_of, ev, get_user, presence_ev},
    state::AppState,
};

const STATUSES: &[&str] = &["online", "idle", "dnd", "invisible"];
const CODE_MAX: usize = 8 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/me/profile", get(my_profile).patch(patch_profile))
        .route("/api/users/{id}/profile", get(user_profile))
}

/// Profil complet : les champs de `User`, plus bio, pronouns, banner, deco, effect,
/// custom_deco_code, custom_effect_code, custom_banner_code, created_at.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Profile {
    #[sqlx(flatten)]
    #[serde(flatten)]
    pub user: User,
    pub bio: Option<String>,
    pub pronouns: Option<String>,
    /// {kind:"gradient", colors:[hex…], angle} | {kind:"image", upload_id, url} | null
    pub banner: Option<Value>,
    pub deco: Option<String>,
    pub effect: Option<String>,
    pub custom_deco_code: Option<String>,
    pub custom_effect_code: Option<String>,
    pub custom_banner_code: Option<String>,
    pub created_at: DateTime<Utc>,
}

async fn load(state: &AppState, id: Uuid, self_view: bool) -> AppResult<Profile> {
    let mut p = sqlx::query_as::<_, Profile>(&format!(
        "SELECT {USER_COLS}, u.bio, u.pronouns, u.banner, u.deco, u.effect, u.custom_deco_code,
                u.custom_effect_code, u.custom_banner_code, u.created_at
         FROM users u WHERE u.id = $1"
    ))
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    p.user.self_view = self_view;
    if let Some(Value::Object(b)) = &mut p.banner {
        if let Some(up) = b.get("upload_id").and_then(Value::as_str).map(str::to_owned) {
            b.insert("url".into(), Value::String(format!("/files/{up}/banner")));
        }
    }
    Ok(p)
}

async fn my_profile(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<Profile>> {
    Ok(Json(load(&state, uid, true).await?))
}

/// Visible seulement par moi, mes amis et les membres de mes discussions et serveurs (sinon 404).
async fn user_profile(State(state): State<AppState>, AuthUser(uid): AuthUser, Path(id): Path<Uuid>) -> AppResult<Json<Profile>> {
    if id != uid && !contacts_of(&state, uid, false).await?.contains(&id) {
        return Err(AppError::NotFound);
    }
    Ok(Json(load(&state, id, id == uid).await?))
}

fn bad(field: &str, why: &str) -> AppError {
    AppError::BadRequest(format!("{field} : {why}"))
}

/// Texte court nettoyé ; null ou "" = effacer.
fn opt_text(v: &Value, field: &str, max: usize, multiline: bool) -> AppResult<Option<String>> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) => {
            let t: String = s.chars().filter(|c| !c.is_control() || (multiline && *c == '\n')).collect();
            let t = t.trim().to_owned();
            if t.chars().count() > max {
                return Err(bad(field, &format!("{max} caractères maximum")));
            }
            Ok((!t.is_empty()).then_some(t))
        }
        _ => Err(bad(field, "texte attendu")),
    }
}

/// Code personnalisé (rendu par l'app dans une iframe isolée) : gardé tel quel, 8 Ko maximum.
fn opt_code(v: &Value, field: &str) -> AppResult<Option<String>> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) if s.len() > CODE_MAX => Err(bad(field, "8 Ko maximum")),
        Value::String(s) => Ok((!s.trim().is_empty()).then(|| s.clone())),
        _ => Err(bad(field, "texte attendu")),
    }
}

/// Clé de décoration / d'effet : 32 caractères, lettres, chiffres, _ - . :
fn opt_key(v: &Value, field: &str) -> AppResult<Option<String>> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        Value::String(s) if s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-.:".contains(&b)) => {
            Ok(Some(s.clone()))
        }
        _ => Err(bad(field, "clé invalide (32 caractères : lettres, chiffres, _ - . :)")),
    }
}

fn hex(v: &Value) -> Option<String> {
    let s = v.as_str()?.trim();
    let h = s.strip_prefix('#')?;
    ((h.len() == 6 || h.len() == 3) && h.bytes().all(|b| b.is_ascii_hexdigit())).then(|| s.to_ascii_lowercase())
}

fn opt_hex(v: &Value, field: &str) -> AppResult<Option<String>> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        _ => hex(v).map(Some).ok_or_else(|| bad(field, "couleur #rrggbb attendue")),
    }
}

fn opt_uuid(v: &Value, field: &str) -> AppResult<Option<Uuid>> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) => Uuid::parse_str(s).map(Some).map_err(|_| bad(field, "identifiant invalide")),
        _ => Err(bad(field, "identifiant attendu")),
    }
}

/// Bannière : dégradé (1 à 5 couleurs, angle 0-360) ou image envoyée (upload_id), ou null.
fn banner(v: &Value) -> AppResult<(Option<Value>, Option<Uuid>)> {
    let o = match v {
        Value::Null => return Ok((None, None)),
        Value::Object(o) => o,
        _ => return Err(bad("banner", "objet attendu")),
    };
    match o.get("kind").and_then(Value::as_str) {
        Some("gradient") => {
            let colors = o.get("colors").and_then(Value::as_array).ok_or_else(|| bad("banner", "colors attendu"))?;
            let colors: Vec<String> = colors.iter().map(hex).collect::<Option<_>>().ok_or_else(|| bad("banner", "couleurs #rrggbb"))?;
            if !(1..=5).contains(&colors.len()) {
                return Err(bad("banner", "1 à 5 couleurs"));
            }
            let angle = match o.get("angle") {
                None | Some(Value::Null) => 135.0,
                Some(a) => a.as_f64().filter(|a| (0.0..=360.0).contains(a)).ok_or_else(|| bad("banner", "angle de 0 à 360"))?,
            };
            Ok((Some(json!({ "kind": "gradient", "colors": colors, "angle": angle })), None))
        }
        Some("image") => {
            let id = opt_uuid(o.get("upload_id").unwrap_or(&Value::Null), "banner.upload_id")?
                .ok_or_else(|| bad("banner", "upload_id attendu"))?;
            Ok((Some(json!({ "kind": "image", "upload_id": id })), Some(id)))
        }
        _ => Err(bad("banner", "kind : gradient ou image")),
    }
}

/// L'image (avatar, bannière) doit être un de mes fichiers, une image affichable, pas une pièce jointe.
async fn check_image(state: &AppState, uid: Uuid, id: Uuid, field: &str) -> AppResult<()> {
    let mime: Option<String> =
        sqlx::query_scalar("SELECT mime FROM uploads WHERE id = $1 AND owner_id = $2 AND message_id IS NULL")
            .bind(id)
            .bind(uid)
            .fetch_optional(&state.db)
            .await?;
    match mime {
        Some(m) if m.starts_with("image/") && crate::uploads::is_inline(&m) => Ok(()),
        _ => Err(bad(field, "image introuvable (png, jpeg, webp, gif ou avif envoyée par toi)")),
    }
}

/// PATCH /api/me/profile : mise à jour partielle. Champs : display_name, bio, pronouns, avatar_id,
/// banner, accent, deco, effect, custom_deco_code, custom_effect_code, custom_banner_code, status,
/// custom_status ({text, emoji, expires_at} | null). Champ inconnu : 400.
async fn patch_profile(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Json(body): Json<Value>,
) -> AppResult<Json<Profile>> {
    if !state.limiter.check(&format!("profile:{uid}"), 30, Duration::from_secs(60)) {
        return Err(AppError::TooMany);
    }
    let Value::Object(fields) = body else {
        return Err(AppError::BadRequest("objet JSON attendu".into()));
    };
    let known = [
        "display_name", "bio", "pronouns", "avatar_id", "banner", "accent", "deco", "effect",
        "custom_deco_code", "custom_effect_code", "custom_banner_code", "status", "custom_status",
    ];
    let unknown: Vec<&str> = fields.keys().map(String::as_str).filter(|k| !known.contains(k)).collect();
    if !unknown.is_empty() {
        return Err(AppError::BadRequest(format!("champ inconnu : {}", unknown.join(", "))));
    }
    let mut p = load(&state, uid, true).await?;
    let before = (p.user.raw_status().to_owned(), p.user.stored_custom_status());
    let mut images: Vec<(Uuid, &str)> = vec![];
    for (k, v) in &fields {
        match k.as_str() {
            "display_name" => {
                p.user.display_name = opt_text(v, k, 32, false)?.ok_or_else(|| bad(k, "ne peut pas être vide"))?;
            }
            "bio" => p.bio = opt_text(v, k, 190, true)?,
            "pronouns" => p.pronouns = opt_text(v, k, 40, false)?,
            "avatar_id" => {
                p.user.avatar_id = opt_uuid(v, k)?;
                if let Some(id) = p.user.avatar_id {
                    images.push((id, "avatar_id"));
                }
            }
            "banner" => {
                let (b, img) = banner(v)?;
                p.banner = b;
                if let Some(id) = img {
                    images.push((id, "banner"));
                }
            }
            "accent" => p.user.accent = opt_hex(v, k)?,
            "deco" => p.deco = opt_key(v, k)?,
            "effect" => p.effect = opt_key(v, k)?,
            "custom_deco_code" => p.custom_deco_code = opt_code(v, k)?,
            "custom_effect_code" => p.custom_effect_code = opt_code(v, k)?,
            "custom_banner_code" => p.custom_banner_code = opt_code(v, k)?,
            "status" => match v.as_str() {
                Some(s) if STATUSES.contains(&s) => p.user.status = Some(s.into()),
                _ => return Err(bad(k, "online, idle, dnd ou invisible")),
            },
            "custom_status" => {
                let empty = Map::new();
                let o = match v {
                    Value::Null => &empty,
                    Value::Object(o) => o,
                    _ => return Err(bad(k, "objet {text, emoji, expires_at} ou null")),
                };
                let null = Value::Null;
                let text = opt_text(o.get("text").unwrap_or(&null), "custom_status.text", 128, false)?;
                let emoji = opt_text(o.get("emoji").unwrap_or(&null), "custom_status.emoji", 16, false)?;
                let expires = match o.get("expires_at").unwrap_or(&null) {
                    Value::Null => None,
                    Value::String(s) => Some(
                        DateTime::parse_from_rfc3339(s)
                            .map_err(|_| bad("custom_status.expires_at", "date RFC 3339 attendue"))?
                            .with_timezone(&Utc),
                    ),
                    _ => return Err(bad("custom_status.expires_at", "date RFC 3339 attendue")),
                };
                let set = text.is_some() || emoji.is_some();
                p.user.custom_status_text = text;
                p.user.custom_status_emoji = emoji;
                p.user.custom_status_expires_at = expires.filter(|_| set);
            }
            _ => unreachable!(),
        }
    }
    for (id, field) in &images {
        check_image(&state, uid, *id, field).await?;
    }
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE users SET display_name = $2, bio = $3, pronouns = $4, avatar_id = $5, banner = $6, accent = $7,
                deco = $8, effect = $9, custom_deco_code = $10, custom_effect_code = $11, custom_banner_code = $12,
                status = $13, custom_status_text = $14, custom_status_emoji = $15, custom_status_expires_at = $16
         WHERE id = $1",
    )
    .bind(uid)
    .bind(&p.user.display_name)
    .bind(&p.bio)
    .bind(&p.pronouns)
    .bind(p.user.avatar_id)
    .bind(&p.banner)
    .bind(&p.user.accent)
    .bind(&p.deco)
    .bind(&p.effect)
    .bind(&p.custom_deco_code)
    .bind(&p.custom_effect_code)
    .bind(&p.custom_banner_code)
    .bind(p.user.raw_status())
    .bind(&p.user.custom_status_text)
    .bind(&p.user.custom_status_emoji)
    .bind(p.user.custom_status_expires_at)
    .execute(&mut *tx)
    .await?;
    // Avatar et bannière ne peuvent plus servir de pièce jointe (le ménage efface les anciens).
    let ids: Vec<Uuid> = images.iter().map(|i| i.0).collect();
    sqlx::query("UPDATE uploads SET used = true WHERE id = ANY($1)").bind(&ids).execute(&mut *tx).await?;
    tx.commit().await?;

    let user = announce(&state, uid).await?;
    let after = (user.raw_status().to_owned(), user.stored_custom_status());
    if before != after && state.is_online(uid) {
        let e = presence_ev(&state, uid, state.visible_online(uid));
        let to: Vec<Uuid> = contacts_of(&state, uid, false).await?.into_iter().filter(|u| *u != uid).collect();
        state.send_to_users(&to, &e);
    }
    Ok(Json(load(&state, uid, true).await?))
}

/// Mon profil a changé : `user_updated` à mes contacts (amis, demandes en cours, groupes et
/// serveurs communs), et à moi avec mon vrai statut. Renvoie ma vue de moi-même.
pub async fn announce(state: &AppState, uid: Uuid) -> AppResult<User> {
    let user = get_user(state, uid).await?;
    state.set_presence(&user);
    let to: Vec<Uuid> = contacts_of(state, uid, true).await?.into_iter().filter(|u| *u != uid).collect();
    state.send_to_users(&to, &ev(&ServerEvent::UserUpdated { user: &user }));
    let me = user.me();
    state.send_to_user(uid, &ev(&ServerEvent::UserUpdated { user: &me }));
    Ok(me)
}
