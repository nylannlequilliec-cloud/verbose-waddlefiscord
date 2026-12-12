mod admin;
mod auth;
mod error;
mod gateway;
mod gifs;
mod guilds;
mod lot5;
mod messages;
mod models;
mod profiles;
mod perms;
mod ratelimit;
mod roles;
mod routes;
mod state;
mod unfurl;
mod uploads;
mod voice;

use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::routing::get;
use sqlx::postgres::PgPoolOptions;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use crate::state::AppState;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();
    // TLS (Postgres, API LiveKit) : rustls avec ring, sans OpenSSL ni compilation C d'aws-lc.
    #[allow(deprecated)] // « pas de post-quantique » : sans importance pour ces liaisons.
    let _ = rustls::crypto::ring::default_provider().install_default();

    // Commandes d'administration : `fiscord-server reset-password <pseudo>`.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if !args.is_empty() {
        return admin::run(&args).await;
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "fiscord_server=info,tower_http=info".into()),
        )
        .init();

    let database_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://fiscord:fiscord@localhost:5432/fiscord".into());
    // Sans code d'invitation solide, n'importe qui pourrait s'inscrire : on refuse de démarrer.
    let invite_code = match std::env::var("FISCORD_INVITE_CODE") {
        Ok(c) if c.trim().len() >= 6 => c.trim().to_owned(),
        Ok(_) => return Err("FISCORD_INVITE_CODE doit faire au moins 6 caractères".into()),
        Err(_) if cfg!(debug_assertions) => {
            tracing::warn!("FISCORD_INVITE_CODE non défini : code de dev « fiscord-dev »");
            "fiscord-dev".into()
        }
        Err(_) => return Err("FISCORD_INVITE_CODE manquant".into()),
    };
    let addr: SocketAddr = std::env::var("FISCORD_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()?;

    // Appels : LIVEKIT_URL (wss://…), LIVEKIT_API_KEY et LIVEKIT_API_SECRET. Sans eux, les appels sont désactivés.
    let livekit = match (std::env::var("LIVEKIT_URL"), std::env::var("LIVEKIT_API_KEY"), std::env::var("LIVEKIT_API_SECRET")) {
        (Ok(url), Ok(key), Ok(secret)) if !url.is_empty() && !key.is_empty() && secret.len() >= 32 => {
            // API LiveKit (sortir quelqu'un d'un appel) : LIVEKIT_HTTP_URL, ou LIVEKIT_URL en http(s).
            let http_url = voice::http_url(&url, std::env::var("LIVEKIT_HTTP_URL").ok().as_deref());
            let http = reqwest::Client::builder().timeout(Duration::from_secs(5)).no_proxy().build()?;
            tracing::info!("appels activés via {url} (API LiveKit : {http_url})");
            Some(Arc::new(state::LiveKit { url, http_url, key, secret, http }))
        }
        _ => {
            tracing::warn!("LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET (32+ caractères) absents : appels désactivés");
            None
        }
    };
    let db = PgPoolOptions::new().max_connections(10).connect(&database_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;
    voice::close_open_calls(&db).await;

    let limiter = Arc::new(ratelimit::RateLimiter::default());
    {
        let l = limiter.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(600)).await;
                l.sweep();
            }
        });
    }
    // Fichiers envoyés : FISCORD_UPLOAD_DIR (./uploads par défaut), FISCORD_MAX_UPLOAD_MB (50 par défaut).
    let upload_dir = std::path::PathBuf::from(std::env::var("FISCORD_UPLOAD_DIR").unwrap_or_else(|_| "./uploads".into()));
    std::fs::create_dir_all(&upload_dir)?;
    let max_mb: u64 = std::env::var("FISCORD_MAX_UPLOAD_MB").ok().and_then(|v| v.parse().ok()).unwrap_or(50).clamp(1, 2048);
    // Clé de signature des URL du proxy d'images : FISCORD_MEDIA_SECRET, sinon tirée au hasard
    // une fois pour toutes et gardée en base (les URL restent valables après un redémarrage).
    let secret = match std::env::var("FISCORD_MEDIA_SECRET") {
        Ok(s) if s.len() >= 32 => s,
        _ => {
            sqlx::query("INSERT INTO server_settings (key, value) VALUES ('media_secret', $1) ON CONFLICT DO NOTHING")
                .bind(auth::new_token())
                .execute(&db)
                .await?;
            sqlx::query_scalar("SELECT value FROM server_settings WHERE key = 'media_secret'").fetch_one(&db).await?
        }
    };
    let klipy_key = std::env::var("KLIPY_API_KEY").ok().map(|k| k.trim().to_owned()).filter(|k| !k.is_empty());
    if klipy_key.is_none() {
        tracing::warn!("KLIPY_API_KEY absent : recherche de GIF désactivée");
    }
    tracing::info!("fichiers dans {} ({max_mb} Mo max)", upload_dir.display());
    let media = Arc::new(state::Media::new(upload_dir, max_mb * 1024 * 1024, secret.into_bytes(), klipy_key));

    let state = AppState {
        db,
        limiter,
        invite_code: Arc::new(invite_code),
        conns: Arc::new(Default::default()),
        voice: Arc::new(Default::default()),
        livekit,
        media,
        presence: Arc::new(Default::default()),
    };
    {
        // Ménage des fichiers : toutes les heures (et au démarrage).
        let st = state.clone();
        tokio::spawn(async move {
            loop {
                if let Err(e) = uploads::sweep(&st).await {
                    tracing::warn!("ménage des fichiers : {e:?}");
                }
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
        });
    }

    let app = routes::router()
        .route("/ws", get(gateway::ws_handler))
        // Le navigateur garde la réponse CORS 2 h : plus de requête OPTIONS avant chaque appel.
        .layer(CorsLayer::permissive().max_age(Duration::from_secs(7200)))
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    tracing::info!("Fiscord serveur sur http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
