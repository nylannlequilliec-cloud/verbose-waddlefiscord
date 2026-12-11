//! Fichiers envoyés (images, GIF, vidéos, fichiers) : stockés sur le disque du serveur,
//! servis sans connexion à /files/{id}/{nom} (l'id, 128 bits aléatoires, est le secret de l'URL).
use std::{collections::HashMap, path::PathBuf, time::Duration};

use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures::StreamExt;
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    models::{Attachment, Message},
    state::AppState,
};

/// Types affichés directement dans l'app (le vrai type, lu dans les octets du fichier).
/// Tout le reste (SVG, HTML, PDF…) est servi en téléchargement.
pub const INLINE: &[&str] = &[
    "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif",
    "video/mp4", "video/webm",
    "audio/ogg", "audio/mpeg", "audio/webm",
];
pub const MAX_ATTACHMENTS: usize = 10;
/// Politique de sécurité des fichiers servis : rien ne s'exécute, même ouvert directement.
pub const FILE_CSP: &str = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";

pub fn router() -> Router<AppState> {
    Router::new()
        // Le corps est lu en flux, avec sa propre limite (FISCORD_MAX_UPLOAD_MB) : la limite
        // par défaut d'axum (2 Mo) ne s'applique pas à cette route.
        .route("/api/uploads", post(upload))
        .route("/files/{id}/{name}", get(serve))
}

pub fn is_inline(mime: &str) -> bool {
    INLINE.contains(&mime)
}

/// Encodage d'URL d'un nom de fichier (tout sauf lettres, chiffres, . _ -).
pub fn pct(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn pct_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            out.push(u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn file_url(id: Uuid, filename: &str) -> String {
    format!("/files/{id}/{}", pct(filename))
}

/// Nom de fichier affichable : sans chemin, sans caractères de contrôle, 128 caractères au plus.
pub fn clean_filename(raw: &str) -> String {
    let decoded = pct_decode(raw).unwrap_or_else(|| raw.to_owned());
    let base = decoded.rsplit(['/', '\\']).next().unwrap_or("");
    let name: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '<' | '>' | ':' | '*' | '?' | '|'))
        .take(128)
        .collect::<String>()
        .trim()
        .trim_start_matches('.')
        .to_owned();
    if name.is_empty() { "fichier".into() } else { name }
}

/// Type à enregistrer, d'après les premiers octets du fichier. Un type affichable n'est retenu
/// que s'il est confirmé par les octets ; sinon le type annoncé par le client sert d'indication.
pub fn classify(head: &[u8], claimed: &str) -> String {
    let sniffed = infer::get(head).map(|t| t.mime_type());
    match sniffed {
        // WebM audio seul : les octets ne disent pas s'il y a une image.
        Some("video/webm") if claimed == "audio/webm" => "audio/webm".into(),
        Some("audio/opus") => "audio/ogg".into(),
        Some(m) => m.into(),
        None if is_inline(claimed) => "application/octet-stream".into(),
        None => {
            let ok = !claimed.is_empty()
                && claimed.len() <= 100
                && claimed.contains('/')
                && claimed.bytes().all(|b| b.is_ascii_alphanumeric() || b"/.+-_".contains(&b));
            if ok { claimed.into() } else { "application/octet-stream".into() }
        }
    }
}

fn path_of(state: &AppState, id: Uuid) -> PathBuf {
    state.media.upload_dir.join(id.simple().to_string())
}

pub async fn remove_files(state: &AppState, ids: &[Uuid]) {
    for id in ids {
        let _ = tokio::fs::remove_file(path_of(state, *id)).await;
    }
}

fn dim(h: &HeaderMap, name: &str) -> Option<i32> {
    h.get(name)?.to_str().ok()?.trim().parse::<i32>().ok().filter(|v| (1..=16384).contains(v))
}

/// Écrit le corps dans `tmp` ; renvoie (taille, premiers octets).
async fn receive(body: Body, tmp: &PathBuf, max: u64) -> AppResult<(u64, Vec<u8>)> {
    let mut file = tokio::fs::File::create(tmp).await?;
    let mut stream = body.into_data_stream();
    let mut size: u64 = 0;
    let mut head = Vec::with_capacity(8192);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| AppError::BadRequest("envoi interrompu".into()))?;
        size += chunk.len() as u64;
        if size > max {
            return Err(too_large(max));
        }
        if head.len() < 8192 {
            let n = (8192 - head.len()).min(chunk.len());
            head.extend_from_slice(&chunk[..n]);
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok((size, head))
}

fn too_large(max: u64) -> AppError {
    AppError::TooLarge(format!("fichier trop lourd : {} Mo maximum", max / (1024 * 1024)))
}

/// POST /api/uploads : corps brut = le fichier. En-têtes : X-Filename (encodé URL si besoin),
/// Content-Type (indicatif), X-Width / X-Height facultatifs. Réponse : une pièce jointe.
async fn upload(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    headers: HeaderMap,
    body: Body,
) -> AppResult<Json<Attachment>> {
    if !state.limiter.check(&format!("upload:{uid}"), 40, Duration::from_secs(600)) {
        return Err(AppError::TooMany);
    }
    let max = state.media.max_upload;
    let announced = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if announced.is_some_and(|n| n > max) {
        return Err(too_large(max));
    }
    let filename = clean_filename(headers.get("x-filename").and_then(|v| v.to_str().ok()).unwrap_or(""));
    let claimed = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let (width, height) = (dim(&headers, "x-width"), dim(&headers, "x-height"));

    let id = Uuid::from_bytes(rand::random());
    let path = path_of(&state, id);
    let tmp = path.with_extension("part");
    let (size, head) = match receive(body, &tmp, max).await {
        Ok(r) => r,
        Err(e) => {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(e);
        }
    };
    if size == 0 {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(AppError::BadRequest("fichier vide".into()));
    }
    let mime = classify(&head, &claimed);
    tokio::fs::rename(&tmp, &path).await?;
    let res = sqlx::query(
        "INSERT INTO uploads (id, owner_id, filename, mime, size, width, height) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(uid)
    .bind(&filename)
    .bind(&mime)
    .bind(size as i64)
    .bind(width)
    .bind(height)
    .execute(&state.db)
    .await;
    if let Err(e) = res {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(e.into());
    }
    Ok(Json(Attachment {
        id,
        url: file_url(id, &filename),
        filename,
        mime,
        size: size as i64,
        width,
        height,
        message_id: None,
    }))
}

/// En-tête Content-Disposition avec le nom d'origine (ASCII de secours + UTF-8).
fn disposition(inline: bool, filename: &str) -> String {
    let ascii: String = filename
        .chars()
        .map(|c| if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' { c } else { '_' })
        .collect();
    format!("{}; filename=\"{ascii}\"; filename*=UTF-8''{}", if inline { "inline" } else { "attachment" }, pct(filename))
}

/// GET /files/{id}/{nom} : sans connexion. Le nom dans l'URL est décoratif.
async fn serve(State(state): State<AppState>, Path((id, _name)): Path<(String, String)>, req: Request) -> Response {
    let not_found = || (StatusCode::NOT_FOUND, "introuvable").into_response();
    let Ok(id) = Uuid::parse_str(&id) else { return not_found() };
    let row: Option<(String, String)> = match sqlx::query_as("SELECT filename, mime FROM uploads WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await
    {
        Ok(r) => r,
        Err(e) => return AppError::from(e).into_response(),
    };
    let Some((filename, mime)) = row else { return not_found() };
    let inline = is_inline(&mime);
    // ServeFile gère Range (vidéos), HEAD, If-Modified-Since et Content-Length.
    let Ok(res) = ServeFile::new(path_of(&state, id)).oneshot(req).await;
    if res.status() == StatusCode::NOT_FOUND {
        return not_found();
    }
    let mut res = res.map(Body::new);
    let h = res.headers_mut();
    let ctype = if inline { mime.as_str() } else { "application/octet-stream" };
    if let Ok(v) = HeaderValue::from_str(ctype) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(FILE_CSP));
    if let Ok(v) = HeaderValue::from_str(&disposition(inline, &filename)) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    res
}

/// Remplit `attachments` des messages (1 requête).
pub async fn hydrate_attachments(state: &AppState, msgs: &mut [Message]) -> AppResult<()> {
    if msgs.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = msgs.iter().map(|m| m.id).collect();
    let rows = sqlx::query_as::<_, Attachment>(
        "SELECT id, filename, mime, size, width, height, message_id FROM uploads
         WHERE message_id = ANY($1) ORDER BY position, created_at",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let mut by_msg: HashMap<Uuid, Vec<Attachment>> = HashMap::new();
    for mut a in rows {
        a.url = file_url(a.id, &a.filename);
        if let Some(m) = a.message_id {
            by_msg.entry(m).or_default().push(a);
        }
    }
    for m in msgs.iter_mut() {
        m.attachments = by_msg.remove(&m.id).unwrap_or_default();
    }
    Ok(())
}

/// Joint mes fichiers `ids` au message `msg` (dans la transaction de l'envoi). Erreur si l'un
/// d'eux n'est pas à moi, n'existe pas ou a déjà servi.
pub async fn attach(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    owner: Uuid,
    msg: Uuid,
    ids: &[Uuid],
) -> AppResult<()> {
    let n = sqlx::query(
        "UPDATE uploads SET message_id = $1, used = true, position = array_position($2::uuid[], id)
         WHERE id = ANY($2) AND owner_id = $3 AND NOT used AND message_id IS NULL",
    )
    .bind(msg)
    .bind(ids)
    .bind(owner)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    if n as usize != ids.len() {
        return Err(AppError::BadRequest("pièce jointe introuvable ou déjà envoyée".into()));
    }
    Ok(())
}

/// Ménage : fichiers des messages supprimés par cascade, ancien avatar / ancienne bannière,
/// fichiers jamais utilisés depuis 24 h ; et aperçus de liens périmés.
pub async fn sweep(state: &AppState) -> AppResult<()> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "DELETE FROM uploads up WHERE up.message_id IS NULL
           AND (up.used OR up.created_at < now() - interval '1 day')
           AND up.created_at < now() - interval '10 minutes'
           AND NOT EXISTS (SELECT 1 FROM users WHERE avatar_id = up.id OR banner->>'upload_id' = up.id::text)
           AND NOT EXISTS (SELECT 1 FROM guilds WHERE icon_id = up.id OR banner_id = up.id)
           AND NOT EXISTS (SELECT 1 FROM guild_emojis WHERE file_id = up.id)
         RETURNING up.id",
    )
    .fetch_all(&state.db)
    .await?;
    remove_files(state, &ids).await;
    sqlx::query("DELETE FROM link_previews WHERE fetched_at < now() - interval '1 day'").execute(&state.db).await?;
    if !ids.is_empty() {
        tracing::info!("ménage : {} fichier(s) supprimé(s)", ids.len());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffing() {
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        assert_eq!(classify(png, "text/html"), "image/png");
        assert_eq!(classify(b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml"), "image/svg+xml");
        assert!(!is_inline(&classify(b"<svg/>", "image/svg+xml")));
        // Un « PNG » qui n'en est pas un n'est pas affiché.
        assert!(!is_inline(&classify(b"<html><script>", "image/png")));
        assert_eq!(classify(b"\x00\x01garbage", "image/png"), "application/octet-stream");
        assert_eq!(classify(b"hello", "text/plain; charset=x"), "application/octet-stream");
        assert_eq!(classify(b"hello", "text/plain"), "text/plain");
    }

    #[test]
    fn filenames() {
        assert_eq!(clean_filename("../../etc/passwd"), "passwd");
        assert_eq!(clean_filename("caf%C3%A9%20noir.png"), "café noir.png");
        assert_eq!(clean_filename(""), "fichier");
        assert_eq!(clean_filename(".htaccess"), "htaccess");
        assert_eq!(pct("café noir.png"), "caf%C3%A9%20noir.png");
        assert!(disposition(false, "a\"b.svg").starts_with("attachment; filename=\"a_b.svg\""));
    }
}
