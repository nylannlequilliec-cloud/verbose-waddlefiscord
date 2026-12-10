//! Recherche de GIF via Klipy (l'API de Tenor a fermé en juin 2026). Clé : KLIPY_API_KEY.
use std::time::{Duration, Instant};

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    state::AppState,
};

const KLIPY_BASE: &str = "https://api.klipy.com/api/v1";
const TRENDING_TTL: Duration = Duration::from_secs(600);

/// Un GIF : `url` = aperçu affichable (GIF moyen), `full` = GIF d'origine, `mp4` = même aperçu
/// en vidéo (plus léger) s'il existe, `proxied` = `url` via le proxy signé du serveur.
#[derive(Debug, Clone, Serialize)]
pub struct Gif {
    pub id: String,
    pub url: String,
    pub full: String,
    pub mp4: Option<String>,
    pub proxied: String,
    pub width: Option<u64>,
    pub height: Option<u64>,
    pub title: Option<String>,
}

pub fn router() -> Router<AppState> {
    Router::new().route("/api/gifs/trending", get(trending)).route("/api/gifs/search", get(search))
}

fn key(state: &AppState) -> AppResult<&str> {
    state
        .media
        .klipy_key
        .as_deref()
        .ok_or_else(|| AppError::Unavailable("Les GIF ne sont pas encore configurés sur ce serveur".into()))
}

fn limit(state: &AppState, uid: Uuid) -> AppResult<()> {
    if state.limiter.check(&format!("gifs:{uid}"), 40, Duration::from_secs(60)) { Ok(()) } else { Err(AppError::TooMany) }
}

async fn trending(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<Vec<Gif>>> {
    let key = key(&state)?;
    limit(&state, uid)?;
    if let Some((at, list)) = state.media.trending.lock().unwrap().as_ref() {
        if at.elapsed() < TRENDING_TTL {
            return Ok(Json(list.clone()));
        }
    }
    let list = klipy(&state, key, "trending", None, uid).await?;
    *state.media.trending.lock().unwrap() = Some((Instant::now(), list.clone()));
    Ok(Json(list))
}

#[derive(Deserialize)]
struct SearchQ {
    q: String,
}

async fn search(State(state): State<AppState>, AuthUser(uid): AuthUser, Query(q): Query<SearchQ>) -> AppResult<Json<Vec<Gif>>> {
    let key = key(&state)?;
    let q: String = q.q.trim().chars().take(100).collect();
    if q.is_empty() {
        return Ok(Json(vec![]));
    }
    limit(&state, uid)?;
    Ok(Json(klipy(&state, key, "search", Some(&q), uid).await?))
}

/// Seul endroit qui connaît l'API Klipy :
/// GET {base}/{clé}/gifs/{trending|search}?page=1&per_page=30&customer_id=…&locale=fr_FR[&q=…]
/// → {"result": true, "data": {"data": [ {id, slug, title, type, file: {hd|md|sm|xs: {gif|webp|mp4: {url, width, height}}}} ]}}.
async fn klipy(state: &AppState, key: &str, what: &str, q: Option<&str>, uid: Uuid) -> AppResult<Vec<Gif>> {
    // Identifiant client demandé par Klipy : pseudonyme stable, sans rien révéler de la personne.
    let customer = hex::encode(&Sha256::digest(format!("fiscord:{uid}").as_bytes())[..12]);
    let mut url = url::Url::parse(&format!("{KLIPY_BASE}/{key}/gifs/{what}")).map_err(|e| AppError::Internal(e.to_string()))?;
    url.query_pairs_mut()
        .append_pair("page", "1")
        .append_pair("per_page", "30")
        .append_pair("customer_id", &customer)
        .append_pair("locale", "fr_FR");
    if let Some(q) = q {
        url.query_pairs_mut().append_pair("q", q);
    }
    let fail = || AppError::Upstream("Klipy ne répond pas, réessaie plus tard".into());
    let resp = state.media.http.get(url).send().await.map_err(|_| fail())?;
    if !resp.status().is_success() {
        tracing::warn!("Klipy : HTTP {}", resp.status());
        return Err(fail());
    }
    let body = resp.bytes().await.map_err(|_| fail())?;
    let v: Value = serde_json::from_slice(&body).map_err(|_| fail())?;
    Ok(parse_klipy(&v)
        .into_iter()
        .map(|mut g| {
            g.proxied = crate::unfurl::proxy_url(state, &g.url);
            g
        })
        .collect())
}

fn pick<'a>(file: &'a Value, sizes: &[&str], format: &str) -> Option<(&'a str, Option<u64>, Option<u64>)> {
    sizes.iter().find_map(|s| {
        let f = file.get(s)?.get(format)?;
        let url = f.get("url")?.as_str().filter(|u| u.starts_with("https://"))?;
        Some((url, f.get("width").and_then(Value::as_u64), f.get("height").and_then(Value::as_u64)))
    })
}

pub fn parse_klipy(v: &Value) -> Vec<Gif> {
    let items = v.pointer("/data/data").or_else(|| v.get("data")).and_then(Value::as_array);
    let Some(items) = items else { return vec![] };
    items
        .iter()
        // Klipy glisse parfois des publicités (type « ad ») dans la liste.
        .filter(|it| it.get("type").and_then(Value::as_str).map_or(true, |t| t == "gif"))
        .filter_map(|it| {
            let file = it.get("file").or_else(|| it.get("files"))?;
            let (url, width, height) = pick(file, &["md", "sm", "hd", "xs"], "gif")?;
            let full = pick(file, &["hd", "md"], "gif").map_or(url, |f| f.0);
            let mp4 = pick(file, &["md", "sm", "hd"], "mp4").map(|f| f.0.to_owned());
            let id = match it.get("id") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                _ => it.get("slug")?.as_str()?.to_owned(),
            };
            Some(Gif {
                id,
                url: url.to_owned(),
                full: full.to_owned(),
                mp4,
                proxied: String::new(),
                width,
                height,
                title: it.get("title").and_then(Value::as_str).map(str::to_owned),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn klipy_shape() {
        let v = serde_json::json!({"result": true, "data": {"data": [
            {"id": 42, "slug": "chat", "title": "Chat", "type": "gif", "file": {
                "hd": {"gif": {"url": "https://static.klipy.com/hd.gif", "width": 498, "height": 280}},
                "md": {"gif": {"url": "https://static.klipy.com/md.gif", "width": 320, "height": 180},
                       "mp4": {"url": "https://static.klipy.com/md.mp4", "width": 320, "height": 180}}}},
            {"type": "ad", "content": "<div>"}
        ], "current_page": 1, "per_page": 30, "has_next": true}});
        let g = super::parse_klipy(&v);
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].id, "42");
        assert_eq!(g[0].url, "https://static.klipy.com/md.gif");
        assert_eq!(g[0].full, "https://static.klipy.com/hd.gif");
        assert_eq!(g[0].mp4.as_deref(), Some("https://static.klipy.com/md.mp4"));
        assert_eq!((g[0].width, g[0].height), (Some(320), Some(180)));
    }
}
