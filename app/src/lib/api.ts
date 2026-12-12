// Client du serveur Fiscord : REST pour les actions, WebSocket (« gateway ») pour le temps réel.
export interface User {
  id: string; username: string; display_name: string
  /** Profils (lot 2), absents sur un ancien serveur. avatar_url est relatif (« /files/… »). */
  avatar_url?: string | null; accent?: string | null
  status?: import('./profile').PresenceStatus; custom_status?: import('./profile').CustomStatus | null
}
export interface Message {
  id: string; conversation_id: string; author_id: string; content: string; created_at: string
  /** Chat riche (absents sur un ancien serveur). */
  edited_at?: string | null; reply_to?: ReplyRef | null; reactions?: Reaction[]
  /** Fichiers joints (lot 2 ; absents sur un ancien serveur). */
  attachments?: Attachment[]
  /** Épinglé dans la discussion (lot 3). */
  pinned?: boolean
}
/** Fichier envoyé : `url` est relative au serveur (/files/{id}/{nom}). */
export interface Attachment { id: string; url: string; filename: string; mime: string; size: number; width?: number | null; height?: number | null }
/** Aperçu d'un lien (`image` : adresse absolue, à afficher via /api/proxy). */
export interface Unfurl {
  url: string; kind: 'link' | 'image' | 'video' | 'youtube'
  title?: string | null; description?: string | null; site_name?: string | null; image?: string | null
  color?: string | null; video_id?: string | null
  /** Rempli par l'appli (GIF envoyé depuis le sélecteur) : dimensions connues d'avance. */
  width?: number; height?: number
}
export interface Gif { id: string; url: string; full: string; width: number; height: number; title: string }
/** Message cité (contenu tronqué à 120 caractères). */
export interface ReplyRef { id: string; author_id: string; content: string }
export interface Reaction { emoji: string; user_ids: string[] }
export interface Conversation {
  id: string; name: string | null; is_group: boolean; is_default: boolean
  members: User[]; last_message: Message | null; unread: number
}
export interface Friends { friends: User[]; incoming: User[]; outgoing: User[]; blocked?: User[] }
export type Relation = 'none' | 'friend' | 'incoming' | 'outgoing' | 'blocked'
export interface SearchHit extends User { relation: Relation }

export type Role = 'owner' | 'admin' | 'member'
/** Droit d'un rôle ou d'un membre sur un salon : `allow` et `deny` sont des masques de permissions. */
export interface Overwrite { channel_id: string; target_kind: 'role' | 'member'; target_id: string; allow: number; deny: number }
export interface Channel {
  id: string; guild_id: string; name: string; topic: string; kind: 'text' | 'voice' | 'category'
  position: number; conversation_id: string | null; unread: number
  /** Lot 3 (absents sur un ancien serveur). */
  parent_id?: string | null; slowmode_secs?: number; user_limit?: number
  /** Mes permissions effectives sur ce salon. */
  perms?: number
  /** Seulement pour ceux qui gèrent les salons ou les rôles. */
  overwrites?: Overwrite[]
}
export interface GuildRole { id: string; guild_id: string; name: string; color: string | null; perms: number; position: number; hoist: boolean; mentionable: boolean }
export interface GuildEmoji { id: string; guild_id: string; name: string; url: string }
export interface Guild {
  id: string; name: string; owner_id: string; my_role: Role; member_count: number; channels: Channel[]
  /** Lot 3 (absents sur un ancien serveur). */
  description?: string; icon_url?: string | null; banner_url?: string | null; everyone_perms?: number
  timeout_until?: string | null; nick?: string | null
  my_perms?: number; my_rank?: number; my_roles?: string[]
  roles?: GuildRole[]; emojis?: GuildEmoji[]
}
export interface Member {
  user: User; role: Role
  nick?: string | null; roles?: string[]; timeout_until?: string | null; voice_muted?: boolean; joined_at?: string
}
export interface Invite { code: string; guild_id: string; created_by: string; expires_at: string | null; max_uses: number | null; uses: number }
export interface InvitePreview { code: string; guild_id: string; guild_name: string; member_count: number; already_member: boolean; icon_url?: string | null; description?: string }
export interface AuditEntry { id: string; actor_id: string | null; action: string; target_id: string | null; target_name: string; details: Record<string, unknown>; created_at: string }
export interface GuildPatch { name?: string; description?: string; icon_id?: string | null; banner_id?: string | null; everyone_perms?: number }
export interface MemberPatch { role?: Role; nick?: string | null; roles?: string[]; timeout_secs?: number | null; mute?: boolean }
export interface RolePatch { name?: string; color?: string | null; perms?: number; hoist?: boolean; mentionable?: boolean }
export interface ChannelPatch { name?: string; topic?: string; parent_id?: string | null; slowmode_secs?: number; user_limit?: number }

export type ServerEvent =
  | { type: 'hello'; user: User; online: string[] }
  | { type: 'message_created'; message: Message }
  | { type: 'message_updated'; message: Message }
  | { type: 'message_deleted'; conversation_id: string; message_id: string }
  | { type: 'conversation_created'; conversation: Conversation }
  | { type: 'conversation_removed'; conversation_id: string }
  | { type: 'typing'; conversation_id: string; user_id: string }
  | { type: 'presence'; user_id: string; online: boolean }
  | { type: 'user_updated'; user: User }
  | { type: 'friends_changed' }
  | { type: 'guilds_changed'; guild_id: string }
  | { type: 'guild_removed'; guild_id: string }
  | { type: 'voice_state'; room_id: string; kind: 'conv' | 'channel'; user_ids: string[] }
  | { type: 'call_ring'; conversation_id: string; from: string }
  /** Le serveur m'a sorti d'un appel (salon supprimé, exclu, j'ai rejoint un autre appel…). */
  | { type: 'voice_ended'; room_id: string; reason: 'deleted' | 'kicked' | 'left' | 'replaced' | string }
  | { type: 'pong' }

/** Qui est dans quel appel (discussion ou salon vocal). */
/** Un appel de discussion passé ou en cours (« Derniers appels »). */
export type CallLog = { id: string; conversation_id: string; started_by: string; started_at: string; ended_at: string | null; participants: string[] }
export interface VoiceState { room_id: string; kind: 'conv' | 'channel'; user_ids: string[] }
export interface VoiceTicket { url: string; token: string; room_id: string; kind: 'conv' | 'channel' }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const STATUS_FR: Record<number, string> = {
  400: 'Requête refusée',
  401: 'Ta session a expiré, reconnecte-toi.',
  403: 'Accès refusé',
  404: 'Introuvable',
  409: 'Conflit',
  413: 'Trop gros',
  429: 'Trop d\'essais, réessaie dans quelques minutes.',
  500: 'Le serveur a eu un problème. Réessaie.',
  502: 'Le serveur ne répond pas (il redémarre peut-être). Réessaie dans un instant.',
  503: 'Le serveur est indisponible pour le moment.',
  504: 'Le serveur met trop de temps à répondre.',
}

/** Ajoute https:// si l'adresse n'a pas de protocole, et retire les / de fin. */
export function normalizeServer(s: string) {
  let v = s.trim().replace(/\/+$/, '')
  if (v && !/^https?:\/\//i.test(v)) v = (/^(localhost|127\.|192\.168\.|10\.)/.test(v) ? 'http://' : 'https://') + v
  return v
}

export class Api {
  onUnauthorized: (() => void) | null = null

  constructor(public base: string, public token: string | null = null) {
    this.base = normalizeServer(base)
  }

  async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15000)
    let res: Response
    try {
      res = await fetch(this.base + path, {
        method,
        signal: ctrl.signal,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError'
      throw new ApiError(0, aborted ? 'Le serveur met trop de temps à répondre.' : 'Pas de connexion au serveur. Vérifie ton réseau.')
    } finally {
      clearTimeout(timer)
    }
    let data: unknown = null
    const text = await res.text().catch(() => '')
    try { data = text ? JSON.parse(text) : null } catch { /* pas du JSON (page d'erreur du proxy) */ }
    if (!res.ok) {
      const serverMsg = (data as { error?: string } | null)?.error
      if (res.status === 401 && this.token && path !== '/api/login') this.onUnauthorized?.()
      if (res.status === 403 && path === '/api/register') throw new ApiError(403, 'Code d\'invitation invalide')
      const msg = res.status === 401 ? STATUS_FR[401] : serverMsg ? cap(serverMsg) : STATUS_FR[res.status] ?? `Erreur ${res.status}`
      throw new ApiError(res.status, msg)
    }
    if (data === null && text) throw new ApiError(res.status, 'Réponse inattendue du serveur. L\'adresse est-elle la bonne ?')
    return data as T
  }

  register(username: string, password: string, invite: string, display_name?: string) {
    return this.req<{ token: string; user: User }>('POST', '/api/register', { username, password, invite, display_name })
  }
  login(username: string, password: string) {
    return this.req<{ token: string; user: User }>('POST', '/api/login', { username, password })
  }
  logout() { return this.req('POST', '/api/logout') }
  logoutAll() { return this.req('POST', '/api/logout-all') }
  me() { return this.req<User>('GET', '/api/me') }
  updateMe(display_name: string) { return this.req<User>('PATCH', '/api/me', { display_name }) }
  changePassword(current: string, next: string) { return this.req('POST', '/api/me/password', { current, new: next }) }
  users() { return this.req<User[]>('GET', '/api/users') }
  search(q: string) { return this.req<SearchHit[]>('GET', '/api/users/search?q=' + encodeURIComponent(q)) }
  friends() { return this.req<Friends>('GET', '/api/friends') }
  requestFriend(username: string) { return this.req('POST', '/api/friends', { username }) }
  acceptFriend(id: string) { return this.req('POST', `/api/friends/${id}/accept`) }
  removeFriend(id: string) { return this.req('DELETE', `/api/friends/${id}`) }
  block(id: string) { return this.req('PUT', `/api/blocks/${id}`) }
  unblock(id: string) { return this.req('DELETE', `/api/blocks/${id}`) }
  conversations() { return this.req<Conversation[]>('GET', '/api/conversations') }
  createConversation(member_ids: string[], name?: string) {
    return this.req<Conversation>('POST', '/api/conversations', { member_ids, name })
  }
  renameConversation(id: string, name: string) { return this.req<Conversation>('PATCH', `/api/conversations/${id}`, { name }) }
  addMembers(id: string, member_ids: string[]) { return this.req<Conversation>('POST', `/api/conversations/${id}/members`, { member_ids }) }
  leave(id: string) { return this.req('DELETE', `/api/conversations/${id}/members/me`) }
  markRead(id: string) { return this.req('POST', `/api/conversations/${id}/read`) }
  messages(conv: string, before?: string) {
    const q = before ? '?before=' + encodeURIComponent(before) : ''
    return this.req<Message[]>('GET', `/api/conversations/${conv}/messages${q}`)
  }
  send(conv: string, content: string, reply_to_id?: string | null) {
    return this.req<Message>('POST', `/api/conversations/${conv}/messages`, reply_to_id ? { content, reply_to_id } : { content })
  }
  editMessage(id: string, content: string) { return this.req<Message>('PATCH', `/api/messages/${id}`, { content }) }
  deleteMessage(id: string) { return this.req('DELETE', `/api/messages/${id}`) }
  react(id: string, emoji: string, on: boolean) {
    return this.req<Message>(on ? 'PUT' : 'DELETE', `/api/messages/${id}/reactions/${encodeURIComponent(emoji)}`)
  }

  // --- serveurs (communautés)
  guilds() { return this.req<Guild[]>('GET', '/api/guilds') }
  createGuild(name: string) { return this.req<Guild>('POST', '/api/guilds', { name }) }
  renameGuild(id: string, name: string) { return this.req<Guild>('PATCH', `/api/guilds/${id}`, { name }) }
  updateGuild(id: string, patch: GuildPatch) { return this.req<Guild>('PATCH', `/api/guilds/${id}`, patch) }
  deleteGuild(id: string) { return this.req('DELETE', `/api/guilds/${id}`) }
  members(id: string) { return this.req<Member[]>('GET', `/api/guilds/${id}/members`) }
  leaveGuild(id: string) { return this.req('DELETE', `/api/guilds/${id}/members/me`) }
  setRole(id: string, user: string, role: Role) { return this.req('PATCH', `/api/guilds/${id}/members/${user}`, { role }) }
  updateMember(id: string, user: string, patch: MemberPatch) { return this.req('PATCH', `/api/guilds/${id}/members/${user}`, patch) }
  disconnect(id: string, user: string) { return this.req('POST', `/api/guilds/${id}/members/${user}/disconnect`) }
  kick(id: string, user: string) { return this.req('DELETE', `/api/guilds/${id}/members/${user}`) }
  ban(id: string, user: string) { return this.req('PUT', `/api/guilds/${id}/bans/${user}`) }
  unban(id: string, user: string) { return this.req('DELETE', `/api/guilds/${id}/bans/${user}`) }
  bans(id: string) { return this.req<User[]>('GET', `/api/guilds/${id}/bans`) }
  createChannel(id: string, name: string, kind: 'text' | 'voice' | 'category', parent_id?: string | null) {
    return this.req<Channel>('POST', `/api/guilds/${id}/channels`, parent_id ? { name, kind, parent_id } : { name, kind })
  }
  editChannel(id: string, patch: ChannelPatch) { return this.req<Channel>('PATCH', `/api/channels/${id}`, patch) }
  /** Nouvel ordre (et catégorie) des salons. */
  orderChannels(id: string, items: { id: string; position: number; parent_id: string | null }[]) {
    return this.req('PUT', `/api/guilds/${id}/channels/order`, items)
  }
  putOverwrite(chan: string, target: string, kind: 'role' | 'member', allow: number, deny: number) {
    return this.req('PUT', `/api/channels/${chan}/overwrites/${target}`, { kind, allow, deny })
  }
  deleteOverwrite(chan: string, target: string) { return this.req('DELETE', `/api/channels/${chan}/overwrites/${target}`) }
  auditLog(id: string, limit = 100) { return this.req<AuditEntry[]>('GET', `/api/guilds/${id}/audit-log?limit=${limit}`) }
  createRole(id: string, patch: RolePatch & { name: string }) { return this.req<GuildRole>('POST', `/api/guilds/${id}/roles`, patch) }
  updateRole(role: string, patch: RolePatch) { return this.req<GuildRole>('PATCH', `/api/roles/${role}`, patch) }
  deleteRole(role: string) { return this.req('DELETE', `/api/roles/${role}`) }
  /** `ids` : tous les rôles, du plus bas au plus haut. */
  orderRoles(id: string, ids: string[]) { return this.req('PUT', `/api/guilds/${id}/roles/order`, { ids }) }
  createEmoji(id: string, name: string, upload_id: string) { return this.req<GuildEmoji>('POST', `/api/guilds/${id}/emojis`, { name, upload_id }) }
  renameEmoji(emoji: string, name: string) { return this.req('PATCH', `/api/emojis/${emoji}`, { name }) }
  deleteEmoji(emoji: string) { return this.req('DELETE', `/api/emojis/${emoji}`) }
  pin(msg: string, on: boolean) { return this.req<Message>(on ? 'PUT' : 'DELETE', `/api/messages/${msg}/pin`) }
  pins(conv: string) { return this.req<Message[]>('GET', `/api/conversations/${conv}/pins`) }
  deleteChannel(id: string) { return this.req('DELETE', `/api/channels/${id}`) }
  createInvite(id: string, max_age_secs?: number | null, max_uses?: number | null) {
    const body: Record<string, unknown> = {}
    if (max_age_secs !== undefined) body.max_age_secs = max_age_secs
    if (max_uses !== undefined) body.max_uses = max_uses
    return this.req<Invite>('POST', `/api/guilds/${id}/invites`, body)
  }
  invites(id: string) { return this.req<Invite[]>('GET', `/api/guilds/${id}/invites`) }
  revokeInvite(code: string) { return this.req('DELETE', `/api/invites/${encodeURIComponent(code)}`) }
  previewInvite(code: string) { return this.req<InvitePreview>('GET', `/api/invites/${encodeURIComponent(code)}`) }
  joinInvite(code: string) { return this.req<Guild>('POST', `/api/invites/${encodeURIComponent(code)}`) }

  /** `ring` : faire sonner les autres si l'appel était vide (false quand on se remet dans l'appel après une coupure). */
  voiceJoin(room_id: string, ring = true) { return this.req<VoiceTicket>('POST', '/api/voice/join', { room_id, ring }) }
  voiceLeave() { return this.req('POST', '/api/voice/leave') }
  voiceStates() { return this.req<VoiceState[]>('GET', '/api/voice/states') }
  calls(limit = 40) { return this.req<CallLog[]>('GET', `/api/calls?limit=${limit}`) }
  // ---- lot 5 : recherche dans les messages, admin
  searchMessages(q: string, o: { conv?: string; author?: string; has?: 'image' | 'file' | 'link'; limit?: number } = {}) {
    const p = new URLSearchParams({ q })
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
    return this.req<{ messages: Message[] }>('GET', `/api/search?${p}`)
  }
  adminMe() { return this.req<{ admin: boolean; invite_code: string | null }>('GET', '/api/admin/me') }
  adminReset(username: string) { return this.req<{ username: string; password: string; sessions_closed: number }>('POST', '/api/admin/reset-password', { username }) }

  wsUrl() {
    return this.base.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(this.token ?? '')
  }

  // ---------- médias (lot 2)
  /** Envoie un fichier (corps brut). XMLHttpRequest pour suivre la progression ; `signal` pour annuler. */
  upload(file: Blob, filename: string, o: { width?: number; height?: number; onProgress?: (f: number) => void; signal?: AbortSignal } = {}) {
    return new Promise<Attachment>((resolve, reject) => {
      const x = new XMLHttpRequest()
      x.open('POST', this.base + '/api/uploads')
      if (this.token) x.setRequestHeader('Authorization', 'Bearer ' + this.token)
      x.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
      x.setRequestHeader('X-Filename', encodeURIComponent(filename))
      if (o.width && o.height) { x.setRequestHeader('X-Width', String(Math.round(o.width))); x.setRequestHeader('X-Height', String(Math.round(o.height))) }
      x.upload.onprogress = (e) => { if (e.lengthComputable) o.onProgress?.(e.loaded / e.total) }
      x.onload = () => {
        let data: (Attachment & { error?: string }) | null = null
        try { data = JSON.parse(x.responseText) } catch { /* pas du JSON */ }
        if (x.status >= 200 && x.status < 300 && data?.id) return resolve(data)
        if (x.status === 401) this.onUnauthorized?.()
        const msg = x.status === 413 ? 'Fichier trop gros (50 Mo max)' : data?.error ? cap(data.error) : STATUS_FR[x.status] ?? `Erreur ${x.status}`
        reject(new ApiError(x.status, msg))
      }
      x.onerror = () => reject(new ApiError(0, 'Envoi coupé. Vérifie ton réseau.'))
      x.onabort = () => reject(new ApiError(-1, 'Annulé'))
      o.signal?.addEventListener('abort', () => x.abort())
      x.send(file)
    })
  }
  /** Message avec pièces jointes (texte vide permis s'il y a des fichiers). */
  sendMedia(conv: string, content: string, reply_to_id: string | null | undefined, attachment_ids: string[]) {
    const body: Record<string, unknown> = { content }
    if (reply_to_id) body.reply_to_id = reply_to_id
    if (attachment_ids.length) body.attachment_ids = attachment_ids
    return this.req<Message>('POST', `/api/conversations/${conv}/messages`, body)
  }
  unfurl(url: string) { return this.req<Unfurl>('GET', '/api/unfurl?url=' + encodeURIComponent(url)) }
  gifs(q = '') { return this.req<Gif[]>('GET', q ? '/api/gifs/search?q=' + encodeURIComponent(q) : '/api/gifs/trending') }
  /** Image d'un aperçu, passée par le serveur (qui demande l'en-tête Authorization) : Blob. */
  async proxied(url: string) {
    const res = await fetch(this.base + '/api/proxy?url=' + encodeURIComponent(url), { headers: this.token ? { Authorization: 'Bearer ' + this.token } : {} })
    if (!res.ok) throw new ApiError(res.status, STATUS_FR[res.status] ?? `Erreur ${res.status}`)
    return res.blob()
  }
  // ---------- profils (lot 2)
  /** Adresse complète d'un fichier du serveur (« /files/… » → https://serveur/files/…). */
  fileUrl(rel: string | null | undefined): string {
    if (!rel) return ''
    return /^(https?:|data:|blob:)/i.test(rel) ? rel : this.base + (rel.startsWith('/') ? '' : '/') + rel
  }
  profile(id: string) { return this.req<import('./profile').Profile>('GET', `/api/users/${id}/profile`) }
  updateProfile(patch: import('./profile').ProfilePatch) { return this.req<import('./profile').Profile | null>('PATCH', '/api/me/profile', patch) }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Attente avant chaque nouvel essai après une coupure : le 1er est immédiat (comme Discord), puis on espace. */
const RETRY = [0, 300, 700, 1200, 2000, 3500, 6000, 8000]

/**
 * Gateway avec reconnexion automatique (immédiate, puis 0,3 s → 8 s), ping toutes les 25 s, et détection des
 * connexions « zombies » : sans aucune nouvelle du serveur pendant 60 s, on coupe et on se reconnecte.
 * Chaque coupure, même silencieuse (socket remplacée par poke()), est signalée par 'off' : l'app
 * recharge alors ce qu'elle a pu rater.
 */
export class Gateway {
  private ws: WebSocket | null = null
  private attempt = 0
  private closed = false
  private ping: ReturnType<typeof setInterval> | undefined
  private lastSeen = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  /** 'on' a été signalé pour la socket en cours. */
  private up = false
  failures = 0
  /** Le serveur a fermé avec le code 4001 : session révoquée, inutile de se reconnecter. */
  onRevoked: (() => void) | null = null

  constructor(private url: () => string, private onEvent: (e: ServerEvent) => void, private onState: (s: 'on' | 'off') => void) {}

  /** Débranche l'ancienne socket sans attendre son « close » (qui peut ne jamais venir si elle est figée). */
  private drop() {
    const old = this.ws
    this.ws = null
    clearInterval(this.ping)
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null
      try { old.close() } catch { /* déjà fermée */ }
    }
    if (this.up) { this.up = false; this.onState('off') }
  }

  connect() {
    this.closed = false
    clearTimeout(this.reconnectTimer)
    this.drop()
    const ws = new WebSocket(this.url())
    this.ws = ws
    ws.onopen = () => {
      this.attempt = 0
      this.failures = 0
      this.lastSeen = Date.now()
      this.up = true
      this.onState('on')
      clearInterval(this.ping)
      this.ping = setInterval(() => {
        if (Date.now() - this.lastSeen > 60000) { this.connect(); return }
        this.send({ type: 'ping' })
      }, 25000)
    }
    ws.onmessage = (m) => {
      this.lastSeen = Date.now()
      try { this.onEvent(JSON.parse(m.data)) } catch { /* ignore */ }
    }
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      this.ws = null
      clearInterval(this.ping)
      this.up = false
      if (ev.code === 4001) { this.closed = true; this.onState('off'); this.onRevoked?.(); return }
      this.onState('off')
      this.failures++
      if (this.closed) return
      // Un peu de hasard : si le serveur redémarre, tout le monde ne revient pas à la même milliseconde.
      const d = RETRY[Math.min(this.attempt++, RETRY.length - 1)]
      this.reconnectTimer = setTimeout(() => this.connect(), d + Math.random() * Math.min(d * 0.3, 800))
    }
  }

  /**
   * Appelé au retour au premier plan / retour du réseau (`away` = temps passé en arrière-plan, en ms) :
   * vérifie tout de suite la connexion. Socket fermée, ou partie plus longtemps que le délai du serveur
   * (75 s sans ping = coupée de son côté) : on rebranche directement. Sinon un ping, et sans réponse
   * en 1,5 s on rebranche (avant : 5 s d'attente).
   */
  poke(away = 0) {
    if (this.closed) return
    if (!this.ws || this.ws.readyState > WebSocket.OPEN) { this.connect(); return }
    if (this.ws.readyState === WebSocket.CONNECTING) {
      if (away === Infinity) this.connect() // le réseau vient de revenir : la tentative en cours est sans doute perdue
      return
    }
    if (away > 70000 && Date.now() - this.lastSeen > 70000) { this.connect(); return }
    const before = this.lastSeen
    const ws = this.ws
    this.send({ type: 'ping' })
    setTimeout(() => { if (this.lastSeen === before && this.ws === ws && ws.readyState === WebSocket.OPEN) this.connect() }, 1500)
  }

  send(ev: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(ev))
  }

  close() {
    this.closed = true
    clearTimeout(this.reconnectTimer)
    this.up = false // fermeture voulue : pas de coupure à signaler
    this.drop()
  }
}
