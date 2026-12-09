mod auth;
mod error;
mod gateway;
mod models;
mod routes;
mod state;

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
    let invite_code = std::env::var("FISCORD_INVITE_CODE").unwrap_or_else(|_| {
        tracing::warn!("FISCORD_INVITE_CODE non défini : code d'invitation de dev « fiscord-dev »");
        "fiscord-dev".into()
    });
    let addr: SocketAddr = std::env::var("FISCORD_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()?;

    let db = PgPoolOptions::new().max_connections(10).connect(&database_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;

    let state = AppState {
        db,
        invite_code: Arc::new(invite_code),
        conns: Arc::new(Default::default()),
    };

    let app = routes::router()
        .route("/ws", get(gateway::ws_handler))
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    tracing::info!("Fiscord serveur sur http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}
