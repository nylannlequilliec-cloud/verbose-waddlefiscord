//! Limites de débit en mémoire (suffisant pour un seul serveur).
use std::time::{Duration, Instant};

use dashmap::DashMap;

#[derive(Default)]
pub struct RateLimiter {
    hits: DashMap<String, (u32, Instant)>,
}

impl RateLimiter {
    /// Compte un essai pour `key`. Renvoie false si la limite `max` par `window` est dépassée.
    pub fn check(&self, key: &str, max: u32, window: Duration) -> bool {
        let now = Instant::now();
        let mut e = self.hits.entry(key.to_owned()).or_insert((0, now));
        if now.duration_since(e.1) > window {
            *e = (0, now);
        }
        e.0 += 1;
        e.0 <= max
    }

    /// Nettoyage périodique des entrées anciennes.
    pub fn sweep(&self) {
        let now = Instant::now();
        self.hits.retain(|_, v| now.duration_since(v.1) < Duration::from_secs(3600));
    }
}
