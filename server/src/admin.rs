//! Commandes d'administration, lancées sur le serveur :
//! `fiscord-server reset-password <pseudo>` (dans Docker : `docker compose exec server fiscord-server reset-password <pseudo>`).
use rand::Rng;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

/// Sans 0/O, 1/l/i : facile à dicter.
const PW_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

const USAGE: &str = "Utilisation :
  fiscord-server                          lance le serveur
  fiscord-server reset-password <pseudo>  donne un nouveau mot de passe et déconnecte tous ses appareils";

/// Mot de passe aléatoire du type « k7mq-2xpa-vn4r-h8tc » (environ 79 bits).
pub fn new_password() -> String {
    let mut rng = rand::thread_rng();
    (0..4)
        .map(|_| (0..4).map(|_| PW_ALPHABET[rng.gen_range(0..PW_ALPHABET.len())] as char).collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

pub async fn run(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["reset-password", username] => reset_password(username).await,
        ["help" | "-h" | "--help"] => {
            println!("{USAGE}");
            Ok(())
        }
        _ => {
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    }
}

async fn reset_password(raw: &str) -> Result<(), Box<dyn std::error::Error>> {
    let username = raw.trim().trim_start_matches('@').to_lowercase();
    let database_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://fiscord:fiscord@localhost:5432/fiscord".into());
    let db = PgPoolOptions::new().max_connections(1).connect(&database_url).await?;
    let password = new_password();
    let hash = crate::auth::hash_password(&password)?;
    let mut tx = db.begin().await?;
    let id: Option<Uuid> = sqlx::query_scalar("UPDATE users SET password_hash = $1 WHERE username = $2 RETURNING id")
        .bind(&hash)
        .bind(&username)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(id) = id else {
        eprintln!("Personne ne s'appelle @{username}.");
        std::process::exit(1);
    };
    // Toutes ses sessions sont révoquées : ses apps ouvertes sont déconnectées dans la minute.
    let sessions = sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await?.rows_affected();
    tx.commit().await?;
    println!("Nouveau mot de passe de @{username} : {password}");
    println!("{sessions} session(s) fermée(s) : ses appareils ouverts seront déconnectés d'ici une minute.");
    println!("Il pourra le changer dans Paramètres une fois connecté.");
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn password_shape() {
        let p = super::new_password();
        assert_eq!(p.len(), 19);
        assert_eq!(p.split('-').count(), 4);
        assert!(p.chars().all(|c| c == '-' || super::PW_ALPHABET.contains(&(c as u8))));
        assert_ne!(p, super::new_password());
    }
}
