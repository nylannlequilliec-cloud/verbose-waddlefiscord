//! Lot 5 (retours des testeurs) : recherche dans les messages, page web des liens d'invitation,
//! réinitialisation d'un mot de passe par l'admin depuis l'appli.
use std::time::Duration;

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::{Html, IntoResponse},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    auth::{AuthUser, ClientIp},
    error::{AppError, AppResult},
    models::Message,
    state::AppState,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/search", get(search))
        .route("/api/admin/me", get(admin_me))
        .route("/api/admin/reset-password", post(admin_reset))
        .route("/i/{code}", get(invite_page))
}

/// Le code dans « https://serveur/i/K7PQ2M8A », « fiscord://invite/K7PQ2M8A » ou juste « K7PQ2M8A ».
pub fn invite_code_of(raw: &str) -> String {
    let t = raw.trim().trim_end_matches('/');
    let code = match t.rfind("/i/").or_else(|| t.rfind("/invite/")) {
        Some(i) => t[i..].trim_start_matches("/invite/").trim_start_matches("/i/"),
        None => t,
    };
    code.split(['?', '#']).next().unwrap_or("").trim().to_owned()
}

// ---------- recherche

#[derive(Deserialize)]
struct SearchQuery {
    q: String,
    /// Limiter à une discussion ou un salon (id de conversation).
    conv: Option<Uuid>,
    /// Seulement les messages de cette personne.
    author: Option<Uuid>,
    /// `image`, `file` ou `link`.
    has: Option<String>,
    limit: Option<i64>,
}

#[derive(Serialize)]
struct SearchResp {
    messages: Vec<Message>,
}

/// Minuscules sans accents (« Soirée » trouve « soiree » et l'inverse), côté SQL et côté texte cherché.
const FOLD_SQL: &str = "translate(lower(content), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ', 'aaaaaaceeeeiiiinooooouuuuyyoa')";
fn fold(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| match c {
            'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' | 'æ' => 'a',
            'ç' => 'c',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'œ' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            c => c,
        })
        .collect()
}

/// Messages des discussions et salons où je suis, du plus récent au plus ancien. Chaque mot doit apparaître
/// (dans n'importe quel ordre) : « resto samedi » trouve « samedi on va au resto ? ».
async fn search(State(state): State<AppState>, AuthUser(uid): AuthUser, Query(q): Query<SearchQuery>) -> AppResult<Json<SearchResp>> {
    if !state.limiter.check(&format!("search:{uid}"), 60, Duration::from_secs(60)) {
        return Err(AppError::TooMany);
    }
    let words: Vec<String> = fold(&q.q)
        .split_whitespace()
        .filter(|w| !w.is_empty())
        .take(8)
        .map(|w| format!("%{}%", w.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")))
        .collect();
    let has = q.has.as_deref().unwrap_or("");
    if words.is_empty() && has.is_empty() && q.author.is_none() {
        return Ok(Json(SearchResp { messages: vec![] }));
    }
    let limit = q.limit.unwrap_or(25).clamp(1, 50);
    let has_sql = match has {
        "image" => " AND EXISTS(SELECT 1 FROM uploads a WHERE a.message_id = messages.id AND a.mime LIKE 'image/%')",
        "file" => " AND EXISTS(SELECT 1 FROM uploads a WHERE a.message_id = messages.id)",
        "link" => " AND content ~* 'https?://'",
        _ => "",
    };
    let sql = format!(
        "SELECT {cols} FROM messages
         WHERE conversation_id IN (SELECT conversation_id FROM conversation_members WHERE user_id = $1)
           AND ($2::uuid IS NULL OR conversation_id = $2)
           AND ($3::uuid IS NULL OR author_id = $3)
           AND {fold} LIKE ALL($4) {has_sql}
         ORDER BY created_at DESC, id DESC LIMIT $5",
        cols = crate::messages::MSG_COLS,
        fold = FOLD_SQL,
    );
    let pats = if words.is_empty() { vec!["%".to_owned()] } else { words };
    let mut msgs = sqlx::query_as::<_, Message>(&sql)
        .bind(uid)
        .bind(q.conv)
        .bind(q.author)
        .bind(&pats)
        .bind(limit)
        .fetch_all(&state.db)
        .await?;
    crate::messages::hydrate(&state, &mut msgs).await?;
    Ok(Json(SearchResp { messages: msgs }))
}

// ---------- admin

/// Admin : les pseudos de FISCORD_ADMINS (séparés par des virgules) ; sans cette variable, le premier compte créé.
pub async fn is_admin(state: &AppState, uid: Uuid) -> AppResult<bool> {
    if let Ok(list) = std::env::var("FISCORD_ADMINS") {
        let names: Vec<String> = list.split(',').map(|s| s.trim().trim_start_matches('@').to_lowercase()).filter(|s| !s.is_empty()).collect();
        if !names.is_empty() {
            let me: Option<String> = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(uid).fetch_optional(&state.db).await?;
            return Ok(me.is_some_and(|u| names.contains(&u)));
        }
    }
    let first: Option<Uuid> = sqlx::query_scalar("SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1").fetch_optional(&state.db).await?;
    Ok(first == Some(uid))
}

async fn admin_me(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<serde_json::Value>> {
    let admin = is_admin(&state, uid).await?;
    // L'admin voit aussi le code d'invitation de l'appli (pour inviter quelqu'un sans serveur commun).
    Ok(Json(json!({ "admin": admin, "invite_code": if admin { Some(state.invite_code.as_str()) } else { None } })))
}

#[derive(Deserialize)]
struct ResetReq {
    username: String,
}

/// Nouveau mot de passe pour un ami qui a oublié le sien : ses appareils sont déconnectés.
async fn admin_reset(State(state): State<AppState>, AuthUser(uid): AuthUser, Json(req): Json<ResetReq>) -> AppResult<Json<serde_json::Value>> {
    if !is_admin(&state, uid).await? {
        return Err(AppError::Forbidden);
    }
    if !state.limiter.check(&format!("admin-reset:{uid}"), 10, Duration::from_secs(3600)) {
        return Err(AppError::TooMany);
    }
    let username = req.username.trim().trim_start_matches('@').to_lowercase();
    let password = crate::admin::new_password();
    let hash = crate::auth::hash_password(&password)?;
    let mut tx = state.db.begin().await?;
    let id: Option<Uuid> = sqlx::query_scalar("UPDATE users SET password_hash = $1 WHERE username = $2 RETURNING id")
        .bind(&hash)
        .bind(&username)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(id) = id else {
        return Err(AppError::NotFoundMsg(format!("personne ne s'appelle @{username}")));
    };
    if id == uid {
        return Err(AppError::BadRequest("pour ton propre compte, change ton mot de passe dans Paramètres".into()));
    }
    let closed = sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await?.rows_affected();
    tx.commit().await?;
    // Ses connexions ouvertes sont coupées tout de suite (sinon elles tiendraient jusqu'à la prochaine vérification).
    state.close_sessions(id, None);
    tracing::info!("mot de passe de @{username} réinitialisé par l'admin ({closed} session(s) fermée(s))");
    Ok(Json(json!({ "username": username, "password": password, "sessions_closed": closed })))
}

// ---------- page web d'un lien d'invitation

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

const REPO: &str = "https://github.com/nylannlequilliec-cloud/verbose-waddlefiscord/releases";

/// Ce que voit un ami qui ouvre le lien dans son navigateur : à quoi il est invité, où télécharger l'appli,
/// et le lien à coller dans « Code d'invitation » (il remplit aussi l'adresse du serveur).
async fn invite_page(State(state): State<AppState>, ClientIp(ip): ClientIp, headers: HeaderMap, Path(raw): Path<String>) -> AppResult<impl IntoResponse> {
    if !state.limiter.check(&format!("invite-page:{ip}"), 60, Duration::from_secs(600)) {
        return Err(AppError::TooMany);
    }
    let code = invite_code_of(&raw);
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("").to_owned();
    let scheme = headers.get("x-forwarded-proto").and_then(|h| h.to_str().ok()).unwrap_or(if host.starts_with("localhost") || host.starts_with("127.") { "http" } else { "https" });
    let link = format!("{scheme}://{host}/i/{code}");
    let app_code = code.eq_ignore_ascii_case(state.invite_code.as_str());
    let guild: Option<(String, i64)> = if app_code || code.is_empty() {
        None
    } else {
        sqlx::query_as(
            "SELECT g.name, (SELECT count(*) FROM guild_members WHERE guild_id = g.id) FROM invites i JOIN guilds g ON g.id = i.guild_id
             WHERE i.code = $1 AND (i.expires_at IS NULL OR i.expires_at > now()) AND (i.max_uses IS NULL OR i.uses < i.max_uses)",
        )
        .bind(crate::guilds::norm_code(&code))
        .fetch_optional(&state.db)
        .await?
    };
    let (title, sub) = match (&guild, app_code) {
        (Some((name, n)), _) => (format!("Tu es invité sur « {} »", esc(name)), format!("{n} membre{} · sur Fiscord", if *n > 1 { "s" } else { "" })),
        (None, true) => ("Tu es invité sur Fiscord".to_owned(), "L'appli de discussion et d'appels de la bande".to_owned()),
        (None, false) => {
            let body = page("Invitation expirée", "<h1>Invitation expirée ou incorrecte</h1><p>Demande un nouveau lien à la personne qui t'a invité.</p>");
            return Ok((axum::http::StatusCode::NOT_FOUND, Html(body)).into_response());
        }
    };
    let link_e = esc(&link);
    let body = format!(
        r#"<h1>{title}</h1><p class="sub">{sub}</p>
<ol>
<li><b>Installe Fiscord</b><div class="row"><a class="btn" href="{REPO}/download/windows/fiscord-setup.exe">Windows</a><a class="btn" href="{REPO}/download/android/fiscord.apk">Android</a></div><small>Déjà installé ? Passe à l'étape 2.</small></li>
<li><b>Ouvre Fiscord, touche « Créer un compte » et colle ce lien dans « Lien ou code d'invitation »</b>
<div class="row"><input id="l" readonly value="{link_e}"><button class="btn" onclick="navigator.clipboard.writeText(document.getElementById('l').value).then(()=>{{this.textContent='Copié !'}})">Copier</button></div>
<small>Il remplit aussi l'adresse du serveur tout seul.</small></li>
</ol>"#
    );
    Ok(Html(page("Invitation Fiscord", &body)).into_response())
}

fn page(title: &str, body: &str) -> String {
    format!(
        r#"<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>{title}</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0e12;color:#e9ebf2;font:16px/1.5 system-ui,sans-serif;padding:20px;box-sizing:border-box}}main{{width:min(460px,100%);background:#171920;border:1px solid #2a2e39;border-radius:18px;padding:24px}}h1{{margin:0 0 4px;font-size:24px}}.sub{{margin:0 0 16px;color:#9298ab}}ol{{padding-left:20px;display:flex;flex-direction:column;gap:16px}}small{{color:#9298ab}}.row{{display:flex;gap:8px;margin:8px 0 4px;flex-wrap:wrap}}.btn{{display:inline-flex;align-items:center;height:44px;padding:0 16px;border:0;border-radius:12px;background:#ff6b4a;color:#1b0904;font-weight:700;text-decoration:none;cursor:pointer;font-size:15px}}input{{flex:1;min-width:0;height:44px;border-radius:12px;border:1px solid #646a7d;background:#0d0e12;color:#e9ebf2;padding:0 12px;font-size:14px}}</style></head>
<body><main>{body}</main></body></html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes() {
        assert_eq!(invite_code_of("K7PQ2M8A"), "K7PQ2M8A");
        assert_eq!(invite_code_of(" https://fiscord.example.com/i/K7PQ2M8A/ "), "K7PQ2M8A");
        assert_eq!(invite_code_of("http://localhost:8091/i/abc?x=1"), "abc");
        assert_eq!(invite_code_of("fiscord://invite/ZZ12"), "ZZ12");
    }

    #[test]
    fn folding() {
        assert_eq!(fold("Soirée À Noël"), "soiree a noel");
        assert_eq!(esc("<a href=\"x\">"), "&lt;a href=&quot;x&quot;&gt;");
    }
}
