// État global de l'app (runes Svelte 5). Ce qui vient du serveur + les réglages locaux.
import { Api, ApiError, Gateway, type Conversation, type Message, type ServerEvent, type User } from './api'
import { THEMES, toCode, type Theme } from './theme'
import { load, loadRaw, save, PAL } from './util'

export type Screen = 'dis' | 'con' | 'com' | 'pro' | 'set'
export type Status = 'on' | 'away' | 'dnd'

export const DEFAULT_PREFS = {
  anim: true, scale: 100, radius: 18, density: 'conf', avatars: true, h24: true, typing: true, enter: true,
  links: true, emojiBig: true, noise: true, echo: true, ptt: false, micSens: 60, outVol: 80, dockTab: true,
  joinSound: true, notifs: true, sounds: true, dndNight: false, preview: true, mentionsOnly: false, whoCall: 'amis',
  readReceipts: true, showStatus: true, activity: false, contrast: false, focusRing: true, bigTargets: false,
  captions: false, lang: 'fr', startScreen: 'dis', autostart: false, tray: true,
}
export type Prefs = typeof DEFAULT_PREFS

export const DEFAULT_LOOK = {
  themeName: 'Nuit', theme: THEMES.Nuit as Theme, code: toCode(THEMES.Nuit),
  bz: [0.2, 0.8, 0.2, 1], spd: 1, preset: 'fiscord',
  banner: 0, deco: 'neon', effect: 'spark', bio: 'Je code Fiscord avec mes potes.',
}

export interface Folder { id: string; name: string; color: string; open: boolean; m: string[] }

class Store {
  // --- session
  server = $state(localStorage.getItem('fiscord.server') || 'https://fiscord.mission-poilus.cloud')
  token = $state<string | null>(localStorage.getItem('fiscord.token'))
  me = $state<User | null>(null)
  online = $state<Record<string, boolean>>({})
  link = $state<'on' | 'off'>('off')

  // --- données serveur
  users = $state<User[]>([])
  convs = $state<Conversation[]>([])
  msgs = $state<Record<string, Message[]>>({})
  typing = $state<Record<string, { user: string; until: number }>>({})

  // --- interface
  screen = $state<Screen>('dis')
  conv = $state<string | null>(null)
  alt = $state(false)
  search = $state(false)
  prof = $state(false)
  status = $state<Status>((localStorage.getItem('fiscord.status') as Status) || 'on')

  // --- appel (simulé au jalon 1 : l'audio arrive avec LiveKit au jalon 3)
  inCall = $state(false)
  callConv = $state<string | null>(null)
  mic = $state(true)
  deaf = $state(false)

  // --- réglages locaux
  prefs = $state<Prefs>(load('prefs', DEFAULT_PREFS))
  look = $state(load('look', DEFAULT_LOOK))
  folders = $state<Folder[]>(loadRaw('folders', []))
  favs = $state<Record<string, boolean>>(loadRaw('favs', {}))

  private api = new Api(this.server, this.token)
  private gw: Gateway | null = null

  constructor() {
    this.screen = this.prefs.startScreen as Screen
    $effect.root(() => {
      $effect(() => save('prefs', this.prefs))
      $effect(() => save('look', this.look))
      $effect(() => save('folders', this.folders))
      $effect(() => save('favs', this.favs))
      $effect(() => { localStorage.setItem('fiscord.status', this.status) })
    })
  }

  // ---------- helpers
  user(id: string): User | undefined {
    return this.users.find((u) => u.id === id) ?? (this.me?.id === id ? this.me : undefined)
  }
  convName(c: Conversation | undefined): string {
    if (!c) return ''
    if (c.name) return c.name
    const others = c.members.filter((m) => m.id !== this.me?.id)
    return others.map((m) => m.display_name).join(', ') || 'Moi'
  }
  get current() { return this.convs.find((c) => c.id === this.conv) }

  // ---------- session
  async auth(mode: 'login' | 'register', server: string, username: string, password: string, invite: string, display?: string) {
    this.server = server.trim().replace(/\/+$/, '') || 'http://localhost:8080'
    localStorage.setItem('fiscord.server', this.server)
    this.api = new Api(this.server)
    const r = mode === 'login'
      ? await this.api.login(username, password)
      : await this.api.register(username, password, invite, display)
    this.token = r.token
    localStorage.setItem('fiscord.token', r.token)
    this.api.token = r.token
    this.me = r.user
    await this.start()
  }

  /** Reprend une session enregistrée. Renvoie false si le jeton n'est plus valable. */
  async resume(): Promise<boolean> {
    if (!this.token) return false
    try {
      this.me = await this.api.me()
      await this.start()
      return true
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) this.forget()
      throw e
    }
  }

  private async start() {
    const [users, convs] = await Promise.all([this.api.users(), this.api.conversations()])
    this.users = users
    this.convs = convs
    if (!this.conv || !convs.some((c) => c.id === this.conv)) this.conv = convs[0]?.id ?? null
    if (this.conv) await this.openConv(this.conv)
    this.gw?.close()
    this.gw = new Gateway(() => this.api.wsUrl(), (e) => this.onEvent(e), (s) => {
      const was = this.link
      this.link = s
      // Après une coupure, on recharge pour ne rien rater.
      if (s === 'on' && was === 'off' && this.me) this.refresh()
    })
    this.gw.connect()
  }

  private async refresh() {
    try {
      this.convs = await this.api.conversations()
      this.users = await this.api.users()
      if (this.conv) this.msgs[this.conv] = await this.api.messages(this.conv)
    } catch { /* on réessaiera */ }
  }

  forget() {
    this.gw?.close()
    this.gw = null
    this.token = null
    this.me = null
    this.convs = []
    this.msgs = {}
    localStorage.removeItem('fiscord.token')
  }

  async logout() {
    try { await this.api.logout() } catch { /* tant pis */ }
    this.forget()
  }

  async rename(name: string) {
    const u = await this.api.updateMe(name)
    this.me = u
    this.users = this.users.map((x) => (x.id === u.id ? u : x))
  }

  // ---------- discussion
  async openConv(id: string) {
    this.conv = id
    if (!this.msgs[id]) {
      try { this.msgs[id] = await this.api.messages(id) } catch { this.msgs[id] = [] }
    }
  }

  async loadOlder(id: string): Promise<boolean> {
    const list = this.msgs[id]
    if (!list?.length) return false
    const older = await this.api.messages(id, list[0].created_at)
    if (!older.length) return false
    this.msgs[id] = [...older, ...list]
    return true
  }

  async send(text: string) {
    if (!this.conv) return
    await this.api.send(this.conv, text)
    // Le message revient aussi par le gateway : on l'ajoute une seule fois (voir addMessage).
  }

  sendTyping() {
    if (this.conv) this.gw?.send({ type: 'typing', conversation_id: this.conv })
  }

  async startConversation(userIds: string[], name?: string) {
    const c = await this.api.createConversation(userIds, name)
    this.upsertConv(c)
    this.screen = 'dis'
    await this.openConv(c.id)
    return c
  }

  private upsertConv(c: Conversation) {
    const i = this.convs.findIndex((x) => x.id === c.id)
    if (i >= 0) this.convs[i] = c
    else this.convs = [c, ...this.convs]
  }

  private addMessage(m: Message) {
    const list = this.msgs[m.conversation_id]
    if (list && !list.some((x) => x.id === m.id)) list.push(m)
    const i = this.convs.findIndex((c) => c.id === m.conversation_id)
    if (i >= 0) {
      const c = { ...this.convs[i], last_message: m }
      this.convs = [c, ...this.convs.filter((_, j) => j !== i)]
    } else {
      this.refresh()
    }
    delete this.typing[m.conversation_id]
  }

  private onEvent(e: ServerEvent) {
    switch (e.type) {
      case 'hello':
        this.me = e.user
        this.online = Object.fromEntries(e.online.map((id) => [id, true]))
        break
      case 'presence':
        this.online = { ...this.online, [e.user_id]: e.online }
        if (e.online && !this.users.some((u) => u.id === e.user_id)) this.refresh()
        break
      case 'message_created':
        this.addMessage(e.message)
        break
      case 'user_updated': {
        const u = e.user
        this.users = this.users.map((x) => (x.id === u.id ? u : x))
        if (this.me?.id === u.id) this.me = u
        this.convs = this.convs.map((c) => ({ ...c, members: c.members.map((m) => (m.id === u.id ? u : m)) }))
        break
      }
      case 'conversation_created':
        this.upsertConv(e.conversation)
        break
      case 'typing': {
        this.typing[e.conversation_id] = { user: e.user_id, until: Date.now() + 4000 }
        setTimeout(() => {
          const t = this.typing[e.conversation_id]
          if (t && t.until <= Date.now()) delete this.typing[e.conversation_id]
        }, 4100)
        break
      }
    }
  }

  // ---------- navigation
  go(s: Screen) {
    this.screen = s
    this.search = false
    this.prof = false
  }

  // ---------- appel simulé
  joinCall(conv = this.conv) { if (conv) { this.inCall = true; this.callConv = conv } }
  leaveCall() { this.inCall = false }
  toggleMic() { this.mic = !this.mic; if (this.mic) this.deaf = false }
  toggleDeaf() { this.deaf = !this.deaf; this.mic = !this.deaf }

  // ---------- dossiers de contacts (locaux au jalon 1)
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
