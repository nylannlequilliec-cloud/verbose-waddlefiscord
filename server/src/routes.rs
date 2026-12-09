use axum::{
    extract::{Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use uuid::Uuid;

use crate::{
    auth::{hash_password, new_token, verify_password, AuthUser},
    error::{AppError, AppResult},
    models::*,
    state::AppState,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(|| async { "ok" }))
        .route("/api/register", post(register))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/me", get(me).patch(update_me))
        .route("/api/users", get(list_users))
        .route("/api/conversations", get(list_conversations).post(create_conversation))
        .route(
            "/api/conversations/{id}/messages",
            get(list_messages).post(send_message),
        )
}

fn valid_username(u: &str) -> bool {
    (3..=24).contains(&u.len())
        && u.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.')
}

async fn get_user(state: &AppState, id: Uuid) -> AppResult<User> {
    sqlx::query_as::<_, User>("SELECT id, username, display_name FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)
}

async fn create_session(state: &AppState, user: Uuid) -> AppResult<String> {
    let token = new_token();
    sqlx::query("INSERT INTO sessions (token, user_id) VALUES ($1, $2)")
        .bind(&token)
        .bind(user)
        .execute(&state.db)
        .await?;
    Ok(token)
}

/// Everyone joins the default "Général" group on sign-up.
async fn join_default_group(state: &AppState, user: Uuid) -> AppResult<()> {
    let mut tx = state.db.begin().await?;
    let existing: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM conversations WHERE is_default LIMIT 1")
            .fetch_optional(&mut *tx)
            .await?;
    let conv = match existing {
        Some(id) => id,
        None => {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO conversations (id, name, is_group, is_default) VALUES ($1, 'Général', true, true)")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            id
        }
    };
    sqlx::query("INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(conv)
        .bind(user)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn register(State(state): State<AppState>, Json(req): Json<RegisterReq>) -> AppResult<Json<AuthResp>> {
    if req.invite.trim() != state.invite_code.as_str() {
        return Err(AppError::Forbidden);
    }
    let username = req.username.trim().to_lowercase();
    if !valid_username(&username) {
        return Err(AppError::BadRequest(
            "pseudo : 3 à 24 caractères, lettres minuscules, chiffres, _ ou .".into(),
        ));
    }
    if req.password.chars().count() < 8 {
        return Err(AppError::BadRequest("mot de passe : 8 caractères minimum".into()));
    }
    let display = req
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&username)
        .chars()
        .take(32)
        .collect::<String>();
    let id = Uuid::new_v4();
    let hash = hash_password(&req.password)?;
    let res = sqlx::query("INSERT INTO users (id, username, display_name, password_hash) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(&username)
        .bind(&display)
        .bind(&hash)
        .execute(&state.db)
        .await;
    if let Err(sqlx::Error::Database(e)) = &res {
        if e.is_unique_violation() {
            return Err(AppError::Conflict("ce pseudo est déjà pris".into()));
        }
    }
    res?;
    join_default_group(&state, id).await?;
    let token = create_session(&state, id).await?;
    Ok(Json(AuthResp { token, user: get_user(&state, id).await? }))
}

async fn login(State(state): State<AppState>, Json(req): Json<LoginReq>) -> AppResult<Json<AuthResp>> {
    let username = req.username.trim().to_lowercase();
    let row: Option<(Uuid, String)> =
        sqlx::query_as("SELECT id, password_hash FROM users WHERE username = $1")
            .bind(&username)
            .fetch_optional(&state.db)
            .await?;
    let Some((id, hash)) = row else {
        return Err(AppError::Unauthorized);
    };
    if !verify_password(&req.password, &hash) {
        return Err(AppError::Unauthorized);
    }
    let token = create_session(&state, id).await?;
    Ok(Json(AuthResp { token, user: get_user(&state, id).await? }))
}

async fn logout(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    AuthUser(_): AuthUser,
) -> AppResult<Json<serde_json::Value>> {
    if let Some(t) = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
    {
        sqlx::query("DELETE FROM sessions WHERE token = $1").bind(t).execute(&state.db).await?;
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn me(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<User>> {
    Ok(Json(get_user(&state, uid).await?))
}

async fn update_me(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Json(req): Json<UpdateMeReq>,
) -> AppResult<Json<User>> {
    let name: String = req.display_name.trim().chars().take(32).collect();
    if name.is_empty() {
        return Err(AppError::BadRequest("pseudo affiché vide".into()));
    }
    sqlx::query("UPDATE users SET display_name = $1 WHERE id = $2")
        .bind(&name)
        .bind(uid)
        .execute(&state.db)
        .await?;
    let user = get_user(&state, uid).await?;
    let ev = serde_json::to_string(&ServerEvent::UserUpdated { user: &user }).unwrap();
    state.send_to_all(&ev);
    Ok(Json(user))
}

async fn list_users(State(state): State<AppState>, AuthUser(_): AuthUser) -> AppResult<Json<Vec<User>>> {
    let users = sqlx::query_as::<_, User>("SELECT id, username, display_name FROM users ORDER BY display_name")
        .fetch_all(&state.db)
        .await?;
    Ok(Json(users))
}

async fn is_member(state: &AppState, conv: Uuid, user: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2)",
    )
    .bind(conv)
    .bind(user)
    .fetch_one(&state.db)
    .await?)
}

pub async fn load_conversation(state: &AppState, id: Uuid) -> AppResult<Conversation> {
    let (name, is_group): (Option<String>, bool) =
        sqlx::query_as("SELECT name, is_group FROM conversations WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;
    let members = sqlx::query_as::<_, User>(
        "SELECT u.id, u.username, u.display_name FROM users u
         JOIN conversation_members m ON m.user_id = u.id
         WHERE m.conversation_id = $1 ORDER BY m.joined_at",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let last_message = sqlx::query_as::<_, Message>(
        "SELECT id, conversation_id, author_id, content, created_at FROM messages
         WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    Ok(Conversation { id, name, is_group, members, last_message })
}

async fn list_conversations(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
) -> AppResult<Json<Vec<Conversation>>> {
    // Small groups of friends: a handful of conversations, simple N+1 loading is fine for now.
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT c.id FROM conversations c
         JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = $1
         ORDER BY COALESCE((SELECT max(created_at) FROM messages WHERE conversation_id = c.id), c.created_at) DESC",
    )
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        out.push(load_conversation(&state, id).await?);
    }
    Ok(Json(out))
}

async fn create_conversation(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Json(req): Json<CreateConversationReq>,
) -> AppResult<Json<Conversation>> {
    let mut members: Vec<Uuid> = req.member_ids.into_iter().filter(|m| *m != uid).collect();
    members.sort();
    members.dedup();
    if members.is_empty() {
        return Err(AppError::BadRequest("choisis au moins une personne".into()));
    }
    if members.len() > 50 {
        return Err(AppError::BadRequest("50 personnes maximum".into()));
    }
    let known: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE id = ANY($1)")
        .bind(&members)
        .fetch_one(&state.db)
        .await?;
    if known as usize != members.len() {
        return Err(AppError::BadRequest("personne inconnue".into()));
    }

    let is_group = members.len() > 1;
    // Reuse an existing direct conversation between the same two people.
    if !is_group {
        let existing: Option<Uuid> = sqlx::query_scalar(
            "SELECT c.id FROM conversations c
             WHERE NOT c.is_group
               AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = $1)
               AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = $2)
             LIMIT 1",
        )
        .bind(uid)
        .bind(members[0])
        .fetch_optional(&state.db)
        .await?;
        if let Some(id) = existing {
            return Ok(Json(load_conversation(&state, id).await?));
        }
    }

    let name = req
        .name
        .map(|n| n.trim().chars().take(48).collect::<String>())
        .filter(|n| !n.is_empty() && is_group);
    let id = Uuid::new_v4();
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO conversations (id, name, is_group) VALUES ($1, $2, $3)")
        .bind(id)
        .bind(&name)
        .bind(is_group)
        .execute(&mut *tx)
        .await?;
    for m in std::iter::once(uid).chain(members.iter().copied()) {
        sqlx::query("INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)")
            .bind(id)
            .bind(m)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    let conv = load_conversation(&state, id).await?;
    let ev = serde_json::to_string(&ServerEvent::ConversationCreated { conversation: &conv }).unwrap();
    for m in &conv.members {
        state.send_to_user(m.id, &ev);
    }
    Ok(Json(conv))
}

async fn list_messages(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
    Query(q): Query<HistoryQuery>,
) -> AppResult<Json<Vec<Message>>> {
    if !is_member(&state, conv, uid).await? {
        return Err(AppError::Forbidden);
    }
    let limit = q.limit.unwrap_or(50).clamp(1, 100);
    let mut msgs = sqlx::query_as::<_, Message>(
        "SELECT id, conversation_id, author_id, content, created_at FROM messages
         WHERE conversation_id = $1 AND ($2::timestamptz IS NULL OR created_at < $2)
         ORDER BY created_at DESC LIMIT $3",
    )
    .bind(conv)
    .bind(q.before)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    msgs.reverse(); // oldest first, easier to render
    Ok(Json(msgs))
}

async fn send_message(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
    Json(req): Json<SendMessageReq>,
) -> AppResult<Json<Message>> {
    let content = req.content.trim();
    if content.is_empty() {
        return Err(AppError::BadRequest("message vide".into()));
    }
    if content.chars().count() > 4000 {
        return Err(AppError::BadRequest("4000 caractères maximum".into()));
    }
    if !is_member(&state, conv, uid).await? {
        return Err(AppError::Forbidden);
    }
    let msg = sqlx::query_as::<_, Message>(
        "INSERT INTO messages (id, conversation_id, author_id, content) VALUES ($1, $2, $3, $4)
         RETURNING id, conversation_id, author_id, content, created_at",
    )
    .bind(Uuid::new_v4())
    .bind(conv)
    .bind(uid)
    .bind(content)
    .fetch_one(&state.db)
    .await?;

    let members: Vec<Uuid> =
        sqlx::query_scalar("SELECT user_id FROM conversation_members WHERE conversation_id = $1")
            .bind(conv)
            .fetch_all(&state.db)
            .await?;
    let ev = serde_json::to_string(&ServerEvent::MessageCreated { message: &msg }).unwrap();
    for m in members {
        state.send_to_user(m, &ev);
    }
    Ok(Json(msg))
}
