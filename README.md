# Fiscord

App de discussion et d'appels entre potes, pour PC et téléphone.
Serveur en **Rust** (axum + PostgreSQL + WebSocket), app en **Tauri 2** (cœur Rust + interface web Svelte).

> État : **jalon 1**. Comptes sur invitation, discussions directes et de groupe, messages en temps réel,
> « écrit… », présence en ligne, toute l'interface de la preview (thèmes, studio d'animations, dossiers de contacts).
> Les appels sont **simulés** (l'interface marche, pas encore le son) : l'audio arrive avec LiveKit au jalon 3.
> Les communautés affichent des exemples.

## Ce qu'il faut installer (une fois)

- [Rust](https://rustup.rs)
- [Node.js 22](https://nodejs.org)
- PostgreSQL 16, ou Docker pour le lancer avec `docker compose -f docker-compose.dev.yml up -d`
- Sous Windows : rien d'autre (WebView2 est déjà dans Windows 10/11).
  Sous Linux : les paquets listés sur https://v2.tauri.app/start/prerequisites/

## Lancer en local

```bash
# 1. La base de données
docker compose -f docker-compose.dev.yml up -d

# 2. Le serveur (port 8080). Code d'invitation de dev : fiscord-dev
cargo run -p fiscord-server

# 3. L'app (dans un autre terminal)
cd app
npm install
npm run tauri dev
```

Dans l'app : onglet « Créer un compte », serveur `http://localhost:8080`, code `fiscord-dev`.
Pour tester à deux sur le même PC, ouvre aussi `http://localhost:1420` dans ton navigateur avec un 2e compte.

## Construire l'installateur Windows

`cd app && npm run tauri build` → l'installateur est dans `target/release/bundle/nsis/`.
Sur GitHub, le workflow `build` le fabrique tout seul à chaque push (onglet Actions → Artifacts).

## Tests

```bash
node scripts/e2e.mjs http://localhost:8080 fiscord-dev
```
Crée des comptes, vérifie le code d'invitation, les mots de passe, la discussion directe, la réception
en temps réel, et qu'un intrus ne peut ni lire ni écrire dans une discussion privée.

## Organisation du code

| Dossier | Contenu |
|---|---|
| `server/` | Serveur Rust : `routes.rs` (API), `gateway.rs` (WebSocket temps réel), `migrations/` (schéma SQL) |
| `app/src/` | Interface Svelte : `screens/` (les écrans), `components/` (barre du haut, languette d'appel…), `lib/` (client API, état, thèmes) |
| `app/src-tauri/` | Coque native Tauri 2 (Windows, macOS, Linux, puis Android/iOS) |
| `docker-compose.yml`, `Caddyfile`, `DEPLOY.md` | Mise en ligne sur le VPS (étape 2, guide pas à pas) |

## Sécurité, en bref

- Inscription seulement avec le code d'invitation (`FISCORD_INVITE_CODE`).
- Mots de passe hachés avec Argon2. Sessions par jeton aléatoire.
- Chaque requête vérifie que tu es membre de la discussion.
- Thèmes codables : uniquement les variables de couleur et le rayon, jamais de CSS libre ni de JavaScript.
- Les secrets vont dans `.env` sur le serveur, jamais dans git (voir `.env.example`).

## Étapes suivantes

1. ~~Jalon 1 : chat en temps réel en local~~ ✅
2. Mise en ligne sur le VPS (domaine + HTTPS + Docker)
3. Appels vocaux avec LiveKit (micro, casque, languette)
4. Photos : compression dans l'app + envoi direct vers un stockage S3 (Cloudflare R2)
5. Android
6. Vidéo et partage d'écran
7. Vraies communautés, profils et thèmes synchronisés
8. iPhone (Mac + compte Apple nécessaires)
