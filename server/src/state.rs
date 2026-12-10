use std::sync::Arc;

use dashmap::DashMap;
use sqlx::PgPool;
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

/// Taille de la file d'envoi d'une connexion. Pleine = client trop lent : on le coupe.
pub const CONN_QUEUE: usize = 256;

/// Code de fermeture WebSocket : session révoquée ou expirée (l'app doit se reconnecter).
pub const CLOSE_SESSION_REVOKED: (u16, &str) = (4001, "session_revoked");
/// Code de fermeture WebSocket : client trop lent (file d'envoi pleine). L'app peut se reconnecter.
pub const CLOSE_TOO_SLOW: (u16, &str) = (1013, "too_slow");

/// Demande de fermeture d'une connexion : (code WebSocket, raison), None tant qu'elle reste ouverte.
pub type CloseSignal = Option<(u16, &'static str)>;

/// One open WebSocket of a user (a user can have the app open on PC and phone).
pub struct Conn {
    pub id: Uuid,
    /// Empreinte du jeton de session utilisé par cette connexion.
    pub session: String,
    pub tx: mpsc::Sender<String>,
    /// Demande de fermeture (code, raison) : la boucle du gateway ferme la socket.
    pub close: watch::Sender<CloseSignal>,
}

impl Conn {
    fn shut(&self, why: (u16, &'static str)) {
        self.close.send_if_modified(|v| {
            if v.is_none() {
                *v = Some(why);
                true
            } else {
                false
            }
        });
    }
}

/// Un appel vocal : une discussion (guild = None) ou un salon vocal de serveur.
#[derive(Clone, Debug)]
pub struct VoiceRoom {
    pub id: Uuid,
    pub guild: Option<Uuid>,
}

/// Présence d'une personne dans un appel.
#[derive(Clone, Debug)]
pub struct VoiceEntry {
    pub room: VoiceRoom,
    /// Arrivée dans l'appel (ordre d'affichage).
    pub since: chrono::DateTime<chrono::Utc>,
    /// Session LiveKit vue arriver (webhook participant_joined) pour cette entrée.
    pub lk_sid: Option<String>,
}

/// Accès au serveur média LiveKit (absent = appels désactivés).
pub struct LiveKit {
    /// Adresse donnée aux apps (wss://…).
    pub url: String,
    /// Adresse HTTP de l'API LiveKit (RoomService), vue depuis ce serveur.
    pub http_url: String,
    pub key: String,
    pub secret: String,
    pub http: reqwest::Client,
}

/// Fichiers, aperçus de liens, proxy d'images et GIF.
pub struct Media {
    /// Dossier des fichiers envoyés (FISCORD_UPLOAD_DIR).
    pub upload_dir: std::path::PathBuf,
    /// Taille maximale d'un fichier, en octets (FISCORD_MAX_UPLOAD_MB).
    pub max_upload: u64,
    /// Clé de signature des URL du proxy d'images.
    pub secret: Vec<u8>,
    /// Client HTTP protégé contre le SSRF (adresses internes refusées, redirections suivies à la main).
    pub http: reqwest::Client,
    /// Clé de l'API Klipy (GIF). Absente : GIF désactivés.
    pub klipy_key: Option<String>,
    /// GIF tendance gardés 10 minutes.
    pub trending: std::sync::Mutex<Option<(std::time::Instant, Vec<crate::gifs::Gif>)>>,
}

impl Media {
    pub fn new(upload_dir: std::path::PathBuf, max_upload: u64, secret: Vec<u8>, klipy_key: Option<String>) -> Self {
        Media { upload_dir, max_upload, secret, http: crate::unfurl::safe_client(), klipy_key, trending: Default::default() }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub limiter: Arc<crate::ratelimit::RateLimiter>,
    pub invite_code: Arc<String>,
    /// user id -> open connections
    pub conns: Arc<DashMap<Uuid, Vec<Conn>>>,
    /// user id -> appel en cours. Une personne est dans un seul appel à la fois.
    pub voice: Arc<DashMap<Uuid, VoiceEntry>>,
    pub livekit: Option<Arc<LiveKit>>,
    pub media: Arc<Media>,
    /// Statut choisi et statut personnalisé des personnes connectées (mis à jour à la connexion
    /// et quand le profil change).
    pub presence: Arc<DashMap<Uuid, (String, Option<crate::models::CustomStatus>)>>,
}

impl AppState {
    pub fn send_to_user(&self, user: Uuid, payload: &str) {
        if let Some(list) = self.conns.get(&user) {
            for c in list.iter() {
                if let Err(mpsc::error::TrySendError::Full(_)) = c.tx.try_send(payload.to_owned()) {
                    tracing::warn!("connexion {} de {user} trop lente : fermée", c.id);
                    c.shut(CLOSE_TOO_SLOW);
                }
            }
        }
    }

    pub fn send_to_users(&self, users: &[Uuid], payload: &str) {
        for u in users {
            self.send_to_user(*u, payload);
        }
    }

    /// Ferme (code 4001) les connexions temps réel d'un utilisateur, sauf celles de la session `keep`
    /// (empreinte du jeton). Utilisé par « déconnexion partout » et le changement de mot de passe.
    pub fn close_sessions(&self, user: Uuid, keep: Option<&str>) {
        if let Some(list) = self.conns.get(&user) {
            for c in list.iter().filter(|c| Some(c.session.as_str()) != keep) {
                c.shut(CLOSE_SESSION_REVOKED);
            }
        }
    }

    pub fn is_online(&self, user: Uuid) -> bool {
        self.conns.get(&user).map(|l| !l.is_empty()).unwrap_or(false)
    }

    /// En ligne aux yeux des autres : connecté et pas invisible.
    pub fn visible_online(&self, user: Uuid) -> bool {
        self.is_online(user) && self.presence.get(&user).map_or(true, |p| p.0 != "invisible")
    }

    pub fn set_presence(&self, u: &crate::models::User) {
        self.presence.insert(u.id, (u.raw_status().to_owned(), u.stored_custom_status()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> AppState {
        AppState {
            db: sqlx::postgres::PgPoolOptions::new().connect_lazy("postgres://x@localhost/x").unwrap(),
            limiter: Default::default(),
            invite_code: Arc::new("test-invite".into()),
            conns: Default::default(),
            voice: Default::default(),
            livekit: None,
            media: {
                #[allow(deprecated)]
                let _ = rustls::crypto::ring::default_provider().install_default();
                Arc::new(Media::new("/tmp".into(), 1, vec![0; 32], None))
            },
            presence: Default::default(),
        }
    }

    fn conn(session: &str, queue: usize) -> (Conn, mpsc::Receiver<String>, watch::Receiver<CloseSignal>) {
        let (tx, rx) = mpsc::channel(queue);
        let (close, close_rx) = watch::channel(None);
        (Conn { id: Uuid::new_v4(), session: session.into(), tx, close }, rx, close_rx)
    }

    #[tokio::test]
    async fn slow_connection_is_closed() {
        let s = state();
        let u = Uuid::new_v4();
        let (c, _rx, close) = conn("a", 2);
        s.conns.entry(u).or_default().push(c);
        s.send_to_user(u, "1");
        s.send_to_user(u, "2");
        assert_eq!(*close.borrow(), None);
        s.send_to_user(u, "3"); // file pleine
        assert_eq!(*close.borrow(), Some(CLOSE_TOO_SLOW));
    }

    #[tokio::test]
    async fn close_sessions_keeps_current() {
        let s = state();
        let u = Uuid::new_v4();
        let (a, _ra, close_a) = conn("a", 4);
        let (b, _rb, close_b) = conn("b", 4);
        s.conns.entry(u).or_default().extend([a, b]);
        s.close_sessions(u, Some("a"));
        assert_eq!(*close_a.borrow(), None);
        assert_eq!(*close_b.borrow(), Some(CLOSE_SESSION_REVOKED));
        s.close_sessions(u, None);
        assert_eq!(*close_a.borrow(), Some(CLOSE_SESSION_REVOKED));
    }
}
