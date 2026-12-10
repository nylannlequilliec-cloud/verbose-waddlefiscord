//! Real-time gateway: one WebSocket per open app, pushes messages, typing and presence.
use std::time::Duration;

use axum::{
    extract::{
        ws::{CloseFrame, Message as WsMsg, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    response::Response,
};
use futures::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

use crate::{
    auth::{token_hash, user_from_token, SESSION_DAYS},
    error::{AppError, AppResult},
    models::{ClientEvent, ServerEvent, User},
    routes::{contacts_of, ev, presence_ev},
    state::{AppState, CloseSignal, Conn, CLOSE_SESSION_REVOKED, CONN_QUEUE},
};

/// Le client envoie un ping toutes les 25 s : sans nouvelles pendant 75 s, la connexion est morte.
const IDLE: Duration = Duration::from_secs(75);
/// Toutes les minutes, on vérifie que la session existe encore (révoquée par la commande
/// d'administration, expirée…). Les révocations faites par ce serveur ferment la socket tout de suite.
const SESSION_CHECK: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
pub struct WsQuery {
    token: String,
}

fn close_frame((code, reason): (u16, &'static str)) -> WsMsg {
    WsMsg::Close(Some(CloseFrame { code, reason: reason.into() }))
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
) -> AppResult<Response> {
    let ws = ws.max_message_size(16 * 1024).max_frame_size(16 * 1024);
    let uid = match user_from_token(&state, &q.token).await {
        Ok(uid) => uid,
        // Session inconnue ou révoquée : on ouvre puis ferme avec 4001, que l'app sait lire
        // (un refus HTTP avant l'ouverture lui arrive comme une simple coupure).
        Err(AppError::Unauthorized) => {
            return Ok(ws.on_upgrade(|mut socket| async move {
                let _ = socket.send(close_frame(CLOSE_SESSION_REVOKED)).await;
            }))
        }
        Err(e) => return Err(e),
    };
    let user = crate::routes::get_user(&state, uid).await?.me();
    let session = token_hash(&q.token);
    Ok(ws.on_upgrade(move |socket| run(socket, state, user, session)))
}

async fn session_alive(state: &AppState, session: &str) -> bool {
    sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE token = $1 AND last_used_at > now() - make_interval(days => $2))",
    )
    .bind(session)
    .bind(SESSION_DAYS)
    .fetch_one(&state.db)
    .await
    .unwrap_or(true) // base injoignable : on ne coupe pas tout le monde pour autant
}

async fn run(socket: WebSocket, state: AppState, user: User, session: String) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::channel::<String>(CONN_QUEUE);
    let (close_tx, mut close_rx) = watch::channel::<CloseSignal>(None);
    let conn_id = Uuid::new_v4();

    let contacts = contacts_of(&state, user.id, false).await.unwrap_or_default();
    state.set_presence(&user);
    let was_online = state.visible_online(user.id);
    state.conns.entry(user.id).or_default().push(Conn {
        id: conn_id,
        session: session.clone(),
        tx: tx.clone(),
        close: close_tx.clone(),
    });

    // Seuls mes contacts (amis, membres de mes groupes et serveurs) me sont montrés en ligne,
    // sauf ceux qui sont invisibles.
    let online: Vec<Uuid> = contacts.iter().copied().filter(|u| *u == user.id || state.visible_online(*u)).collect();
    let statuses = online
        .iter()
        .map(|u| (*u, state.presence.get(u).map(|p| p.0.clone()).unwrap_or_else(|| "online".into())))
        .collect();
    let _ = tx.try_send(ev(&ServerEvent::Hello { user: &user, online, statuses }));
    if !was_online && state.visible_online(user.id) {
        state.send_to_users(&contacts, &presence_ev(&state, user.id, true));
    }

    // Écriture : messages de la file, puis la trame de fermeture si on nous la demande.
    let mut close_w = close_rx.clone();
    let mut writer = tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                changed = close_w.changed() => {
                    let why = if changed.is_ok() { *close_w.borrow() } else { None };
                    if let Some(why) = why {
                        let _ = sink.send(close_frame(why)).await;
                    }
                    break;
                }
                msg = rx.recv() => match msg {
                    Some(text) => if sink.send(WsMsg::Text(text.into())).await.is_err() { break },
                    None => break,
                },
            }
        }
        let _ = sink.close().await;
    });

    let mut check = tokio::time::interval_at(tokio::time::Instant::now() + SESSION_CHECK, SESSION_CHECK);
    check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut closing = false;
    let mut deadline = tokio::time::Instant::now() + IDLE;
    loop {
        let msg = tokio::select! {
            _ = close_rx.changed() => { closing = true; break }
            _ = tokio::time::sleep_until(deadline) => break,
            _ = check.tick() => {
                if !session_alive(&state, &session).await {
                    let _ = close_tx.send(Some(CLOSE_SESSION_REVOKED));
                    closing = true;
                    break;
                }
                continue;
            }
            next = stream.next() => match next {
                Some(Ok(msg)) => msg,
                _ => break,
            },
        };
        deadline = tokio::time::Instant::now() + IDLE;
        let WsMsg::Text(text) = msg else {
            if matches!(msg, WsMsg::Close(_)) {
                break;
            }
            continue;
        };
        match serde_json::from_str::<ClientEvent>(&text) {
            Ok(ClientEvent::Typing { conversation_id }) => {
                // Limite de débit AVANT toute requête SQL.
                if !state.limiter.check(&format!("typing:{}", user.id), 20, Duration::from_secs(10)) {
                    continue;
                }
                let members: Vec<Uuid> = sqlx::query_scalar(
                    "SELECT user_id FROM conversation_members WHERE conversation_id = $1",
                )
                .bind(conversation_id)
                .fetch_all(&state.db)
                .await
                .unwrap_or_default();
                if !members.contains(&user.id) {
                    continue;
                }
                let e = ev(&ServerEvent::Typing { conversation_id, user_id: user.id });
                for m in members.into_iter().filter(|m| *m != user.id) {
                    state.send_to_user(m, &e);
                }
            }
            Ok(ClientEvent::Ping) => {
                let _ = tx.try_send(r#"{"type":"pong"}"#.into());
            }
            Err(_) => {}
        }
    }

    let revoked = *close_rx.borrow() == Some(CLOSE_SESSION_REVOKED);
    // Fermeture demandée : on laisse une seconde à la trame de fermeture pour partir.
    if !closing || tokio::time::timeout(Duration::from_secs(1), &mut writer).await.is_err() {
        writer.abort();
    }
    let now_offline = {
        let mut entry = state.conns.entry(user.id).or_default();
        entry.retain(|c| c.id != conn_id);
        entry.is_empty()
    };
    if now_offline {
        state.conns.remove_if(&user.id, |_, l| l.is_empty());
        let contacts = contacts_of(&state, user.id, false).await.unwrap_or_default();
        let others: Vec<Uuid> = contacts.into_iter().filter(|u| *u != user.id).collect();
        state.send_to_users(&others, &presence_ev(&state, user.id, false));
        if revoked {
            // Plus aucune session valable (déconnexion partout, mot de passe réinitialisé) :
            // sorti de l'appel et de LiveKit, même si LiveKit le croit encore là (appareil volé…).
            crate::voice::drop_everywhere(&state, user.id, crate::voice::End::Left).await;
        } else {
            // Plus aucune app ouverte : on sort de l'appel en cours (sauf si LiveKit l'y voit encore).
            crate::voice::drop_user(&state, user.id).await;
        }
    }
}
