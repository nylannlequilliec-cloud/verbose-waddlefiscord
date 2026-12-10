// État global de l'app (runes Svelte 5). Ce qui vient du serveur + les réglages locaux.
import { Api, ApiError, Gateway, normalizeServer, type Conversation, type Friends, type Message, type ServerEvent, type User } from './api'
import { THEMES, toCode, type Theme } from './theme'
import { load, loadRaw, save, PAL } from './util'
import { ding, notify, askPermission } from './notify'

export type Screen = 'dis' | 'con' | 'com' | 'pro' | 'set'
export type Status = 'on' | 'away' | 'dnd'

const reducedMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
export const touch = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches

export const DEFAULT_PREFS = {
  anim: !reducedMotion, scale: 100, radius: 18, avatars: true, h24: true, typing: true, enter: !touch,
  dockTab: true, notifs: true, sounds: true, focusRing: true, bigTargets: touch, startScreen: 'dis',
  noise: true, echo: true, ptt: false, outVol: 100,
}
export type Prefs = typeof DEFAULT_PREFS

export const DEFAULT_LOOK = {
  themeName: 'Nuit', theme: THEMES.Nuit as Theme, code: toCode(THEMES.Nuit),
  bz: [0.2, 0.8, 0.2, 1], spd: 1, preset: 'fiscord',
  banner: 0, deco: 'neon', effect: 'spark', bio: 'Je code Fiscord avec mes potes.',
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

  // --- données serveur
  users = $state<User[]>([])
  friends = $state<Friends>({ friends: [], incoming: [], outgoing: [] })
  convs = $state<Conversation[]>([])
  msgs = $state<Record<string, Message[]>>({})
  typing = $state<Record<string, Record<string, number>>>({})
  /** Messages arrivés en direct (seuls eux sont animés). */
  live = new Set<string>()

  // --- interface
  screen = $state<Screen>('dis')
  conv = $state<string | null>(null)
  alt = $state(false)
  search = $state(false)
  prof = $state(false)
  status = $state<Status>((localStorage.getItem('fiscord.status') as Status) || 'on')
  drafts = $state<Record<string, string>>({})
  visible = $state(typeof document === 'undefined' || !document.hidden)

  // --- appel (interface seulement : le son arrive avec LiveKit)
  inCall = $state(false)
  callConv = $state<string | null>(null)
  mic = $state(true)
  deaf = $state(false)

  // --- réglages locaux (dossiers et favoris : par compte)
  prefs = $state<Prefs>(load('prefs', DEFAULT_PREFS))
  look = $state(load('look', DEFAULT_LOOK))
  folders = $state<Folder[]>([])
  favs = $state<Record<string, boolean>>({})

  private api = new Api(this.server, this.token)
  private gw: Gateway | null = null

  constructor() {
    this.screen = this.prefs.startScreen as Screen
    this.api.onUnauthorized = () => this.expired()
    $effect.root(() => {
      $effect(() => save('prefs', this.prefs))
      $effect(() => save('look', this.look))
      $effect(() => { if (this.me) save('folders.' + this.me.id, this.folders) })
      $effect(() => { if (this.me) save('favs.' + this.me.id, this.favs) })
      $effect(() => { localStorage.setItem('fiscord.status', this.status) })
    })
    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.visible = !document.hidden
        if (this.visible) { this.gw?.poke(); if (this.screen === 'dis' && this.conv) this.markRead(this.conv) }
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
  totalUnread = $derived(this.convs.reduce((n, c) => n + (c.unread || 0), 0))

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
    this.folders = loadRaw('folders.' + me.id, loadRaw('folders', []))
    this.favs = loadRaw('favs.' + me.id, loadRaw('favs', {}))
    await this.reload()
    if (!this.conv || !this.convs.some((c) => c.id === this.conv)) this.conv = this.convs[0]?.id ?? null
    if (this.conv) await this.openConv(this.conv)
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
      const [users, convs, friends] = await Promise.all([this.api.users(), this.api.conversations(), this.api.friends()])
      this.users = users
      this.convs = convs
      this.friends = friends
      if (afterCut) {
        for (const id of Object.keys(this.msgs)) if (id !== this.conv) delete this.msgs[id]
        if (this.conv) {
          const fresh = await this.api.messages(this.conv)
          const list = this.msgs[this.conv] ?? []
          for (const m of fresh) insertSorted(list, m)
          this.msgs[this.conv] = list
          if (this.screen === 'dis' && this.visible) this.markRead(this.conv)
        }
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
    this.inCall = false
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
    const c = this.convs.find((x) => x.id === id)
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

  async send(text: string) {
    if (!this.conv) return
    const m = await this.api.send(this.conv, text)
    // On l'affiche tout de suite, même si le temps réel est coupé (le doublon est ignoré).
    this.addMessage(m, true)
  }

  sendTyping() {
    if (this.conv) this.gw?.send({ type: 'typing', conversation_id: this.conv })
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
    if (this.callConv === id) this.inCall = false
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
    const i = this.convs.findIndex((c) => c.id === m.conversation_id)
    if (i < 0) { this.reload(); return }
    const c = this.convs[i]
    const fromMe = mine || m.author_id === this.me?.id
    const watching = this.screen === 'dis' && this.conv === m.conversation_id && this.visible
    const updated = { ...c, last_message: m, unread: fromMe || watching ? c.unread : (c.unread || 0) + 1 }
    this.convs = [updated, ...this.convs.filter((_, j) => j !== i)]
    if (this.typing[m.conversation_id]) delete this.typing[m.conversation_id][m.author_id]
    if (!fromMe) {
      if (watching) this.markRead(m.conversation_id)
      else this.signal(updated, m)
    }
  }

  private signal(c: Conversation, m: Message) {
    if (this.status === 'dnd') return
    if (this.prefs.sounds) ding()
    if (this.prefs.notifs && !this.visible) {
      const who = this.user(m.author_id)?.display_name ?? 'Quelqu\'un'
      notify(c.is_group ? `${who} · ${this.convName(c)}` : who, m.content.slice(0, 140))
    }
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
      case 'conversation_created':
        this.upsertConv(e.conversation)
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
    if (s === 'dis' && this.conv) this.markRead(this.conv)
  }

  // ---------- appel (interface)
  joinCall(conv = this.conv) { if (conv) { this.inCall = true; this.callConv = conv } }
  leaveCall() { this.inCall = false }
  toggleMic() { this.mic = !this.mic; if (this.mic) this.deaf = false }
  toggleDeaf() { this.deaf = !this.deaf; this.mic = !this.deaf }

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
