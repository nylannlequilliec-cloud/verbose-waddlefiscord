// État global de l'app (runes Svelte 5). Ce qui vient du serveur + les réglages locaux.
import { Api, ApiError, Gateway, normalizeServer, type Channel, type Conversation, type Friends, type Guild, type Message, type ServerEvent, type User, type VoiceState } from './api'
import { THEMES, toCode, type Theme } from './theme'
import { load, loadRaw, save, PAL } from './util'
import { ding, notify, askPermission, ringtone } from './notify'
import { voice, type Quality } from './voice.svelte'
import { devices, canPickOutput } from './devices.svelte'
import { mentions } from './rich'
import { invoke } from '@tauri-apps/api/core'

export type Screen = 'dis' | 'con' | 'com' | 'pro' | 'set'
export type Status = 'on' | 'away' | 'dnd'

export const touch = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const android = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
/** Pont natif ajouté par notre MainActivity Android (android-overrides/MainActivity.kt.body). */
type AndroidBridge = { openAppSettings(): void; micGranted?(): boolean }
const androidBridge = (): AndroidBridge | undefined => (window as unknown as { FiscordAndroid?: AndroidBridge }).FiscordAndroid
/** On sait ouvrir la page des réglages du micro : Android (réglages de l'appli), Windows / macOS (confidentialité). */
export const canOpenMicSettings = () => typeof window !== 'undefined'
  && ((android && !!androidBridge()) || (inTauri && !android && /Windows|Macintosh/i.test(navigator.userAgent)))

export const DEFAULT_PREFS = {
  // Animations allumées par défaut, quel que soit le réglage « Effets d'animation » de Windows
  // (souvent coupé sur PC, ce qui éteignait tout). L'interrupteur est dans Paramètres.
  anim: true, animV: 0, scale: 100, radius: 18, avatars: true, h24: true, typing: true, enter: !touch,
  dockTab: true, notifs: true, sounds: true, focusRing: true, bigTargets: touch, startScreen: 'dis',
  noise: true, echo: true, ptt: false, outVol: 100,
  // Appareils choisis ('' = par défaut du système), sensibilité du micro, partage d'écran.
  micDevice: '', outDevice: '', gate: false, gateDb: -50, shareQ: 'smooth' as Quality, sharePreview: false,
}
export type Prefs = typeof DEFAULT_PREFS

export const DEFAULT_LOOK = {
  themeName: 'Nuit', theme: THEMES.Nuit as Theme, code: toCode(THEMES.Nuit),
  bz: [0.2, 0.8, 0.2, 1], spd: 1, preset: 'fiscord',
  banner: 0, deco: 'neon', effect: 'spark', bio: '',
}

export interface Folder { id: string; name: string; color: string; open: boolean; m: string[] }

/** Insère un message à sa place (ordre : date puis id), sans doublon. */
function insertSorted(list: Message[], m: Message): boolean {
  if (list.some((x) => x.id === m.id)) return false
  let i = list.length
  while (i > 0 && (list[i - 1].created_at > m.created_at || (list[i - 1].created_at === m.created_at && list[i - 1].id > m.id))) i--
  list.splice(i, 0, m)
  return true
}

class Store {
  // --- session
  server = $state(localStorage.getItem('fiscord.server') || 'https://fiscord.mission-poilus.cloud')
  token = $state<string | null>(localStorage.getItem('fiscord.token'))
  me = $state<User | null>(null)
  online = $state<Record<string, boolean>>({})
  link = $state<'on' | 'off'>('off')
  notice = $state('')
  /** Petit message éphémère en bas de l'écran. */
  toastMsg = $state('')
  private toastTimer: ReturnType<typeof setTimeout> | undefined
  toast(t: string) { this.toastMsg = t; clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => (this.toastMsg = ''), 2200) }

  // --- données serveur
  users = $state<User[]>([])
  friends = $state<Friends>({ friends: [], incoming: [], outgoing: [] })
  convs = $state<Conversation[]>([])
  msgs = $state<Record<string, Message[]>>({})
  typing = $state<Record<string, Record<string, number>>>({})
  /** Messages arrivés en direct (seuls eux sont animés). */
  live = new Set<string>()

  // --- serveurs (communautés)
  guilds = $state<Guild[]>([])
  guild = $state<string | null>(localStorage.getItem('fiscord.guild'))
  chan = $state<string | null>(localStorage.getItem('fiscord.chan'))

  // --- interface
  screen = $state<Screen>('dis')
  conv = $state<string | null>(null)
  alt = $state(false)
  search = $state(false)
  prof = $state(false)
  status = $state<Status>((localStorage.getItem('fiscord.status') as Status) || 'on')
  drafts = $state<Record<string, string>>({})
  visible = $state(typeof document === 'undefined' || !document.hidden)

  // --- appels (LiveKit). callConv = id de la discussion OU du salon vocal où je suis.
  inCall = $state(false)
  callConv = $state<string | null>(null)
  joining = $state<string | null>(null)
  mic = $state(true)
  deaf = $state(false)
  /** Qui est dans quel appel, pour tous les appels que je peux voir. */
  voiceStates = $state<Record<string, VoiceState>>({})
  /** Appel entrant qui sonne. */
  ring = $state<{ conv: string; from: string } | null>(null)
  private stopRing: (() => void) | null = null
  private ringTimer: ReturnType<typeof setTimeout> | undefined

  // --- réglages locaux (dossiers et favoris : par compte)
  prefs = $state<Prefs>(load('prefs', DEFAULT_PREFS))
  look = $state(load('look', DEFAULT_LOOK))
  folders = $state<Folder[]>([])
  favs = $state<Record<string, boolean>>({})

  private api = new Api(this.server, this.token)
  private gw: Gateway | null = null

  constructor() {
    this.screen = this.prefs.startScreen as Screen
    // Les anciennes versions avaient coupé les animations à cause du réglage Windows : on les rallume une fois.
    if (this.prefs.animV < 2) { this.prefs.anim = true; this.prefs.animV = 2 }
    voice.onDrop = () => { if (this.inCall) { this.toast('Appel coupé (connexion perdue)'); this.endCall() } }
    // Micro / casque branché ou débranché : on suit (et on revient à l'appareil choisi quand il revient).
    devices.onChange(() => this.applyDevices())
    devices.start()
    this.api.onUnauthorized = () => this.expired()
    $effect.root(() => {
      $effect(() => save('prefs', this.prefs))
      $effect(() => { if (this.me) save('look.' + this.me.id, this.look) })
      $effect(() => { localStorage.setItem('fiscord.guild', this.guild ?? ''); localStorage.setItem('fiscord.chan', this.chan ?? '') })
      $effect(() => { if (this.me) save('folders.' + this.me.id, this.folders) })
      $effect(() => { if (this.me) save('favs.' + this.me.id, this.favs) })
      $effect(() => { localStorage.setItem('fiscord.status', this.status) })
    })
    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.visible = !document.hidden
        if (this.visible) { this.gw?.poke(); const a = this.activeConv; if (a) this.markRead(a) }
        // Retour des réglages du micro : on réessaie tout seul.
        if (this.visible && this.micRetryOnReturn) { this.micRetryOnReturn = false; devices.refresh(); if (this.inCall && !this.mic) this.retryMic() }
      })
      window.addEventListener('online', () => this.gw?.poke())
      window.addEventListener('focus', () => this.gw?.poke())
      // Bouton retour Android / souris : revient à l'écran précédent au lieu de quitter.
      history.replaceState({ screen: this.screen }, '')
      window.addEventListener('popstate', (e) => {
        if (this.search || this.prof) { this.search = false; this.prof = false; history.pushState({ screen: this.screen }, ''); return }
        const s = (e.state?.screen as Screen) ?? 'dis'
        this.screen = s
      })
    }
  }

  // ---------- helpers
  /** Toutes les personnes connues : amis + membres des discussions. */
  people = $derived.by(() => {
    const m: Record<string, User> = {}
    for (const c of this.convs) for (const u of c.members) m[u.id] = u
    for (const u of this.users) m[u.id] = u
    if (this.me) m[this.me.id] = this.me
    return m
  })
  user(id: string): User | undefined { return this.people[id] }
  convName(c: Conversation | undefined): string {
    if (!c) return ''
    if (c.name) return c.name
    const others = c.members.filter((m) => m.id !== this.me?.id)
    return others.map((m) => m.display_name).join(', ') || 'Moi'
  }
  get current() { return this.convs.find((c) => c.id === this.conv) }
  get currentGuild() { return this.guilds.find((g) => g.id === this.guild) }
  get currentChannel() { return this.currentGuild?.channels.find((c) => c.id === this.chan) }
  /** La conversation affichée à l'écran en ce moment (discussion ou salon). */
  get activeConv(): string | null {
    if (this.screen === 'dis') return this.conv
    if (this.screen === 'com') return this.currentChannel?.conversation_id ?? null
    return null
  }
  totalUnread = $derived(this.convs.reduce((n, c) => n + (c.unread || 0), 0))
  guildUnread = $derived(this.guilds.some((g) => g.channels.some((c) => c.unread > 0)))
  private channelOf(convId: string): Channel | undefined {
    for (const g of this.guilds) for (const c of g.channels) if (c.conversation_id === convId) return c
  }

  // ---------- session
  async auth(mode: 'login' | 'register', server: string, username: string, password: string, invite: string, display?: string) {
    this.server = normalizeServer(server) || 'https://fiscord.mission-poilus.cloud'
    localStorage.setItem('fiscord.server', this.server)
    this.api = new Api(this.server)
    this.api.onUnauthorized = () => this.expired()
    const r = mode === 'login'
      ? await this.api.login(username, password)
      : await this.api.register(username, password, invite, display)
    this.token = r.token
    localStorage.setItem('fiscord.token', r.token)
    this.api.token = r.token
    this.notice = ''
    await this.start(r.user)
    askPermission()
  }

  /** Reprend une session enregistrée. Lance une erreur si le serveur est injoignable. */
  async resume() {
    if (!this.token) return
    const me = await this.api.me()
    await this.start(me)
  }

  private async start(me: User) {
    this.me = me
    this.folders = loadRaw('folders.' + me.id, [])
    this.favs = loadRaw('favs.' + me.id, {})
    this.look = load('look.' + me.id, { ...DEFAULT_LOOK })
    await this.reload()
    if (!this.conv || !this.convs.some((c) => c.id === this.conv)) this.conv = this.convs[0]?.id ?? null
    if (this.conv) await this.openConv(this.conv)
    const chConv = this.currentChannel?.conversation_id
    if (chConv) await this.openConvData(chConv)
    this.gw?.close()
    this.gw = new Gateway(() => this.api.wsUrl(), (e) => this.onEvent(e), (s) => {
      const was = this.link
      this.link = s
      if (s === 'on' && was === 'off') this.reload(true)
      // Après plusieurs échecs, on vérifie si la session n'a pas tout simplement expiré.
      if (s === 'off' && this.gw && this.gw.failures === 3) this.api.me().catch(() => {})
    })
    this.gw.connect()
  }

  /** Recharge tout depuis le serveur. `afterCut` : on vide les caches pour ne rien rater. */
  private async reload(afterCut = false) {
    try {
      const [users, convs, friends, guilds, vs] = await Promise.all([this.api.users(), this.api.conversations(), this.api.friends(), this.api.guilds(), this.api.voiceStates().catch(() => [] as VoiceState[])])
      this.voiceStates = Object.fromEntries(vs.map((v) => [v.room_id, v]))
      // Après une coupure, le serveur a pu m'enlever de l'appel : je m'y remets.
      if (this.inCall && this.callConv && this.me && !this.voiceStates[this.callConv]?.user_ids.includes(this.me.id)) this.api.voiceJoin(this.callConv).catch(() => {})
      this.users = users
      this.convs = convs
      this.friends = friends
      this.setGuilds(guilds)
      if (afterCut) {
        const keep = [this.conv, this.currentChannel?.conversation_id].filter(Boolean) as string[]
        for (const id of Object.keys(this.msgs)) if (!keep.includes(id)) delete this.msgs[id]
        for (const id of keep) {
          const fresh = await this.api.messages(id)
          const list = this.msgs[id] ?? []
          // Chat riche : ce qui a été modifié ou supprimé pendant la coupure est remis à jour.
          const ids = new Set(fresh.map((m) => m.id))
          const from = fresh[0]?.created_at
          for (let i = list.length - 1; i >= 0; i--) if (from && list[i].created_at >= from && !ids.has(list[i].id)) list.splice(i, 1)
          for (const m of fresh) if (!insertSorted(list, m)) list[list.findIndex((x) => x.id === m.id)] = m
          this.msgs[id] = list
        }
        const a = this.activeConv
        if (a && this.visible) this.markRead(a)
      }
    } catch { /* on réessaiera à la prochaine reconnexion */ }
  }

  private expired() {
    this.forget()
    this.notice = 'Ta session a expiré. Reconnecte-toi.'
  }

  forget() {
    this.gw?.close()
    this.gw = null
    this.token = null
    this.me = null
    this.convs = []
    this.msgs = {}
    this.users = []
    this.guilds = []
    this.endCall()
    this.voiceStates = {}
    this.dismissRing()
    localStorage.removeItem('fiscord.token')
  }

  async logout(everywhere = false) {
    try { await (everywhere ? this.api.logoutAll() : this.api.logout()) } catch { /* tant pis */ }
    this.forget()
  }

  async rename(name: string) {
    const u = await this.api.updateMe(name)
    this.me = u
  }
  changePassword(cur: string, next: string) { return this.api.changePassword(cur, next) }

  // ---------- amis
  searchUsers(q: string) { return this.api.search(q) }
  async requestFriend(username: string) { await this.api.requestFriend(username); await this.loadFriends() }
  async acceptFriend(id: string) { await this.api.acceptFriend(id); await this.loadFriends() }
  async removeFriend(id: string) { await this.api.removeFriend(id); await this.loadFriends() }
  private async loadFriends() {
    try {
      const [friends, users] = await Promise.all([this.api.friends(), this.api.users()])
      this.friends = friends
      this.users = users
    } catch { /* rien */ }
  }

  // ---------- discussion
  async openConv(id: string) {
    this.conv = id
    if (!this.msgs[id]) {
      // En cas d'erreur, on ne met rien en cache : on réessaiera à la prochaine ouverture.
      try { this.msgs[id] = await this.api.messages(id) } catch { /* réessai plus tard */ }
    }
    if (this.screen === 'dis') this.markRead(id)
  }

  markRead(id: string) {
    const c = this.convs.find((x) => x.id === id) ?? this.channelOf(id)
    if (c && c.unread) { c.unread = 0; this.api.markRead(id).catch(() => {}) }
  }

  async loadOlder(id: string): Promise<boolean> {
    const list = this.msgs[id]
    if (!list?.length) return false
    const older = await this.api.messages(id, list[0].created_at)
    if (!older.length) return false
    for (const m of older) insertSorted(list, m)
    return true
  }

  async send(text: string, conv = this.activeConv, replyTo?: string | null) {
    if (!conv) return
    const m = await this.api.send(conv, text, replyTo)
    // On l'affiche tout de suite, même si le temps réel est coupé (le doublon est ignoré).
    this.addMessage(m, true)
  }

  // ---------- chat riche : modifier, supprimer, réagir
  async editMessage(id: string, content: string) { this.putMessage(await this.api.editMessage(id, content)) }
  async deleteMessage(m: Message) {
    await this.api.deleteMessage(m.id)
    this.dropMessage(m.conversation_id, m.id)
  }
  async toggleReaction(m: Message, emoji: string) {
    const on = !m.reactions?.some((r) => r.emoji === emoji && this.me && r.user_ids.includes(this.me.id))
    this.putMessage(await this.api.react(m.id, emoji, on))
  }
  /** Mentionné (@monpseudo) dans ce texte ? */
  mentionsMe(text: string) { return mentions(text, this.me?.username) }

  /** Remplace un message déjà connu (modifié ou réactions changées). */
  private putMessage(m: Message) {
    const list = this.msgs[m.conversation_id]
    const i = list?.findIndex((x) => x.id === m.id) ?? -1
    if (list && i >= 0) list[i] = m
    const c = this.convs.find((x) => x.id === m.conversation_id)
    if (c?.last_message?.id === m.id) c.last_message = m
  }

  private dropMessage(conv: string, id: string) {
    const list = this.msgs[conv]
    if (list) {
      const i = list.findIndex((x) => x.id === id)
      if (i >= 0) list.splice(i, 1)
      for (const x of list) if (x.reply_to?.id === id) x.reply_to = null
    }
    const c = this.convs.find((x) => x.id === conv)
    if (c?.last_message?.id === id) c.last_message = list?.[list.length - 1] ?? null
  }

  sendTyping() {
    const c = this.activeConv
    if (c) this.gw?.send({ type: 'typing', conversation_id: c })
  }

  async startConversation(userIds: string[], name?: string) {
    const c = await this.api.createConversation(userIds, name)
    this.upsertConv(c)
    this.go('dis')
    await this.openConv(c.id)
    return c
  }
  async renameConv(id: string, name: string) { this.upsertConv(await this.api.renameConversation(id, name)) }
  async addMembers(id: string, ids: string[]) { this.upsertConv(await this.api.addMembers(id, ids)) }
  async leaveConv(id: string) {
    await this.api.leave(id)
    this.removeConv(id)
  }

  private removeConv(id: string) {
    this.convs = this.convs.filter((c) => c.id !== id)
    delete this.msgs[id]
    if (this.conv === id) { this.conv = this.convs[0]?.id ?? null; if (this.conv) this.openConv(this.conv) }
    if (this.callConv === id) this.leaveCall()
  }

  private upsertConv(c: Conversation) {
    const i = this.convs.findIndex((x) => x.id === c.id)
    if (i >= 0) this.convs[i] = { ...c, unread: this.convs[i].unread }
    else this.convs = [c, ...this.convs]
  }

  private addMessage(m: Message, mine = false) {
    const list = this.msgs[m.conversation_id]
    const isNew = list ? insertSorted(list, m) : true
    if (!isNew) return
    this.live.add(m.id)
    const fromMe = mine || m.author_id === this.me?.id
    const watching = this.activeConv === m.conversation_id && this.visible
    if (this.typing[m.conversation_id]) delete this.typing[m.conversation_id][m.author_id]
    const i = this.convs.findIndex((c) => c.id === m.conversation_id)
    if (i < 0) {
      const ch = this.channelOf(m.conversation_id)
      if (!ch) { this.reload(); return }
      // Salon de serveur : pas de son ni de notification pour chaque message (comme Discord),
      // sauf si on me mentionne (@monpseudo).
      if (watching) this.markRead(m.conversation_id)
      else if (!fromMe) {
        ch.unread = (ch.unread || 0) + 1
        if (this.mentionsMe(m.content)) this.ping(`${this.user(m.author_id)?.display_name ?? 'Quelqu\'un'} · #${ch.name}`, m.content)
      }
      return
    }
    const c = this.convs[i]
    const updated = { ...c, last_message: m, unread: fromMe || watching ? c.unread : (c.unread || 0) + 1 }
    this.convs = [updated, ...this.convs.filter((_, j) => j !== i)]
    if (!fromMe) {
      if (watching) this.markRead(m.conversation_id)
      else this.signal(updated, m)
    }
  }

  private signal(c: Conversation, m: Message) {
    const who = this.user(m.author_id)?.display_name ?? 'Quelqu\'un'
    this.ping(c.is_group ? `${who} · ${this.convName(c)}` : who, m.content)
  }

  /** Son + notification système (si l'app est en arrière-plan). */
  private ping(title: string, body: string) {
    if (this.status === 'dnd') return
    if (this.prefs.sounds) ding()
    if (this.prefs.notifs && !this.visible) notify(title, body.slice(0, 140))
  }

  private onEvent(e: ServerEvent) {
    switch (e.type) {
      case 'hello':
        this.me = e.user
        this.online = Object.fromEntries(e.online.map((id) => [id, true]))
        break
      case 'presence':
        this.online = { ...this.online, [e.user_id]: e.online }
        break
      case 'message_created':
        this.addMessage(e.message)
        break
      case 'message_updated':
        this.putMessage(e.message)
        break
      case 'message_deleted':
        this.dropMessage(e.conversation_id, e.message_id)
        break
      case 'conversation_created':
        this.upsertConv(e.conversation)
        break
      case 'guilds_changed':
        this.loadGuilds()
        break
      case 'guild_removed':
        this.guilds = this.guilds.filter((g) => g.id !== e.guild_id)
        if (this.guild === e.guild_id) this.pickGuild(this.guilds[0]?.id ?? null)
        break
      case 'conversation_removed':
        this.removeConv(e.conversation_id)
        break
      case 'friends_changed': {
        const before = this.friends.incoming.length
        this.loadFriends().then(() => { if (this.friends.incoming.length > before && this.prefs.sounds) ding(0.1) })
        break
      }
      case 'user_updated': {
        const u = e.user
        this.users = this.users.map((x) => (x.id === u.id ? u : x))
        if (this.me?.id === u.id) this.me = u
        this.convs = this.convs.map((c) => ({ ...c, members: c.members.map((m) => (m.id === u.id ? u : m)) }))
        break
      }
      case 'voice_state': {
        if (e.user_ids.length) this.voiceStates[e.room_id] = { room_id: e.room_id, kind: e.kind, user_ids: e.user_ids }
        else delete this.voiceStates[e.room_id]
        // Celui qui appelait a raccroché avant qu'on réponde : on arrête de sonner.
        if (this.ring?.conv === e.room_id && !e.user_ids.length) this.dismissRing()
        break
      }
      case 'call_ring':
        this.incoming(e.conversation_id, e.from)
        break
      case 'typing': {
        const t = (this.typing[e.conversation_id] ??= {})
        t[e.user_id] = Date.now() + 4000
        setTimeout(() => {
          const cur = this.typing[e.conversation_id]
          if (cur && cur[e.user_id] <= Date.now()) delete cur[e.user_id]
        }, 4100)
        break
      }
    }
  }

  // ---------- navigation
  go(s: Screen) {
    if (s !== this.screen) history.pushState({ screen: s }, '')
    this.screen = s
    this.search = false
    this.prof = false
    const a = this.activeConv
    if (a) { if (this.msgs[a]) this.markRead(a); else this.openConvData(a) }
  }

  // ---------- serveurs (communautés)
  private setGuilds(list: Guild[]) {
    // On garde le compteur local de non-lus si le serveur n'en sait pas plus.
    this.guilds = list
    if (!this.guild || !list.some((g) => g.id === this.guild)) this.guild = list[0]?.id ?? null
    const g = this.currentGuild
    if (g && (!this.chan || !g.channels.some((c) => c.id === this.chan))) this.chan = g.channels.find((c) => c.kind === 'text')?.id ?? null
  }
  async loadGuilds() {
    try { this.setGuilds(await this.api.guilds()); this.users = await this.api.users() } catch { /* réessai à la reconnexion */ }
  }
  private async openConvData(id: string) {
    if (!this.msgs[id]) { try { this.msgs[id] = await this.api.messages(id) } catch { /* plus tard */ } }
    if (this.activeConv === id) this.markRead(id)
  }
  pickGuild(id: string | null) {
    this.guild = id
    const g = this.currentGuild
    this.chan = g?.channels.find((c) => c.kind === 'text')?.id ?? null
    const a = this.currentChannel?.conversation_id
    if (a) this.openConvData(a)
  }
  pickChannel(id: string) {
    const ch = this.currentGuild?.channels.find((c) => c.id === id)
    if (!ch || ch.kind !== 'text') return
    this.chan = id
    if (ch.conversation_id) this.openConvData(ch.conversation_id)
  }
  private upsertGuild(g: Guild) {
    const i = this.guilds.findIndex((x) => x.id === g.id)
    if (i >= 0) this.guilds[i] = g
    else this.guilds = [...this.guilds, g]
  }
  async createGuild(name: string) {
    const g = await this.api.createGuild(name)
    this.upsertGuild(g)
    this.pickGuild(g.id)
    return g
  }
  async joinGuild(code: string) {
    const g = await this.api.joinInvite(code.trim().replace(/^.*\//, ''))
    this.upsertGuild(g)
    this.go('com')
    this.pickGuild(g.id)
    this.users = await this.api.users().catch(() => this.users)
    return g
  }
  previewInvite(code: string) { return this.api.previewInvite(code.trim().replace(/^.*\//, '')) }
  async renameGuild(id: string, name: string) { this.upsertGuild(await this.api.renameGuild(id, name)) }
  async leaveGuild(id: string) { await this.api.leaveGuild(id); this.dropGuild(id) }
  async deleteGuild(id: string) { await this.api.deleteGuild(id); this.dropGuild(id) }
  private dropGuild(id: string) {
    this.guilds = this.guilds.filter((g) => g.id !== id)
    if (this.guild === id) this.pickGuild(this.guilds[0]?.id ?? null)
  }
  async createChannel(name: string, kind: 'text' | 'voice') {
    if (!this.guild) return
    const c = await this.api.createChannel(this.guild, name, kind)
    await this.loadGuilds()
    if (kind === 'text') this.pickChannel(c.id)
  }
  async editChannel(id: string, patch: { name?: string; topic?: string }) { await this.api.editChannel(id, patch); await this.loadGuilds() }
  async deleteChannel(id: string) { await this.api.deleteChannel(id); await this.loadGuilds() }
  members(id: string) { return this.api.members(id) }
  setRole(g: string, u: string, r: 'owner' | 'admin' | 'member') { return this.api.setRole(g, u, r) }
  kick(g: string, u: string) { return this.api.kick(g, u) }
  ban(g: string, u: string) { return this.api.ban(g, u) }
  unban(g: string, u: string) { return this.api.unban(g, u) }
  bans(g: string) { return this.api.bans(g) }
  createInvite(g: string, maxAge?: number | null, maxUses?: number | null) { return this.api.createInvite(g, maxAge, maxUses) }
  invites(g: string) { return this.api.invites(g) }
  revokeInvite(code: string) { return this.api.revokeInvite(code) }
  /** Envoie une invitation à un ami en message privé (crée la discussion si besoin, sans changer d'écran). */
  async sendInviteTo(friendId: string, code: string, guildName: string) {
    const c = await this.api.createConversation([friendId])
    this.upsertConv(c)
    const m = await this.api.send(c.id, `Rejoins mon serveur « ${guildName} » sur Fiscord : fiscord://invite/${code}`)
    this.addMessage(m, true)
  }

  // ---------- appels
  /** Nom à afficher pour un appel (discussion ou « 🔊 salon · serveur »). */
  callName(room = this.callConv): string {
    if (!room) return ''
    const c = this.convs.find((x) => x.id === room)
    if (c) return this.convName(c)
    for (const g of this.guilds) { const ch = g.channels.find((x) => x.id === room); if (ch) return `${ch.name} · ${g.name}` }
    return 'Appel'
  }
  /** Personnes dans un appel. */
  inRoom(room: string | null | undefined): string[] { return (room && this.voiceStates[room]?.user_ids) || [] }

  async joinCall(room = this.conv) {
    if (!room || this.joining) return
    if (this.inCall && this.callConv === room) return
    this.joining = room
    this.dismissRing()
    try {
      if (this.inCall) await voice.disconnect()
      const t = await this.api.voiceJoin(room)
      this.callConv = room
      this.inCall = true
      if (this.deaf) { this.deaf = false; this.mic = true }
      await voice.connect(t, {
        mic: this.mic, noise: this.prefs.noise, echo: this.prefs.echo, volume: this.prefs.outVol / 100,
        micDevice: devices.pick('in', this.prefs.micDevice), outDevice: canPickOutput ? devices.pick('out', this.prefs.outDevice) : '',
        gate: this.prefs.gate, gateDb: this.prefs.gateDb,
      })
      // Micro refusé ou introuvable : on rejoint quand même, micro coupé, avec le bandeau pour réessayer.
      if (this.mic && voice.micIssue) { this.mic = false; this.toast(voice.micIssue.text) }
      if (this.prefs.sounds) ding(0.08)
    } catch (x) {
      this.toast((x as Error).message || 'Impossible de rejoindre l\'appel')
      if (this.callConv === room) this.endCall(true)
    } finally { this.joining = null }
  }
  leaveCall() { if (this.inCall) this.endCall(true) }
  private endCall(tellServer = false) {
    const was = this.inCall
    this.inCall = false
    this.callConv = null
    voice.disconnect()
    voice.micIssue = null
    if (tellServer && was) this.api.voiceLeave().catch(() => {})
  }
  async toggleMic() {
    const next = !this.mic
    if (next && this.deaf) { this.deaf = false; voice.setVolume(this.prefs.outVol / 100) }
    this.mic = next
    // Rallumer le micro redemande l'accès à chaque fois : après un refus, on peut toujours réessayer.
    if (this.inCall && !(await voice.setMic(next)) && next) { this.mic = false; this.toast(voice.micError) }
  }
  /** Bouton « Réessayer » du bandeau micro. */
  async retryMic() {
    this.mic = false
    await this.toggleMic()
  }
  /** Bouton « Ouvrir les réglages » : réglages de l'appli (Android) ou confidentialité du micro (Windows). */
  async openMicSettings() {
    this.micRetryOnReturn = true
    const a = androidBridge()
    try {
      if (a) a.openAppSettings()
      else await invoke('open_mic_settings')
    } catch {
      this.micRetryOnReturn = false
      this.toast('Ouvre les réglages du micro de ton appareil')
    }
  }
  private micRetryOnReturn = false
  toggleDeaf() {
    this.deaf = !this.deaf
    voice.setVolume(this.deaf ? 0 : this.prefs.outVol / 100)
    // Comme Discord : couper le casque coupe aussi le micro, le remettre rallume le micro.
    this.mic = !this.deaf
    if (this.inCall) voice.setMic(this.mic).then((ok) => { if (!ok && this.mic) { this.mic = false; this.toast(voice.micError) } })
  }
  shareScreen(on: boolean, q: Quality = this.prefs.shareQ) {
    if (on) this.prefs.shareQ = q
    return voice.share(on, q).catch((x) => this.toast((x as Error).message))
  }

  // ---------- appareils (micro, sortie son)
  /** Choisit le micro ('in') ou la sortie son ('out'). '' = par défaut. S'applique tout de suite en appel. */
  setDevice(kind: 'in' | 'out', id: string) {
    if (kind === 'in') this.prefs.micDevice = id
    else this.prefs.outDevice = id
    if (this.inCall) voice.switchDevice(kind === 'in' ? 'audioinput' : 'audiooutput', id)
  }
  setGate(on: boolean, db = this.prefs.gateDb) {
    this.prefs.gate = on
    this.prefs.gateDb = db
    voice.setGate(on, db)
  }
  /** Un appareil a été branché/débranché : appareil choisi s'il est là, sinon celui par défaut. */
  private applyDevices() {
    if (!this.inCall || !devices.labeled) return
    const mic = devices.pick('in', this.prefs.micDevice)
    if (mic !== voice.activeMic) voice.switchDevice('audioinput', mic)
    if (canPickOutput) {
      const out = devices.pick('out', this.prefs.outDevice)
      if (out !== voice.activeOut) voice.switchDevice('audiooutput', out)
    }
  }

  private incoming(conv: string, from: string) {
    if (from === this.me?.id || (this.inCall && this.callConv === conv) || this.status === 'dnd') return
    this.dismissRing()
    this.ring = { conv, from }
    if (this.prefs.sounds) this.stopRing = ringtone()
    const who = this.user(from)?.display_name ?? 'Quelqu\'un'
    if (!this.visible && this.prefs.notifs) notify(`${who} t'appelle`, this.callName(conv))
    this.ringTimer = setTimeout(() => this.dismissRing(), 30000)
  }
  dismissRing() {
    this.stopRing?.()
    this.stopRing = null
    clearTimeout(this.ringTimer)
    this.ring = null
  }
  async acceptRing() {
    const r = this.ring
    if (!r) return
    this.dismissRing()
    this.go('dis')
    await this.openConv(r.conv)
    await this.joinCall(r.conv)
  }

  // ---------- dossiers de contacts (sur cet appareil, par compte)
  moveTo(ids: string[], folder: string | null) {
    this.folders = this.folders.map((f) => ({ ...f, m: f.m.filter((x) => !ids.includes(x)) }))
    if (folder) {
      const f = this.folders.find((x) => x.id === folder)
      if (f) { f.m = [...f.m, ...ids]; f.open = true }
    }
  }
  addFolder(name: string, ids: string[]) {
    this.folders = this.folders.map((f) => ({ ...f, m: f.m.filter((x) => !ids.includes(x)) }))
    this.folders.push({ id: 'f' + Date.now(), name: name.slice(0, 28), color: PAL[this.folders.length % PAL.length], open: true, m: [...ids] })
  }
  removeFolder(id: string) { this.folders = this.folders.filter((f) => f.id !== id) }
}

export const app = new Store()
