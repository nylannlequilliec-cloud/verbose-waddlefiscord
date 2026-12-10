use std::time::Duration;

use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{delete, get, post},
    Json, Router,
};
use serde_json::json;
use uuid::Uuid;

use crate::{
    auth::{bearer, dummy_hash, hash_password, new_token, token_hash, verify_password, AuthUser, ClientIp},
    error::{AppError, AppResult},
    models::*,
    state::AppState,
};

const MIN: Duration = Duration::from_secs(60);

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/register", post(register))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/logout-all", post(logout_all))
        .route("/api/me", get(me).patch(update_me))
        .route("/api/me/password", post(change_password))
        .route("/api/users", get(list_users))
        .route("/api/users/search", get(search_users))
        .route("/api/friends", get(list_friends).post(request_friend))
        .route("/api/friends/{id}/accept", post(accept_friend))
        .route("/api/friends/{id}", delete(remove_friend))
        .route("/api/conversations", get(list_conversations).post(create_conversation))
        .route("/api/conversations/{id}", axum::routing::patch(rename_conversation))
        .route("/api/conversations/{id}/members", post(add_members))
        .route("/api/conversations/{id}/members/me", delete(leave_conversation))
        .route("/api/conversations/{id}/read", post(mark_read))
        .route("/api/conversations/{id}/messages", get(list_messages).post(send_message))
        .merge(crate::guilds::router())
        .merge(crate::messages::router())
        .merge(crate::voice::router())
}

pub fn ev(e: &ServerEvent) -> String {
    serde_json::to_string(e).unwrap_or_default()
}

async fn health(State(state): State<AppState>) -> AppResult<&'static str> {
    sqlx::query("SELECT 1").execute(&state.db).await?;
    Ok("ok")
}

fn valid_username(u: &str) -> bool {
    (3..=24).contains(&u.len())
        && u.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.')
}

pub async fn get_user(state: &AppState, id: Uuid) -> AppResult<User> {
    sqlx::query_as::<_, User>("SELECT id, username, display_name FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)
}

async fn create_session(state: &AppState, user: Uuid) -> AppResult<String> {
    let token = new_token();
    sqlx::query("INSERT INTO sessions (token, user_id) VALUES ($1, $2)")
        .bind(token_hash(&token))
        .bind(user)
        .execute(&state.db)
        .await?;
    Ok(token)
}

// ---------------------------------------------------------------- comptes

async fn register(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(req): Json<RegisterReq>,
) -> AppResult<Json<AuthResp>> {
    if !state.limiter.check(&format!("reg:{ip}"), 10, 60 * MIN) {
        return Err(AppError::TooMany);
    }
    // Le code d'invitation ne tient pas compte des majuscules (clavier Android).
    if !req.invite.trim().eq_ignore_ascii_case(state.invite_code.as_str()) {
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

    // Tout ou rien : compte + session.
    let mut tx = state.db.begin().await?;
    let res = sqlx::query("INSERT INTO users (id, username, display_name, password_hash) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(&username)
        .bind(&display)
        .bind(&hash)
        .execute(&mut *tx)
        .await;
    if let Err(sqlx::Error::Database(e)) = &res {
        if e.is_unique_violation() {
            return Err(AppError::Conflict("ce pseudo est déjà pris".into()));
        }
    }
    res?;
    let token = new_token();
    sqlx::query("INSERT INTO sessions (token, user_id) VALUES ($1, $2)")
        .bind(token_hash(&token))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(AuthResp { token, user: get_user(&state, id).await? }))
}

async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(req): Json<LoginReq>,
) -> AppResult<Json<AuthResp>> {
    let username = req.username.trim().to_lowercase();
    if !state.limiter.check(&format!("login-ip:{ip}"), 30, 10 * MIN)
        || !state.limiter.check(&format!("login-user:{username}"), 10, 10 * MIN)
    {
        return Err(AppError::TooMany);
    }
    let row: Option<(Uuid, String)> = sqlx::query_as("SELECT id, password_hash FROM users WHERE username = $1")
        .bind(&username)
        .fetch_optional(&state.db)
        .await?;
    let (id, hash) = match row {
        Some(r) => r,
        None => {
            let _ = verify_password(&req.password, dummy_hash());
            return Err(AppError::BadRequest("pseudo ou mot de passe incorrect".into()));
        }
    };
    if !verify_password(&req.password, &hash) {
        return Err(AppError::BadRequest("pseudo ou mot de passe incorrect".into()));
    }
    let token = create_session(&state, id).await?;
    Ok(Json(AuthResp { token, user: get_user(&state, id).await? }))
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> AppResult<Json<serde_json::Value>> {
    if let Some(t) = bearer(&headers) {
        sqlx::query("DELETE FROM sessions WHERE token = $1")
            .bind(token_hash(t))
            .execute(&state.db)
            .await?;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn logout_all(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<serde_json::Value>> {
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(uid).execute(&state.db).await?;
    state.kick_user(uid);
    Ok(Json(json!({ "ok": true })))
}

async fn me(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<User>> {
    Ok(Json(get_user(&state, uid).await?))
}

async fn update_me(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Json(req): Json<UpdateMeReq>,
) -> AppResult<Json<User>> {
    let name: String = req.display_name.trim().chars().filter(|c| !c.is_control()).take(32).collect();
    if name.is_empty() {
        return Err(AppError::BadRequest("pseudo affiché vide".into()));
    }
    sqlx::query("UPDATE users SET display_name = $1 WHERE id = $2")
        .bind(&name)
        .bind(uid)
        .execute(&state.db)
        .await?;
    let user = get_user(&state, uid).await?;
    state.send_to_all(&ev(&ServerEvent::UserUpdated { user: &user }));
    Ok(Json(user))
}

async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    AuthUser(uid): AuthUser,
    Json(req): Json<PasswordReq>,
) -> AppResult<Json<serde_json::Value>> {
    if !state.limiter.check(&format!("pw:{uid}"), 10, 10 * MIN) {
        return Err(AppError::TooMany);
    }
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(uid)
        .fetch_one(&state.db)
        .await?;
    if !verify_password(&req.current, &hash) {
        return Err(AppError::BadRequest("mot de passe actuel incorrect".into()));
    }
    if req.new.chars().count() < 8 {
        return Err(AppError::BadRequest("nouveau mot de passe : 8 caractères minimum".into()));
    }
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(hash_password(&req.new)?)
        .bind(uid)
        .execute(&state.db)
        .await?;
    // Les autres appareils sont déconnectés, celui-ci reste connecté.
    let keep = bearer(&headers).map(token_hash).unwrap_or_default();
    sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND token <> $2")
        .bind(uid)
        .bind(keep)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- amis

fn pair(a: Uuid, b: Uuid) -> (Uuid, Uuid) {
    if a < b { (a, b) } else { (b, a) }
}

pub async fn are_friends(state: &AppState, a: Uuid, b: Uuid) -> AppResult<bool> {
    let (lo, hi) = pair(a, b);
    Ok(sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM friendships WHERE user_low = $1 AND user_high = $2 AND accepted)",
    )
    .bind(lo)
    .bind(hi)
    .fetch_one(&state.db)
    .await?)
}

async fn friends_of(state: &AppState, uid: Uuid) -> AppResult<Friends> {
    let rows: Vec<(Uuid, String, String, bool, Uuid)> = sqlx::query_as(
        "SELECT u.id, u.username, u.display_name, f.accepted, f.requested_by
         FROM friendships f
         JOIN users u ON u.id = CASE WHEN f.user_low = $1 THEN f.user_high ELSE f.user_low END
         WHERE f.user_low = $1 OR f.user_high = $1
         ORDER BY u.display_name",
    )
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    let mut out = Friends { friends: vec![], incoming: vec![], outgoing: vec![] };
    for (id, username, display_name, accepted, by) in rows {
        let u = User { id, username, display_name };
        if accepted {
            out.friends.push(u)
        } else if by == uid {
            out.outgoing.push(u)
        } else {
            out.incoming.push(u)
        }
    }
    Ok(out)
}

async fn list_friends(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<Friends>> {
    Ok(Json(friends_of(&state, uid).await?))
}

/// Utilisateurs visibles = moi + mes amis acceptés + les membres de mes serveurs
/// (pour afficher les auteurs des messages des salons).
async fn list_users(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<Vec<User>>> {
    let mut f = friends_of(&state, uid).await?.friends;
    let co = sqlx::query_as::<_, User>(
        "SELECT DISTINCT u.id, u.username, u.display_name FROM users u
         JOIN guild_members a ON a.user_id = u.id
         JOIN guild_members b ON b.guild_id = a.guild_id AND b.user_id = $1
         WHERE u.id <> $1",
    )
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    for u in co {
        if !f.iter().any(|x| x.id == u.id) {
            f.push(u);
        }
    }
    f.push(get_user(&state, uid).await?);
    Ok(Json(f))
}

async fn search_users(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<Vec<SearchHit>>> {
    let q = q.q.trim().trim_start_matches('@').to_lowercase();
    if q.chars().count() < 2 {
        return Ok(Json(vec![]));
    }
    if !state.limiter.check(&format!("search:{uid}"), 60, MIN) {
        return Err(AppError::TooMany);
    }
    let pattern = format!("{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let users = sqlx::query_as::<_, User>(
        "SELECT id, username, display_name FROM users
         WHERE id <> $1 AND (username LIKE $2 OR lower(display_name) LIKE $2)
         ORDER BY username LIMIT 10",
    )
    .bind(uid)
    .bind(&pattern)
    .fetch_all(&state.db)
    .await?;
    let rel = friends_of(&state, uid).await?;
    let has = |l: &Vec<User>, id: Uuid| l.iter().any(|u| u.id == id);
    Ok(Json(
        users
            .into_iter()
            .map(|u| {
                let relation = if has(&rel.friends, u.id) {
                    "friend"
                } else if has(&rel.incoming, u.id) {
                    "incoming"
                } else if has(&rel.outgoing, u.id) {
                    "outgoing"
                } else {
                    "none"
                };
                SearchHit { user: u, relation }
            })
            .collect(),
    ))
}

async fn request_friend(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Json(req): Json<FriendReq>,
) -> AppResult<Json<serde_json::Value>> {
    if !state.limiter.check(&format!("friend:{uid}"), 30, 60 * MIN) {
        return Err(AppError::TooMany);
    }
    let username = req.username.trim().trim_start_matches('@').to_lowercase();
    let target: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE username = $1")
        .bind(&username)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::BadRequest(format!("personne ne s'appelle @{username}")))?;
    if target == uid {
        return Err(AppError::BadRequest("tu ne peux pas t'ajouter toi-même".into()));
    }
    let (lo, hi) = pair(uid, target);
    let existing: Option<(bool, Uuid)> =
        sqlx::query_as("SELECT accepted, requested_by FROM friendships WHERE user_low = $1 AND user_high = $2")
            .bind(lo)
            .bind(hi)
            .fetch_optional(&state.db)
            .await?;
    match existing {
        Some((true, _)) => return Err(AppError::Conflict("vous êtes déjà amis".into())),
        Some((false, by)) if by == uid => return Err(AppError::Conflict("demande déjà envoyée".into())),
        // L'autre m'avait déjà demandé : on accepte directement.
        Some((false, _)) => {
            sqlx::query("UPDATE friendships SET accepted = true WHERE user_low = $1 AND user_high = $2")
                .bind(lo)
                .bind(hi)
                .execute(&state.db)
                .await?;
        }
        None => {
            sqlx::query("INSERT INTO friendships (user_low, user_high, requested_by) VALUES ($1, $2, $3)")
                .bind(lo)
                .bind(hi)
                .bind(uid)
                .execute(&state.db)
                .await?;
        }
    }
    let e = ev(&ServerEvent::FriendsChanged);
    state.send_to_user(uid, &e);
    state.send_to_user(target, &e);
    Ok(Json(json!({ "ok": true })))
}

async fn accept_friend(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(other): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (lo, hi) = pair(uid, other);
    let n = sqlx::query(
        "UPDATE friendships SET accepted = true
         WHERE user_low = $1 AND user_high = $2 AND NOT accepted AND requested_by <> $3",
    )
    .bind(lo)
    .bind(hi)
    .bind(uid)
    .execute(&state.db)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(AppError::NotFound);
    }
    let e = ev(&ServerEvent::FriendsChanged);
    state.send_to_user(uid, &e);
    state.send_to_user(other, &e);
    Ok(Json(json!({ "ok": true })))
}

/// Refuser une demande, annuler la sienne, ou retirer un ami.
async fn remove_friend(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(other): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (lo, hi) = pair(uid, other);
    sqlx::query("DELETE FROM friendships WHERE user_low = $1 AND user_high = $2")
        .bind(lo)
        .bind(hi)
        .execute(&state.db)
        .await?;
    let e = ev(&ServerEvent::FriendsChanged);
    state.send_to_user(uid, &e);
    state.send_to_user(other, &e);
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- discussions

pub async fn is_member(state: &AppState, conv: Uuid, user: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2)",
    )
    .bind(conv)
    .bind(user)
    .fetch_one(&state.db)
    .await?)
}

pub async fn member_ids(state: &AppState, conv: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar("SELECT user_id FROM conversation_members WHERE conversation_id = $1")
        .bind(conv)
        .fetch_all(&state.db)
        .await?)
}

/// `viewer` sert à compter ses messages non lus.
pub async fn load_conversation(state: &AppState, id: Uuid, viewer: Option<Uuid>) -> AppResult<Conversation> {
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
         WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    let unread = match viewer {
        Some(v) => sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM messages m
             JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = $2
             WHERE m.conversation_id = $1 AND m.author_id <> $2 AND m.created_at > cm.last_read_at",
        )
        .bind(id)
        .bind(v)
        .fetch_one(&state.db)
        .await?,
        None => 0,
    };
    Ok(Conversation { id, name, is_group, members, last_message, unread, is_default: false })
}

async fn list_conversations(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
) -> AppResult<Json<Vec<Conversation>>> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT c.id FROM conversations c
         JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = $1
         WHERE c.guild_id IS NULL
         ORDER BY COALESCE((SELECT max(created_at) FROM messages WHERE conversation_id = c.id), c.created_at) DESC",
    )
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        out.push(load_conversation(&state, id, Some(uid)).await?);
    }
    Ok(Json(out))
}

async fn check_friends(state: &AppState, uid: Uuid, ids: &[Uuid]) -> AppResult<()> {
    for m in ids {
        if !are_friends(state, uid, *m).await? {
            return Err(AppError::BadRequest("tu ne peux ajouter que tes amis".into()));
        }
    }
    Ok(())
}

async fn broadcast_conv(state: &AppState, id: Uuid) -> AppResult<Conversation> {
    let conv = load_conversation(state, id, None).await?;
    let e = ev(&ServerEvent::ConversationCreated { conversation: &conv });
    for m in &conv.members {
        state.send_to_user(m.id, &e);
    }
    Ok(conv)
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
    check_friends(&state, uid, &members).await?;

    let is_group = members.len() > 1;
    // Même discussion réutilisée : directe entre deux personnes, ou groupe avec exactement les mêmes membres.
    let mut all = members.clone();
    all.push(uid);
    all.sort();
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT c.id FROM conversations c
         WHERE c.is_group = $2 AND c.guild_id IS NULL
           AND (SELECT array_agg(user_id ORDER BY user_id) FROM conversation_members WHERE conversation_id = c.id) = $1
         LIMIT 1",
    )
    .bind(&all)
    .bind(is_group)
    .fetch_optional(&state.db)
    .await?;
    if let Some(id) = existing {
        return Ok(Json(load_conversation(&state, id, Some(uid)).await?));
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
    for m in &all {
        sqlx::query("INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)")
            .bind(id)
            .bind(m)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(broadcast_conv(&state, id).await?))
}

async fn group_guard(state: &AppState, conv: Uuid, uid: Uuid) -> AppResult<()> {
    if !is_member(state, conv, uid).await? {
        return Err(AppError::Forbidden);
    }
    let (is_group, in_guild): (bool, bool) =
        sqlx::query_as("SELECT is_group, guild_id IS NOT NULL FROM conversations WHERE id = $1")
            .bind(conv)
            .fetch_one(&state.db)
            .await?;
    if in_guild {
        return Err(AppError::BadRequest("action impossible sur un salon".into()));
    }
    if !is_group {
        return Err(AppError::BadRequest("impossible sur cette discussion".into()));
    }
    Ok(())
}

async fn rename_conversation(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
    Json(req): Json<RenameReq>,
) -> AppResult<Json<Conversation>> {
    group_guard(&state, conv, uid).await?;
    let name: String = req.name.trim().chars().filter(|c| !c.is_control()).take(48).collect();
    sqlx::query("UPDATE conversations SET name = NULLIF($1, '') WHERE id = $2")
        .bind(&name)
        .bind(conv)
        .execute(&state.db)
        .await?;
    Ok(Json(broadcast_conv(&state, conv).await?))
}

async fn add_members(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
    Json(req): Json<AddMembersReq>,
) -> AppResult<Json<Conversation>> {
    group_guard(&state, conv, uid).await?;
    check_friends(&state, uid, &req.member_ids).await?;
    for m in req.member_ids.iter().take(50) {
        sqlx::query("INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(conv)
            .bind(m)
            .execute(&state.db)
            .await?;
    }
    Ok(Json(broadcast_conv(&state, conv).await?))
}

async fn leave_conversation(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    group_guard(&state, conv, uid).await?;
    sqlx::query("DELETE FROM conversation_members WHERE conversation_id = $1 AND user_id = $2")
        .bind(conv)
        .bind(uid)
        .execute(&state.db)
        .await?;
    state.send_to_user(uid, &ev(&ServerEvent::ConversationRemoved { conversation_id: conv }));
    if !member_ids(&state, conv).await?.is_empty() {
        broadcast_conv(&state, conv).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn mark_read(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    sqlx::query("UPDATE conversation_members SET last_read_at = now() WHERE conversation_id = $1 AND user_id = $2")
        .bind(conv)
        .bind(uid)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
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
    let mut msgs = sqlx::query_as::<_, Message>(&format!(
        "SELECT {} FROM messages
         WHERE conversation_id = $1 AND ($2::timestamptz IS NULL OR created_at < $2)
         ORDER BY created_at DESC, id DESC LIMIT $3",
        crate::messages::MSG_COLS
    ))
    .bind(conv)
    .bind(q.before)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    msgs.reverse();
    crate::messages::hydrate(&state, &mut msgs).await?;
    Ok(Json(msgs))
}

/// Retire les caractères de contrôle (sauf retour à la ligne / tabulation).
pub fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').collect::<String>().trim().to_owned()
}

pub fn is_blank(s: &str) -> bool {
    s.chars().all(|c| c.is_whitespace() || matches!(c, '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}'))
}

async fn send_message(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(conv): Path<Uuid>,
    Json(req): Json<SendMessageReq>,
) -> AppResult<Json<Message>> {
    if !state.limiter.check(&format!("msg:{uid}"), 30, Duration::from_secs(10)) {
        return Err(AppError::TooMany);
    }
    let content = crate::messages::check_content(&req.content)?;
    if !is_member(&state, conv, uid).await? {
        return Err(AppError::Forbidden);
    }
    // On ne répond qu'à un message de la même discussion.
    if let Some(r) = req.reply_to_id {
        let same: Option<Uuid> = sqlx::query_scalar("SELECT conversation_id FROM messages WHERE id = $1")
            .bind(r)
            .fetch_optional(&state.db)
            .await?;
        if same != Some(conv) {
            return Err(AppError::BadRequest("le message cité est introuvable dans cette discussion".into()));
        }
    }
    let mut msg = sqlx::query_as::<_, Message>(&format!(
        "INSERT INTO messages (id, conversation_id, author_id, content, reply_to_id) VALUES ($1, $2, $3, $4, $5)
         RETURNING {}",
        crate::messages::MSG_COLS
    ))
    .bind(Uuid::new_v4())
    .bind(conv)
    .bind(uid)
    .bind(&content)
    .bind(req.reply_to_id)
    .fetch_one(&state.db)
    .await?;
    if msg.reply_to_id.is_some() {
        crate::messages::hydrate(&state, std::slice::from_mut(&mut msg)).await?;
    }
    // Envoyer un message = avoir lu la discussion.
    sqlx::query("UPDATE conversation_members SET last_read_at = $3 WHERE conversation_id = $1 AND user_id = $2")
        .bind(conv)
        .bind(uid)
        .bind(msg.created_at)
        .execute(&state.db)
        .await?;
    let e = ev(&ServerEvent::MessageCreated { message: &msg });
    for m in member_ids(&state, conv).await? {
        state.send_to_user(m, &e);
    }
    Ok(Json(msg))
}
