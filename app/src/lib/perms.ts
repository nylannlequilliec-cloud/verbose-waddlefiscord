// Permissions des serveurs, les mêmes bits que le serveur (server/src/perms.rs), façon Discord.
import type { Channel, Guild } from './api'

export const P = {
  VIEW: 1,
  SEND: 2,
  MANAGE_MESSAGES: 4,
  ATTACH: 8,
  REACT: 16,
  MENTION_EVERYONE: 32,
  CONNECT: 64,
  SPEAK: 128,
  STREAM: 256,
  MUTE_MEMBERS: 512,
  MOVE_MEMBERS: 1024,
  CREATE_INVITE: 2048,
  MANAGE_CHANNELS: 4096,
  MANAGE_ROLES: 8192,
  MANAGE_GUILD: 16384,
  KICK: 32768,
  BAN: 65536,
  MODERATE: 131072,
  MANAGE_NICKS: 262144,
  CHANGE_NICK: 524288,
  VIEW_AUDIT: 1 << 20,
  MANAGE_EMOJIS: 1 << 21,
  ADMIN: 1 << 30,
} as const

export interface PermInfo { bit: number; name: string; hint: string; chan?: 'text' | 'voice' | 'all' }
/** Permissions affichées, par groupe. `chan` : réglable salon par salon (et pour quel type). */
export const PERM_GROUPS: { title: string; perms: PermInfo[] }[] = [
  {
    title: 'Général',
    perms: [
      { bit: P.VIEW, name: 'Voir les salons', hint: 'Sans ça, le salon est caché.', chan: 'all' },
      { bit: P.MANAGE_CHANNELS, name: 'Gérer les salons', hint: 'Créer, renommer, réordonner et supprimer des salons, régler leurs droits.', chan: 'all' },
      { bit: P.MANAGE_ROLES, name: 'Gérer les rôles', hint: 'Créer et modifier les rôles plus bas que son plus haut rôle, les donner aux membres.' },
      { bit: P.MANAGE_EMOJIS, name: 'Gérer les emojis', hint: 'Ajouter, renommer et supprimer les emojis du serveur.' },
      { bit: P.VIEW_AUDIT, name: 'Voir le journal', hint: 'Voir qui a fait quoi dans le serveur.' },
      { bit: P.MANAGE_GUILD, name: 'Gérer le serveur', hint: 'Nom, icône, bannière, description, gestion des invitations.' },
    ],
  },
  {
    title: 'Membres',
    perms: [
      { bit: P.CREATE_INVITE, name: 'Créer des invitations', hint: 'Inviter des gens dans le serveur.', chan: 'all' },
      { bit: P.CHANGE_NICK, name: 'Changer son surnom', hint: 'Son propre surnom sur ce serveur.' },
      { bit: P.MANAGE_NICKS, name: 'Gérer les surnoms', hint: 'Changer le surnom des autres.' },
      { bit: P.KICK, name: 'Expulser', hint: 'Sortir quelqu\'un du serveur (il peut revenir avec une invitation).' },
      { bit: P.BAN, name: 'Bannir', hint: 'Sortir quelqu\'un pour de bon.' },
      { bit: P.MODERATE, name: 'Exclure temporairement', hint: 'Empêcher quelqu\'un d\'écrire, réagir et parler pendant un moment.' },
    ],
  },
  {
    title: 'Salons textuels',
    perms: [
      { bit: P.SEND, name: 'Envoyer des messages', hint: '', chan: 'text' },
      { bit: P.ATTACH, name: 'Joindre des fichiers', hint: 'Images, GIF, fichiers.', chan: 'text' },
      { bit: P.REACT, name: 'Ajouter des réactions', hint: 'Sans ça, on peut seulement rejoindre une réaction existante.', chan: 'text' },
      { bit: P.MENTION_EVERYONE, name: 'Mentionner @everyone', hint: '@everyone, @here et tous les rôles.', chan: 'text' },
      { bit: P.MANAGE_MESSAGES, name: 'Gérer les messages', hint: 'Supprimer les messages des autres, épingler, ignorer le mode lent.', chan: 'text' },
    ],
  },
  {
    title: 'Salons vocaux',
    perms: [
      { bit: P.CONNECT, name: 'Se connecter', hint: 'Rejoindre les salons vocaux.', chan: 'voice' },
      { bit: P.SPEAK, name: 'Parler', hint: '', chan: 'voice' },
      { bit: P.STREAM, name: 'Vidéo et partage d\'écran', hint: '', chan: 'voice' },
      { bit: P.MUTE_MEMBERS, name: 'Couper le micro des membres', hint: 'Pour tout le monde, dans les salons vocaux.', chan: 'voice' },
      { bit: P.MOVE_MEMBERS, name: 'Déconnecter des membres', hint: 'Sortir quelqu\'un d\'un salon vocal, entrer même s\'il est plein.', chan: 'voice' },
    ],
  },
  {
    title: 'Avancé',
    perms: [{ bit: P.ADMIN, name: 'Administrateur', hint: 'Toutes les permissions, partout, sans exception. À donner avec prudence.' }],
  },
]

export const has = (perms: number | undefined, bit: number) => perms !== undefined && ((perms & P.ADMIN) !== 0 || (perms & bit) === bit)

/** Mes permissions sur le serveur (ancien serveur : déduites de mon rôle de base). */
export function guildPerms(g: Guild | undefined): number {
  if (!g) return 0
  if (g.my_perms !== undefined) return g.my_perms
  return g.my_role === 'member' ? P.VIEW | P.SEND | P.ATTACH | P.REACT | P.CONNECT | P.SPEAK | P.STREAM | P.CREATE_INVITE | P.CHANGE_NICK : P.ADMIN
}
export const canG = (g: Guild | undefined, bit: number) => has(guildPerms(g), bit)
/** Mes permissions sur un salon. */
export function chanPerms(g: Guild | undefined, c: Channel | undefined): number {
  if (!c) return 0
  return c.perms ?? guildPerms(g)
}
export const canC = (g: Guild | undefined, c: Channel | undefined, bit: number) => has(chanPerms(g, c), bit)

/** Exclusion temporaire encore en cours. */
export function timedOut(until: string | null | undefined, now = Date.now()) {
  return !!until && Date.parse(until) > now
}

/** Couleur et position du plus haut rôle coloré d'un membre. */
export function topColor(g: Guild | undefined, roleIds: string[] | undefined): string | null {
  if (!g?.roles || !roleIds?.length) return null
  let best: { c: string; p: number } | null = null
  for (const r of g.roles) if (r.color && roleIds.includes(r.id) && (!best || r.position > best.p)) best = { c: r.color, p: r.position }
  return best?.c ?? null
}

/** Rang d'un membre (même calcul que le serveur) : pour savoir qui je peux modérer. */
export function rankOf(g: Guild, m: { user: { id: string }; role: string; roles?: string[] }) {
  if (m.user.id === g.owner_id) return Number.MAX_SAFE_INTEGER
  if (m.role === 'admin') return 1_000_000
  let r = 0
  for (const x of g.roles ?? []) if (m.roles?.includes(x.id) && x.position > r) r = x.position
  return r
}
export function myRank(g: Guild) {
  if (g.my_rank !== undefined) return g.my_rank >= 1 << 40 ? Number.MAX_SAFE_INTEGER : g.my_rank
  return g.my_role === 'owner' ? Number.MAX_SAFE_INTEGER : g.my_role === 'admin' ? 1_000_000 : 0
}

/** Emojis de serveur dans un texte : <:nom:id>. */
export const CUSTOM_EMOJI = /<:([A-Za-z0-9_]{2,32}):([0-9a-f-]{36})>/g
export const customEmoji = (s: string) => /^<:([A-Za-z0-9_]{2,32}):([0-9a-f-]{36})>$/.exec(s)
