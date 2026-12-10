//! Real-time gateway: one WebSocket per open app, pushes messages, typing and presence.
use axum::{
    extract::{
        ws::{Message as WsMsg, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    response::Response,
};
use futures::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::{
    auth::user_from_token,
    error::AppResult,
    models::{ClientEvent, ServerEvent, User},
    state::{AppState, Conn},
};

#[derive(Deserialize)]
pub struct WsQuery {
    token: String,
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
) -> AppResult<Response> {
    let uid = user_from_token(&state, &q.token).await?;
    let user = sqlx::query_as::<_, User>("SELECT id, username, display_name FROM users WHERE id = $1")
        .bind(uid)
        .fetch_one(&state.db)
        .await?;
    Ok(ws.max_message_size(16 * 1024).max_frame_size(16 * 1024).on_upgrade(move |socket| run(socket, state, user)))
}

async fn run(socket: WebSocket, state: AppState, user: User) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let conn_id = Uuid::new_v4();

    let was_online = state.conns.get(&user.id).map(|l| !l.is_empty()).unwrap_or(false);
    state.conns.entry(user.id).or_default().push(Conn { id: conn_id, tx: tx.clone() });

    let hello = serde_json::to_string(&ServerEvent::Hello { user: &user, online: state.online_users() }).unwrap();
    let _ = tx.send(hello);
    if !was_online {
        let ev = serde_json::to_string(&ServerEvent::Presence { user_id: user.id, online: true }).unwrap();
        state.send_to_all(&ev);
    }

    let writer = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sink.send(WsMsg::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    // Le client envoie un ping toutes les 25 s : sans nouvelles pendant 75 s, la connexion est morte.
    while let Ok(Some(Ok(msg))) = tokio::time::timeout(std::time::Duration::from_secs(75), stream.next()).await {
        let WsMsg::Text(text) = msg else {
            if matches!(msg, WsMsg::Close(_)) {
                break;
            }
            continue;
        };
        match serde_json::from_str::<ClientEvent>(&text) {
            Ok(ClientEvent::Typing { conversation_id }) => {
                let members: Vec<Uuid> = sqlx::query_scalar(
                    "SELECT user_id FROM conversation_members WHERE conversation_id = $1",
                )
                .bind(conversation_id)
                .fetch_all(&state.db)
                .await
                .unwrap_or_default();
                if !state.limiter.check(&format!("typing:{}", user.id), 20, std::time::Duration::from_secs(10))
                    || !members.contains(&user.id)
                {
                    continue;
                }
                let ev = serde_json::to_string(&ServerEvent::Typing { conversation_id, user_id: user.id }).unwrap();
                for m in members.into_iter().filter(|m| *m != user.id) {
                    state.send_to_user(m, &ev);
                }
            }
            Ok(ClientEvent::Ping) => {
                let _ = tx.send(r#"{"type":"pong"}"#.into());
            }
            Err(_) => {}
        }
    }

    writer.abort();
    let now_offline = {
        let mut entry = state.conns.entry(user.id).or_default();
        entry.retain(|c| c.id != conn_id);
        entry.is_empty()
    };
    if now_offline {
        state.conns.remove_if(&user.id, |_, l| l.is_empty());
        let ev = serde_json::to_string(&ServerEvent::Presence { user_id: user.id, online: false }).unwrap();
        state.send_to_all(&ev);
        // Plus aucune app ouverte : on sort de l'appel en cours.
        crate::voice::drop_user(&state, user.id).await;
    }
}
