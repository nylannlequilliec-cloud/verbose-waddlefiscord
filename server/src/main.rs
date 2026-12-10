mod auth;
mod error;
mod gateway;
mod guilds;
mod messages;
mod models;
mod ratelimit;
mod routes;
mod state;
mod voice;

use std::{net::SocketAddr, sync::Arc};

use axum::routing::get;
use sqlx::postgres::PgPoolOptions;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use crate::state::AppState;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();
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
            tracing::info!("appels activés via {url}");
            Some(Arc::new(state::LiveKit { url, key, secret }))
        }
        _ => {
            tracing::warn!("LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET (32+ caractères) absents : appels désactivés");
            None
        }
    };
    let db = PgPoolOptions::new().max_connections(10).connect(&database_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;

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
    let state = AppState {
        db,
        limiter,
        invite_code: Arc::new(invite_code),
        conns: Arc::new(Default::default()),
        voice: Arc::new(Default::default()),
        livekit,
    };

    let app = routes::router()
        .route("/ws", get(gateway::ws_handler))
        .layer(CorsLayer::permissive())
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
