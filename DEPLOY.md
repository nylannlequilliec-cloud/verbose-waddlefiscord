# Mettre Fiscord en ligne sur le VPS Hostinger

VPS : KVM 2 (Francfort). Il fait déjà tourner Hermes WebUI : Fiscord doit cohabiter avec, sans toucher à ses ports ni à ses conteneurs.
Adresse prévue : **https://fiscord.mission-poilus.cloud**

Tu fais toutes les étapes toi-même : je n'ai besoin d'aucun mot de passe.

## 1. DNS (panneau Hostinger → Domaines → mission-poilus.cloud → DNS)

| Type | Nom | Valeur | TTL |
|---|---|---|---|
| A | `fiscord` | l'IP de ton VPS | 300 |
| A | `livekit` | l'IP de ton VPS | 300 (servira à l'étape 3, les appels) |

Ça ne touche pas au reste du domaine. Vérifie au bout de quelques minutes : `ping fiscord.mission-poilus.cloud` doit répondre avec l'IP du VPS.

## 2. Regarder ce qui occupe déjà les ports (sur le VPS, en SSH)

```bash
sudo ss -tlnp | grep -E ':(80|443|8080|5432)\b'
docker ps --format '{{.Names}}\t{{.Ports}}'
```

- **Si rien n'écoute sur 80 et 443** → cas A, Fiscord apporte son propre HTTPS (Caddy).
- **Si Hermes (ou un Nginx/Traefik/Caddy) occupe déjà 80/443** → cas B, on passe par ce proxy existant.

Envoie-moi la sortie de ces deux commandes (elle ne contient aucun secret) et je te dis lequel prendre.

## 3. Récupérer le code et configurer

```bash
sudo apt install -y git
git clone https://github.com/nylannlequilliec-cloud/verbose-waddlefiscord.git ~/fiscord
cd ~/fiscord
cp .env.example .env
nano .env   # mets un long mot de passe Postgres, un code d'invitation, et FISCORD_DOMAIN=fiscord.mission-poilus.cloud
```

(Le dépôt est privé : GitHub te demandera un « personal access token » à la place du mot de passe, ou utilise une clé SSH.)

## 4. Lancer

**Cas A** (ports 80/443 libres) :
```bash
docker compose up -d --build
```

**Cas B** (un proxy existe déjà) : lance sans Caddy, le serveur n'écoute qu'en local sur le port 8088 :
```bash
docker compose -f docker-compose.yml -f docker-compose.behind-proxy.yml up -d --build postgres server
```
puis ajoute dans ton proxy existant une règle `fiscord.mission-poilus.cloud → http://127.0.0.1:8088`
(avec la prise en charge des WebSocket). Je t'écrirai la règle exacte une fois que je saurai quel proxy c'est.

## 5. Vérifier

```bash
curl https://fiscord.mission-poilus.cloud/api/health   # doit répondre: ok
docker compose logs -f server
```

Dans l'app : serveur `https://fiscord.mission-poilus.cloud`, onglet « Créer un compte », ton code d'invitation.

## Mémoire et disque

Fiscord consomme peu : serveur Rust ≈ 20 Mo de RAM, Postgres ≈ 100 à 200 Mo. Avec Hermes à ~31 % de RAM, il reste largement de la place,
LiveKit compris (étape 3). Les 8 To de trafic mensuel suffisent largement pour les appels d'un petit groupe.

## Mettre à jour plus tard

```bash
cd ~/fiscord && git pull && docker compose up -d --build
```
