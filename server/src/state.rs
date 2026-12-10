use std::sync::Arc;

use dashmap::DashMap;
use sqlx::PgPool;
use tokio::sync::mpsc::UnboundedSender;
use uuid::Uuid;

/// One open WebSocket of a user (a user can have the app open on PC and phone).
pub struct Conn {
    pub id: Uuid,
    pub tx: UnboundedSender<String>,
}

/// Un appel vocal : une discussion (guild = None) ou un salon vocal de serveur.
#[derive(Clone, Debug)]
pub struct VoiceRoom {
    pub id: Uuid,
    pub guild: Option<Uuid>,
}

/// Accès au serveur média LiveKit (absent = appels désactivés).
pub struct LiveKit {
    pub url: String,
    pub key: String,
    pub secret: String,
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub limiter: Arc<crate::ratelimit::RateLimiter>,
    pub invite_code: Arc<String>,
    /// user id -> open connections
    pub conns: Arc<DashMap<Uuid, Vec<Conn>>>,
    /// user id -> (appel en cours, heure d'arrivée). Une personne est dans un seul appel à la fois.
    pub voice: Arc<DashMap<Uuid, (VoiceRoom, chrono::DateTime<chrono::Utc>)>>,
    pub livekit: Option<Arc<LiveKit>>,
}

impl AppState {
    pub fn send_to_user(&self, user: Uuid, payload: &str) {
        if let Some(list) = self.conns.get(&user) {
            for c in list.iter() {
                let _ = c.tx.send(payload.to_owned());
            }
        }
    }

    /// Ferme toutes les connexions temps réel d'un utilisateur (déconnexion partout).
    pub fn kick_user(&self, user: Uuid) {
        self.conns.remove(&user);
    }

    pub fn send_to_all(&self, payload: &str) {
        for entry in self.conns.iter() {
            for c in entry.value() {
                let _ = c.tx.send(payload.to_owned());
            }
        }
    }

    pub fn online_users(&self) -> Vec<Uuid> {
        self.conns
            .iter()
            .filter(|e| !e.value().is_empty())
            .map(|e| *e.key())
            .collect()
    }
}
