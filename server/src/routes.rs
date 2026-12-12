use std::{collections::HashMap, time::Duration};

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
        .route("/api/blocks/{id}", axum::routing::put(block_user).delete(unblock_user))
        .route("/api/conversations", get(list_conversations).post(create_conversation))
        .route("/api/conversations/{id}", axum::routing::patch(rename_conversation))
        .route("/api/conversations/{id}/members", post(add_members))
        .route("/api/conversations/{id}/members/me", delete(leave_conversation))
        .route("/api/conversations/{id}/read", post(mark_read))
        .route("/api/conversations/{id}/messages", get(list_messages).post(send_message))
        .merge(crate::guilds::router())
        .merge(crate::roles::router())
        .merge(crate::messages::router())
        .merge(crate::voice::router())
        .merge(crate::uploads::router())
        .merge(crate::unfurl::router())
        .merge(crate::gifs::router())
        .merge(crate::profiles::router())
        .merge(crate::lot5::router())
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
    sqlx::query_as::<_, User>(&format!("SELECT {USER_COLS} FROM users u WHERE u.id = $1"))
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
    // Le code d'invitation ne tient pas compte des majuscules (clavier Android). On accepte aussi un lien
    // ou un code d'invitation de serveur encore valable : le nouveau compte entre alors dans ce serveur.
    let invite = crate::lot5::invite_code_of(&req.invite);
    let guild_code = if invite.eq_ignore_ascii_case(state.invite_code.as_str()) {
        None
    } else if crate::guilds::valid_invite_guild(&state, &crate::guilds::norm_code(&invite)).await.is_ok() {
        Some(invite.clone())
    } else {
        return Err(AppError::ForbiddenMsg("code d'invitation incorrect ou expiré".into()));
    };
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
    if let Some(code) = guild_code {
        // Le compte existe déjà : si le serveur refuse (invitation épuisée entre-temps), on n'échoue pas l'inscription.
        if let Err(e) = crate::guilds::join_with_code(&state, id, &code).await {
            tracing::info!("inscription par invitation {code} : serveur non rejoint ({e})");
        }
    }
    Ok(Json(AuthResp { token, user: get_user(&state, id).await?.me() }))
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
    Ok(Json(AuthResp { token, user: get_user(&state, id).await?.me() }))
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
    // Toutes les apps ouvertes (celle-ci comprise) sont déconnectées : WebSocket fermée avec 4001,
    // et sorties de l'appel en cours (et de LiveKit).
    state.close_sessions(uid, None);
    crate::voice::drop_everywhere(&state, uid, crate::voice::End::Left).await;
    Ok(Json(json!({ "ok": true })))
}

async fn me(State(state): State<AppState>, AuthUser(uid): AuthUser) -> AppResult<Json<User>> {
    Ok(Json(get_user(&state, uid).await?.me()))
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
    // Seulement aux personnes qui me connaissent (amis, demandes en cours, groupes et serveurs communs).
    Ok(Json(crate::profiles::announce(&state, uid).await?))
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
        .bind(&keep)
        .execute(&state.db)
        .await?;
    // ... et leurs WebSockets sont fermées tout de suite (code 4001).
    state.close_sessions(uid, Some(&keep));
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

/// Les « contacts » d'une personne, elle comprise : amis (et, si `pending`, demandes en cours),
/// membres de ses discussions et de ses serveurs. Eux seuls voient sa présence et ses changements de nom.
pub async fn contacts_of(state: &AppState, uid: Uuid, pending: bool) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT $1::uuid
         UNION SELECT CASE WHEN f.user_low = $1 THEN f.user_high ELSE f.user_low END
               FROM friendships f WHERE (f.user_low = $1 OR f.user_high = $1) AND (f.accepted OR $2)
         UNION SELECT b.user_id FROM conversation_members a
               JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.user_id = $1
         UNION SELECT b.user_id FROM guild_members a
               JOIN guild_members b ON b.guild_id = a.guild_id WHERE a.user_id = $1",
    )
    .bind(uid)
    .bind(pending)
    .fetch_all(&state.db)
    .await?)
}

/// `a` et `others` viennent de devenir contacts (ami accepté, groupe ou serveur en commun) :
/// chacun apprend tout de suite si l'autre est en ligne.
pub fn share_presence(state: &AppState, a: Uuid, others: &[Uuid]) {
    let a_online = state.visible_online(a);
    let a_ev = presence_ev(state, a, true);
    for o in others.iter().copied().filter(|o| *o != a) {
        if a_online {
            state.send_to_user(o, &a_ev);
        }
        if state.visible_online(o) {
            state.send_to_user(a, &presence_ev(state, o, true));
        }
    }
}

/// Événement `presence` {user_id, online, status, custom_status} de `u`, vu par les autres :
/// hors ligne ou invisible → status « offline » ; statut personnalisé caché si invisible ou expiré.
pub fn presence_ev(state: &AppState, u: Uuid, online: bool) -> String {
    let (status, custom) = state.presence.get(&u).map(|p| p.clone()).unwrap_or_else(|| ("online".into(), None));
    let invisible = status == "invisible";
    let custom = custom.filter(|c| !invisible && c.live());
    let status = if online && !invisible { status.as_str() } else { "offline" };
    ev(&ServerEvent::Presence { user_id: u, online: online && !invisible, status, custom_status: custom.as_ref() })
}

async fn friends_of(state: &AppState, uid: Uuid) -> AppResult<Friends> {
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(flatten)]
        user: User,
        accepted: bool,
        requested_by: Uuid,
    }
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT {USER_COLS}, f.accepted, f.requested_by
         FROM friendships f
         JOIN users u ON u.id = CASE WHEN f.user_low = $1 THEN f.user_high ELSE f.user_low END
         WHERE f.user_low = $1 OR f.user_high = $1
         ORDER BY u.display_name"
    ))
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    let blocked = sqlx::query_as::<_, User>(&format!(
        "SELECT {USER_COLS} FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = $1 ORDER BY u.display_name"
    ))
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    let mut out = Friends { friends: vec![], incoming: vec![], outgoing: vec![], blocked };
    for Row { user: u, accepted, requested_by: by } in rows {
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
    let co = sqlx::query_as::<_, User>(&format!(
        "SELECT DISTINCT {USER_COLS} FROM users u
         JOIN guild_members a ON a.user_id = u.id
         JOIN guild_members b ON b.guild_id = a.guild_id AND b.user_id = $1
         WHERE u.id <> $1"
    ))
    .bind(uid)
    .fetch_all(&state.db)
    .await?;
    for u in co {
        if !f.iter().any(|x| x.id == u.id) {
            f.push(u);
        }
    }
    f.push(get_user(&state, uid).await?.me());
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
    let users = sqlx::query_as::<_, User>(&format!(
        "SELECT {USER_COLS} FROM users u
         WHERE u.id <> $1 AND (u.username LIKE $2 OR lower(u.display_name) LIKE $2)
         ORDER BY u.username LIMIT 10"
    ))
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
                let relation = if has(&rel.blocked, u.id) {
                    "blocked"
                } else if has(&rel.friends, u.id) {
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
    if blocked_between(&state, uid, target).await? {
        return Err(AppError::BadRequest("impossible d'envoyer une demande à cette personne".into()));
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
            share_presence(&state, uid, &[target]);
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
    share_presence(&state, uid, &[other]);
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

/// L'un des deux a bloqué l'autre.
pub async fn blocked_between(state: &AppState, a: Uuid, b: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1))",
    )
    .bind(a)
    .bind(b)
    .fetch_one(&state.db)
    .await?)
}

/// Discussion privée (à deux, hors groupe) entre deux personnes dont l'une a bloqué l'autre.
pub async fn dm_blocked(state: &AppState, conv: Uuid) -> AppResult<bool> {
    let row: Option<(bool, Option<Uuid>)> = sqlx::query_as("SELECT is_group, guild_id FROM conversations WHERE id = $1")
        .bind(conv)
        .fetch_optional(&state.db)
        .await?;
    let Some((false, None)) = row else { return Ok(false) };
    let ids = member_ids(state, conv).await?;
    if ids.len() != 2 {
        return Ok(false);
    }
    blocked_between(state, ids[0], ids[1]).await
}

/// Bloquer : plus d'amitié (ni de demande), plus de messages privés ni d'appels entre nous.
async fn block_user(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(other): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    if other == uid {
        return Err(AppError::BadRequest("tu ne peux pas te bloquer toi-même".into()));
    }
    get_user(&state, other).await?;
    let (lo, hi) = pair(uid, other);
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM friendships WHERE user_low = $1 AND user_high = $2").bind(lo).bind(hi).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(uid)
        .bind(other)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let e = ev(&ServerEvent::FriendsChanged);
    state.send_to_user(uid, &e);
    state.send_to_user(other, &e);
    Ok(Json(json!({ "ok": true })))
}

async fn unblock_user(
    State(state): State<AppState>,
    AuthUser(uid): AuthUser,
    Path(other): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    sqlx::query("DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2").bind(uid).bind(other).execute(&state.db).await?;
    state.send_to_user(uid, &ev(&ServerEvent::FriendsChanged));
    Ok(Json(json!({ "ok": true })))
}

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
    load_conversations(state, &[id], viewer).await?.pop().ok_or(AppError::NotFound)
}

/// Plusieurs discussions d'un coup, dans l'ordre de `ids` (celles qui n'existent pas sont omises) :
/// 4 requêtes au total, quel que soit le nombre de discussions.
pub async fn load_conversations(state: &AppState, ids: &[Uuid], viewer: Option<Uuid>) -> AppResult<Vec<Conversation>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let heads: Vec<(Uuid, Option<String>, bool)> =
        sqlx::query_as("SELECT id, name, is_group FROM conversations WHERE id = ANY($1)")
            .bind(ids)
            .fetch_all(&state.db)
            .await?;
    #[derive(sqlx::FromRow)]
    struct Row {
        conversation_id: Uuid,
        #[sqlx(flatten)]
        user: User,
    }
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT m.conversation_id, {USER_COLS} FROM conversation_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.conversation_id = ANY($1) ORDER BY m.joined_at"
    ))
    .bind(ids)
    .fetch_all(&state.db)
    .await?;
    let mut members: HashMap<Uuid, Vec<User>> = HashMap::new();
    for r in rows {
        let self_view = viewer == Some(r.user.id);
        members.entry(r.conversation_id).or_default().push(User { self_view, ..r.user });
    }
    let mut last_msgs = sqlx::query_as::<_, Message>(
        "SELECT DISTINCT ON (conversation_id) id, conversation_id, author_id, content, created_at FROM messages
         WHERE conversation_id = ANY($1) ORDER BY conversation_id, created_at DESC, id DESC",
    )
    .bind(ids)
    .fetch_all(&state.db)
    .await?;
    crate::uploads::hydrate_attachments(state, &mut last_msgs).await?;
    let mut last: HashMap<Uuid, Message> = last_msgs
    .into_iter()
    .map(|m| (m.conversation_id, m))
    .collect();
    let mut unread: HashMap<Uuid, i64> = HashMap::new();
    if let Some(v) = viewer {
        let rows: Vec<(Uuid, i64)> = sqlx::query_as(
            "SELECT cm.conversation_id, count(m.id) FROM conversation_members cm
             LEFT JOIN messages m ON m.conversation_id = cm.conversation_id
                  AND m.author_id <> cm.user_id AND m.created_at > cm.last_read_at
             WHERE cm.user_id = $2 AND cm.conversation_id = ANY($1)
             GROUP BY cm.conversation_id",
        )
        .bind(ids)
        .bind(v)
        .fetch_all(&state.db)
        .await?;
        unread.extend(rows);
    }
    let mut heads: HashMap<Uuid, (Option<String>, bool)> = heads.into_iter().map(|(id, n, g)| (id, (n, g))).collect();
    Ok(ids
        .iter()
        .filter_map(|id| {
            let (name, is_group) = heads.remove(id)?;
            Some(Conversation {
                id: *id,
                name,
                is_group,
                members: members.remove(id).unwrap_or_default(),
                last_message: last.remove(id),
                unread: unread.get(id).copied().unwrap_or(0),
                is_default: false,
            })
        })
        .collect())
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
    Ok(Json(load_conversations(&state, &ids, Some(uid)).await?))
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
    if members.len() + 1 > MAX_GROUP_MEMBERS {
        return Err(AppError::BadRequest(format!("{MAX_GROUP_MEMBERS} personnes maximum")));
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
    let conv = broadcast_conv(&state, id).await?;
    // Les membres d'un groupe qui ne se connaissaient pas apprennent qui est en ligne.
    if is_group {
        for m in &all {
            share_presence(&state, *m, &all);
        }
    }
    Ok(Json(conv))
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
    let mut ids = req.member_ids;
    ids.sort();
    ids.dedup();
    if ids.len() > MAX_GROUP_MEMBERS {
        return Err(AppError::BadRequest(format!("{MAX_GROUP_MEMBERS} personnes maximum dans un groupe")));
    }
    check_friends(&state, uid, &ids).await?;
    let mut tx = state.db.begin().await?;
    // Verrou sur la discussion : deux ajouts simultanés ne dépassent pas la limite.
    sqlx::query("SELECT id FROM conversations WHERE id = $1 FOR UPDATE").bind(conv).execute(&mut *tx).await?;
    let current: Vec<Uuid> = sqlx::query_scalar("SELECT user_id FROM conversation_members WHERE conversation_id = $1")
        .bind(conv)
        .fetch_all(&mut *tx)
        .await?;
    let new: Vec<Uuid> = ids.into_iter().filter(|m| !current.contains(m)).collect();
    if current.len() + new.len() > MAX_GROUP_MEMBERS {
        return Err(AppError::BadRequest(format!("{MAX_GROUP_MEMBERS} personnes maximum dans un groupe")));
    }
    for m in &new {
        sqlx::query("INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(conv)
            .bind(m)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    let out = broadcast_conv(&state, conv).await?;
    let all: Vec<Uuid> = out.members.iter().map(|u| u.id).collect();
    for m in &new {
        share_presence(&state, *m, &all);
    }
    Ok(Json(out))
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
    // Parti du groupe pendant un appel de ce groupe : sorti de l'appel (et de LiveKit).
    if !crate::voice::drop_member(&state, conv, uid, crate::voice::End::Left).await {
        crate::voice::remove_participant(&state, conv, uid);
    }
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
    let mut attachments: Vec<Uuid> = Vec::with_capacity(req.attachment_ids.len());
    for a in &req.attachment_ids {
        if !attachments.contains(a) {
            attachments.push(*a);
        }
    }
    if attachments.len() > crate::uploads::MAX_ATTACHMENTS {
        return Err(AppError::BadRequest(format!("{} pièces jointes maximum", crate::uploads::MAX_ATTACHMENTS)));
    }
    // Avec des pièces jointes, le texte peut être vide.
    let content = if !attachments.is_empty() && is_blank(&clean(&req.content)) {
        String::new()
    } else {
        crate::messages::check_content(&req.content)?
    };
    if !is_member(&state, conv, uid).await? {
        return Err(AppError::Forbidden);
    }
    if dm_blocked(&state, conv).await? {
        return Err(AppError::ForbiddenMsg("message non envoyé : l'un de vous a bloqué l'autre".into()));
    }
    // Salon de serveur : droit d'écrire, de joindre des fichiers, mode lent, exclusion temporaire.
    if let Some(ch) = crate::perms::channel_of_conv(&state.db, conv).await? {
        let (me, p) = crate::perms::in_channel(&state.db, &ch, uid).await?;
        if me.timed_out() {
            return Err(AppError::ForbiddenMsg("tu es exclu temporairement de ce serveur".into()));
        }
        crate::perms::need(p, crate::perms::SEND, "ce salon est en lecture seule pour toi")?;
        if !attachments.is_empty() {
            crate::perms::need(p, crate::perms::ATTACH, "tu n'as pas le droit d'envoyer des fichiers ici")?;
        }
        if ch.slowmode_secs > 0 && p & (crate::perms::MANAGE_MESSAGES | crate::perms::MANAGE_CHANNELS) == 0 {
            let last: Option<chrono::DateTime<chrono::Utc>> =
                sqlx::query_scalar("SELECT max(created_at) FROM messages WHERE conversation_id = $1 AND author_id = $2")
                    .bind(conv)
                    .bind(uid)
                    .fetch_one(&state.db)
                    .await?;
            if let Some(t) = last {
                let wait = ch.slowmode_secs as i64 - (chrono::Utc::now() - t).num_seconds();
                if wait > 0 {
                    return Err(AppError::BadRequest(format!("mode lent : encore {wait} s avant ton prochain message")));
                }
            }
        }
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
    let mut tx = state.db.begin().await?;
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
    .fetch_one(&mut *tx)
    .await?;
    if !attachments.is_empty() {
        crate::uploads::attach(&mut tx, uid, msg.id, &attachments).await?;
    }
    tx.commit().await?;
    if msg.reply_to_id.is_some() || !attachments.is_empty() {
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
