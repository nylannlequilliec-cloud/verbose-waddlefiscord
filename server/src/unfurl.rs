//! Aperçus de liens et proxy d'images : le serveur va chercher les pages et images à la place de l'app
//! (l'app ne contacte jamais de site tiers). Protection SSRF stricte : http(s) seulement, adresses
//! internes refusées à chaque résolution DNS (y compris à la connexion) et à chaque redirection.
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use hmac::{Hmac, Mac};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use url::{Host, Url};

use crate::{
    auth::{bearer, user_from_token, AuthUser, ClientIp},
    error::{AppError, AppResult},
    state::AppState,
};

const PAGE_MAX: usize = 1024 * 1024;
const IMAGE_MAX: usize = 8 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
const TIMEOUT: Duration = Duration::from_secs(5);
/// Images que le proxy accepte de relayer (le SVG, qui peut contenir du script, est exclu).
const PROXY_IMAGES: &[&str] = &[
    "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/vnd.microsoft.icon",
];

pub fn router() -> Router<AppState> {
    Router::new().route("/api/unfurl", get(unfurl)).route("/api/proxy", get(proxy))
}

// ---------------------------------------------------------------- SSRF

/// Adresse publique joignable ? (boucle locale, réseaux privés, lien local, CGNAT, multicast,
/// non spécifiée, documentation, réservée… sont refusées, en IPv4 comme en IPv6).
pub fn ip_allowed(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4_allowed(v4),
        IpAddr::V6(v6) => v6_allowed(v6),
    }
}

fn v4_allowed(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(a == 0                                   // 0.0.0.0/8
        || a == 10                             // privé
        || a == 127                            // boucle locale
        || (a == 100 && (64..128).contains(&b)) // CGNAT 100.64/10
        || (a == 169 && b == 254)              // lien local (métadonnées cloud)
        || (a == 172 && (16..32).contains(&b)) // privé
        || (a == 192 && b == 168)              // privé
        || (a == 192 && b == 0 && c == 0)      // IETF 192.0.0/24
        || (a == 192 && b == 0 && c == 2)      // documentation
        || (a == 198 && (b == 18 || b == 19))  // tests de performance
        || (a == 198 && b == 51 && c == 100)   // documentation
        || (a == 203 && b == 0 && c == 113)    // documentation
        || a >= 224) // multicast, réservé, diffusion
}

fn v6_allowed(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    // Adresses IPv4 enrobées : IPv4-mapped (::ffff:a.b.c.d), compatibles (::a.b.c.d), NAT64 (64:ff9b::/96).
    if let Some(v4) = ip.to_ipv4_mapped() {
        return v4_allowed(v4);
    }
    if s[..6] == [0, 0, 0, 0, 0, 0] || s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        let v4 = Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8);
        return !ip.is_unspecified() && !ip.is_loopback() && v4_allowed(v4);
    }
    if s[0] == 0x2002 {
        // 6to4 : l'adresse IPv4 suit.
        return v4_allowed(Ipv4Addr::new((s[1] >> 8) as u8, s[1] as u8, (s[2] >> 8) as u8, s[2] as u8));
    }
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_multicast()
        || (s[0] & 0xfe00) == 0xfc00 // ULA fc00::/7
        || (s[0] & 0xffc0) == 0xfe80 // lien local
        || (s[0] & 0xffc0) == 0xfec0 // site local (obsolète)
        || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
        || (s[0] == 0x2001 && s[1] == 0) // Teredo
        || (s[0] == 0x0100 && s[1..4] == [0, 0, 0])) // 100::/64 (rejet)
}

/// Résolveur DNS du client HTTP : seules les adresses publiques sont gardées, au moment même
/// de la connexion (pas de « DNS rebinding » entre la vérification et la requête).
struct SafeResolver;

impl Resolve for SafeResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> =
                tokio::net::lookup_host((host.as_str(), 0)).await?.filter(|a| ip_allowed(a.ip())).collect();
            if addrs.is_empty() {
                return Err("adresse interdite".into());
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

pub fn safe_client() -> reqwest::Client {
    reqwest::Client::builder()
        // Jamais de proxy système : il résoudrait les noms à notre place, sans nos vérifications.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(SafeResolver))
        .connect_timeout(Duration::from_secs(4))
        .timeout(TIMEOUT)
        .user_agent("Mozilla/5.0 (compatible; FiscordBot/1.0; link preview)")
        .build()
        .expect("client HTTP")
}

/// Adresse refusée (400) : schéma, identifiants, port, hôte interne.
#[derive(Debug)]
pub struct Refused(&'static str);

/// Vérifications sans réseau : http(s), pas d'identifiants, port web, hôte non interne.
pub fn check_url(u: &Url) -> Result<(), Refused> {
    if !matches!(u.scheme(), "http" | "https") {
        return Err(Refused("seuls les liens http et https sont acceptés"));
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err(Refused("lien avec identifiants refusé"));
    }
    if !matches!(u.port_or_known_default(), Some(80 | 443 | 8080 | 8443)) {
        return Err(Refused("port non autorisé"));
    }
    let ok = match u.host() {
        Some(Host::Ipv4(ip)) => v4_allowed(ip),
        Some(Host::Ipv6(ip)) => v6_allowed(ip),
        Some(Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            !(d == "localhost" || d.ends_with(".localhost") || d.ends_with(".local") || d.ends_with(".internal") || !d.contains('.'))
        }
        None => false,
    };
    if ok { Ok(()) } else { Err(Refused("adresse interne refusée")) }
}

/// Le nom résout-il vers une adresse interne ? (Le résolveur du client revérifie à la connexion.)
async fn resolves_inside(u: &Url) -> bool {
    let Some(Host::Domain(d)) = u.host() else { return false };
    match tokio::net::lookup_host((d, u.port_or_known_default().unwrap_or(80))).await {
        Ok(mut addrs) => addrs.any(|a| !ip_allowed(a.ip())),
        Err(_) => false, // nom inconnu : échouera plus loin
    }
}

/// Analyse et vérifie une adresse donnée par l'app (400 si refusée).
async fn parse_target(raw: &str) -> AppResult<Url> {
    if raw.len() > 2048 {
        return Err(AppError::BadRequest("lien trop long".into()));
    }
    let mut u = Url::parse(raw.trim()).map_err(|_| AppError::BadRequest("lien invalide".into()))?;
    u.set_fragment(None);
    check_url(&u).map_err(|r| AppError::BadRequest(r.0.into()))?;
    if resolves_inside(&u).await {
        return Err(AppError::BadRequest("adresse interne refusée".into()));
    }
    Ok(u)
}

/// GET en suivant au plus 3 redirections, chacune revérifiée.
async fn get_following(http: &reqwest::Client, mut u: Url, accept: &str) -> Option<(Url, reqwest::Response)> {
    for _ in 0..=MAX_REDIRECTS {
        check_url(&u).ok()?;
        let resp = http
            .get(u.clone())
            .header(header::ACCEPT, accept)
            .header(header::ACCEPT_LANGUAGE, "fr,en;q=0.8")
            .send()
            .await
            .ok()?;
        if resp.status().is_redirection() {
            let loc = resp.headers().get(header::LOCATION)?.to_str().ok()?;
            u = u.join(loc).ok()?;
            u.set_fragment(None);
            continue;
        }
        return resp.status().is_success().then_some((u, resp));
    }
    None
}

fn mime_of(resp: &reqwest::Response) -> String {
    resp.headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

/// Lit au plus `max` octets. `cut` : tronquer au-delà (page) ; sinon échec (image).
async fn read_limited(mut resp: reqwest::Response, max: usize, cut: bool) -> Option<Vec<u8>> {
    if !cut && resp.content_length().is_some_and(|n| n > max as u64) {
        return None;
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.ok()? {
        if buf.len() + chunk.len() > max {
            if !cut {
                return None;
            }
            buf.extend_from_slice(&chunk[..max - buf.len()]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Some(buf)
}

// ---------------------------------------------------------------- proxy signé

fn mac(secret: &[u8], url: &str) -> Hmac<Sha256> {
    let mut m = Hmac::<Sha256>::new_from_slice(secret).expect("clé HMAC");
    m.update(url.as_bytes());
    m
}

/// URL relative du proxy pour une image, signée : utilisable dans <img src> sans connexion.
pub fn proxy_url(state: &AppState, url: &str) -> String {
    let sig = hex::encode(&mac(&state.media.secret, url).finalize().into_bytes()[..16]);
    format!("/api/proxy?url={}&sig={sig}", crate::uploads::pct(url))
}

fn sig_ok(state: &AppState, url: &str, sig: &str) -> bool {
    match hex::decode(sig) {
        Ok(b) if b.len() == 16 => mac(&state.media.secret, url).verify_truncated_left(&b).is_ok(),
        _ => false,
    }
}

#[derive(Deserialize)]
struct ProxyQuery {
    url: String,
    sig: Option<String>,
}

/// GET /api/proxy?url=…&sig=… (URL signée par le serveur) ou avec Authorization: Bearer.
/// Images seulement (8 Mo max), type vérifié dans les octets.
async fn proxy(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Query(q): Query<ProxyQuery>,
) -> AppResult<Response> {
    let signed = q.sig.as_deref().is_some_and(|s| sig_ok(&state, &q.url, s));
    if !signed {
        let token = bearer(&headers).ok_or(AppError::Unauthorized)?;
        user_from_token(&state, token).await?;
    }
    if !state.limiter.check(&format!("proxy:{ip}"), 300, Duration::from_secs(60)) {
        return Err(AppError::TooMany);
    }
    let u = parse_target(&q.url).await?;
    let fail = || AppError::NotFoundMsg("image indisponible".into());
    let body = tokio::time::timeout(Duration::from_secs(8), async {
        let (_, resp) = get_following(&state.media.http, u, "image/*").await?;
        if !mime_of(&resp).starts_with("image/") {
            return None;
        }
        read_limited(resp, IMAGE_MAX, false).await
    })
    .await
    .ok()
    .flatten()
    .ok_or_else(fail)?;
    let mime = infer::get(&body).map(|t| t.mime_type()).filter(|m| PROXY_IMAGES.contains(m)).ok_or_else(fail)?;
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(mime)),
            (header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400")),
            (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
            (header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(crate::uploads::FILE_CSP)),
        ],
        body,
    )
        .into_response())
}

// ---------------------------------------------------------------- aperçus

/// Aperçu tel qu'enregistré (image = adresse d'origine, absolue).
#[derive(Debug, Default, Serialize, Deserialize, Clone, PartialEq)]
pub struct Preview {
    pub url: String,
    /// link | image | video | youtube
    pub kind: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site_name: Option<String>,
    pub image: Option<String>,
    pub color: Option<String>,
    pub video_id: Option<String>,
    /// og:type et twitter:card (ex. « summary_large_image » : grande image).
    pub og_type: Option<String>,
    pub card: Option<String>,
}

#[derive(Deserialize)]
struct UnfurlQuery {
    url: String,
}

/// GET /api/unfurl?url=… → {url, kind, title, description, site_name, image, color, video_id, og_type, card}.
/// `image` est une URL relative du proxy signé. 400 : lien refusé ; 404 : pas d'aperçu.
async fn unfurl(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Query(q): Query<UnfurlQuery>,
) -> AppResult<Json<Preview>> {
    if !state.limiter.check(&format!("unfurl:{uid}"), 40, Duration::from_secs(60)) {
        return Err(AppError::TooMany);
    }
    let u = parse_target(&q.url).await?;
    let key = u.as_str().to_owned();
    let cached: Option<Option<serde_json::Value>> = sqlx::query_scalar(
        "SELECT data FROM link_previews WHERE url = $1
           AND fetched_at > now() - CASE WHEN data IS NULL THEN interval '1 hour' ELSE interval '24 hours' END",
    )
    .bind(&key)
    .fetch_optional(&state.db)
    .await?;
    let preview = match cached {
        Some(data) => data.and_then(|d| serde_json::from_value::<Preview>(d).ok()),
        None => {
            let p = tokio::time::timeout(TIMEOUT, build(&state.media.http, u)).await.ok().flatten();
            // Aperçu YouTube incomplet (page injoignable) : gardé 1 h seulement, comme un échec.
            let partial = p.as_ref().is_some_and(|p| p.kind == "youtube" && p.title.is_none());
            sqlx::query(
                "INSERT INTO link_previews (url, data, fetched_at)
                 VALUES ($1, $2, now() - CASE WHEN $3 THEN interval '23 hours' ELSE interval '0' END)
                 ON CONFLICT (url) DO UPDATE SET data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at",
            )
            .bind(&key)
            .bind(p.as_ref().and_then(|p| serde_json::to_value(p).ok()))
            .bind(partial)
            .execute(&state.db)
            .await?;
            p
        }
    };
    let mut p = preview.ok_or_else(|| AppError::NotFoundMsg("pas d'aperçu pour ce lien".into()))?;
    p.image = p.image.map(|i| proxy_url(&state, &i));
    Ok(Json(p))
}

async fn build(http: &reqwest::Client, u: Url) -> Option<Preview> {
    let yt = youtube_id(&u);
    let base = Preview { url: u.to_string(), ..Default::default() };
    let youtube = |mut p: Preview, id: String| {
        p.kind = "youtube".into();
        if p.image.is_none() {
            p.image = Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
        }
        p.site_name.get_or_insert_with(|| "YouTube".into());
        p.color.get_or_insert_with(|| "#ff0000".into());
        p.video_id = Some(id);
        p
    };
    let Some((final_url, resp)) = get_following(http, u, "text/html,application/xhtml+xml,image/*,video/*;q=0.8").await
    else {
        return yt.map(|id| youtube(base, id));
    };
    let mime = mime_of(&resp);
    if mime.starts_with("image/") && mime != "image/svg+xml" {
        return Some(Preview { kind: "image".into(), image: Some(final_url.to_string()), ..base });
    }
    if matches!(mime.as_str(), "video/mp4" | "video/webm") {
        return Some(Preview { kind: "video".into(), ..base });
    }
    if !matches!(mime.as_str(), "text/html" | "application/xhtml+xml") {
        return yt.map(|id| youtube(base, id));
    }
    let body = read_limited(resp, PAGE_MAX, true).await?;
    let html = String::from_utf8_lossy(&body);
    let mut p = parse_meta(&html, &final_url);
    p.url = base.url.clone();
    if let Some(id) = yt {
        return Some(youtube(p, id));
    }
    if p.title.is_none() && p.description.is_none() && p.image.is_none() {
        return None;
    }
    p.kind = "link".into();
    Some(p)
}

/// Identifiant d'une vidéo YouTube (youtube.com/watch?v=, /shorts/, /embed/, /live/, youtu.be/).
pub fn youtube_id(u: &Url) -> Option<String> {
    let host = u.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").or(host.strip_prefix("m.")).or(host.strip_prefix("music.")).unwrap_or(&host);
    let mut seg = u.path_segments()?;
    let id = match host {
        "youtu.be" => seg.next()?.to_owned(),
        "youtube.com" | "youtube-nocookie.com" => match seg.next()? {
            "watch" => u.query_pairs().find(|(k, _)| k == "v")?.1.into_owned(),
            "shorts" | "embed" | "live" | "v" => seg.next()?.to_owned(),
            _ => return None,
        },
        _ => return None,
    };
    (id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).then_some(id)
}

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest[..rest.len().min(12)].find(';');
        let decoded = end.and_then(|e| {
            let ent = &rest[1..e];
            let c = match ent {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ if ent.starts_with("#x") || ent.starts_with("#X") => char::from_u32(u32::from_str_radix(&ent[2..], 16).ok()?)?,
                _ if ent.starts_with('#') => char::from_u32(ent[1..].parse().ok()?)?,
                _ => return None,
            };
            Some((c, e + 1))
        });
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Texte nettoyé (entités, espaces, caractères de contrôle), `max` caractères au plus, None si vide.
fn tidy(s: &str, max: usize) -> Option<String> {
    let d = decode_entities(s);
    let t: String = d.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).collect();
    if t.is_empty() {
        return None;
    }
    if t.chars().count() > max {
        Some(t.chars().take(max - 1).collect::<String>() + "…")
    } else {
        Some(t)
    }
}

/// Attributs d'une balise (`tag` = texte entre « <meta » et « > »), noms en minuscules.
fn attrs(tag: &str) -> Vec<(String, String)> {
    let b = tag.as_bytes();
    let mut out = vec![];
    let mut i = 0;
    while i < b.len() {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        let start = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'=' && b[i] != b'/' {
            i += 1;
        }
        let name = tag[start..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                let q = b[i];
                let vs = i + 1;
                i = vs;
                while i < b.len() && b[i] != q {
                    i += 1;
                }
                value = tag[vs..i].to_owned();
                i += 1;
            } else {
                let vs = i;
                while i < b.len() && !b[i].is_ascii_whitespace() {
                    i += 1;
                }
                value = tag[vs..i].to_owned();
            }
        }
        if !name.is_empty() {
            out.push((name, value));
        }
        if i == start {
            i += 1;
        }
    }
    out
}

fn hex_color(s: &str) -> Option<String> {
    let s = s.trim();
    let h = s.strip_prefix('#')?;
    ((h.len() == 6 || h.len() == 3) && h.bytes().all(|b| b.is_ascii_hexdigit())).then(|| s.to_ascii_lowercase())
}

/// Métadonnées Open Graph / Twitter d'une page (titre et description classiques en secours).
pub fn parse_meta(html: &str, base: &Url) -> Preview {
    let lower = html.to_ascii_lowercase(); // mêmes positions d'octets que `html`
    let mut p = Preview::default();
    let (mut title, mut desc) = (None, None);
    let mut pos = 0;
    while let Some(i) = lower[pos..].find("<meta") {
        let start = pos + i + 5;
        let Some(end) = lower[start..].find('>') else { break };
        let tag = &html[start..start + end];
        pos = start + end;
        let a = attrs(tag);
        let get = |k: &str| a.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        let key = get("property").or(get("name")).unwrap_or("").to_ascii_lowercase();
        let Some(content) = get("content") else { continue };
        match key.as_str() {
            "og:title" => p.title = p.title.or(tidy(content, 256)),
            "twitter:title" => title = title.or(tidy(content, 256)),
            "og:description" => p.description = p.description.or(tidy(content, 400)),
            "description" | "twitter:description" => desc = desc.or(tidy(content, 400)),
            "og:site_name" => p.site_name = p.site_name.or(tidy(content, 100)),
            "og:type" => p.og_type = p.og_type.or(tidy(content, 50)),
            "twitter:card" => p.card = p.card.or(tidy(content, 50)),
            "theme-color" => p.color = p.color.or(hex_color(content)),
            "og:image" | "og:image:url" | "og:image:secure_url" | "twitter:image" | "twitter:image:src" => {
                if p.image.is_none() {
                    p.image = base
                        .join(decode_entities(content.trim()).as_str())
                        .ok()
                        .filter(|u| matches!(u.scheme(), "http" | "https"))
                        .map(|u| u.to_string());
                }
            }
            _ => {}
        }
    }
    if p.title.is_none() {
        p.title = title.or_else(|| {
            let i = lower.find("<title")?;
            let s = i + lower[i..].find('>')? + 1;
            let e = s + lower[s..].find("</title")?;
            tidy(&html[s..e], 256)
        });
    }
    p.description = p.description.or(desc);
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(s: &str) -> bool {
        ip_allowed(s.parse().unwrap())
    }

    #[test]
    fn ssrf_addresses() {
        for bad in [
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
            "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "ff02::1",
            "::ffff:127.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a00:1", "2002:7f00:1::", "::127.0.0.1",
        ] {
            assert!(!ok(bad), "{bad} devrait être refusée");
        }
        for good in ["1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert!(ok(good), "{good} devrait être acceptée");
        }
    }

    #[test]
    fn urls() {
        let c = |s: &str| check_url(&Url::parse(s).unwrap()).is_ok();
        assert!(!c("http://127.0.0.1/"));
        assert!(!c("http://2130706433/")); // 127.0.0.1 en décimal
        assert!(!c("http://0x7f.1/"));
        assert!(!c("http://[::1]/"));
        assert!(!c("http://169.254.169.254/latest/meta-data/"));
        assert!(!c("http://localhost:8080/"));
        assert!(!c("file:///etc/passwd"));
        assert!(!c("http://user:pw@example.com/"));
        assert!(!c("http://example.com:22/"));
        assert!(c("https://example.com/page"));
    }

    #[test]
    fn youtube() {
        let y = |s: &str| youtube_id(&Url::parse(s).unwrap());
        assert_eq!(y("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(y("https://youtu.be/dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(y("https://m.youtube.com/shorts/dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(y("https://example.com/watch?v=dQw4w9WgXcQ"), None);
    }

    #[test]
    fn meta() {
        let base = Url::parse("https://ex.com/a/b").unwrap();
        let p = parse_meta(
            r##"<html><head><title>Repli</title><META property="og:title" content="Le &amp; titre">
            <meta name=description content='Une description'><meta property="og:image" content="/img.png" />
            <meta name="theme-color" content="#FF8800"><meta name="twitter:card" content="summary_large_image"></head>"##,
            &base,
        );
        assert_eq!(p.title.as_deref(), Some("Le & titre"));
        assert_eq!(p.description.as_deref(), Some("Une description"));
        assert_eq!(p.image.as_deref(), Some("https://ex.com/img.png"));
        assert_eq!(p.color.as_deref(), Some("#ff8800"));
        assert_eq!(p.card.as_deref(), Some("summary_large_image"));
        let q = parse_meta("<title>  Juste &#233;a  </title>", &base);
        assert_eq!(q.title.as_deref(), Some("Juste éa"));
    }
}
