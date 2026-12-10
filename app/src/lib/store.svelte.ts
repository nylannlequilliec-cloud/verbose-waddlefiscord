// État global de l'app (runes Svelte 5). Ce qui vient du serveur + les réglages locaux.
import { Api, ApiError, Gateway, normalizeServer, type Channel, type Conversation, type Friends, type Guild, type Message, type ServerEvent, type User, type VoiceState } from './api'
import { THEMES, toCode, type Theme } from './theme'
import { load, loadRaw, save, PAL } from './util'
import { ding, notify, askPermission, ringtone, ringback } from './notify'
// Léger : l'état des appels. Le moteur LiveKit, lui, n'est chargé qu'au premier appel.
import { voice, MAX_USER_VOL, type Quality } from './voice.svelte'
import { devices, canPickOutput } from './devices.svelte'
import { mentions } from './rich'
import { invoke } from '@tauri-apps/api/core'
import { desktop, setCloseToTray, setGlobalPtt, onGlobalPtt, onWindowFocus, showUnread } from './desktop'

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
  noise: true, echo: true, outVol: 100,
  // Appuyer pour parler (touche = code DOM, ex. « KeyV ») ; sinon détection vocale.
  ptt: false, pttKey: 'KeyV', pttName: 'V',
  // PC : le × réduit dans la zone de notification au lieu de quitter (comme Discord).
  closeTray: true,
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
/** Volume d'une personne pour moi seul : v (1 = 100 %), m = coupée pour moi. */
export interface UserVol { v: number; m: boolean }

/** Pourquoi le serveur m'a sorti d'un appel (événement `voice_ended`). */
const VOICE_ENDED: Record<string, string> = {
  deleted: 'Le salon vocal a été supprimé',
  kicked: 'Tu as été retiré de l\'appel',
  left: 'Appel terminé : tu as quitté le groupe ou le serveur',
  replaced: 'Appel quitté : tu en as rejoint un autre',
}
/** Nom lisible d'une touche hors caractère (Espace, Verr. Maj, F8…). Les lettres sont lues à la capture. */
export function keyName(code: string): string {
  const m = /^(?:Key|Digit)(.)$/.exec(code)
  if (m) return m[1]
  const NAMES: Record<string, string> = {
    Space: 'Espace', CapsLock: 'Verr. Maj', Tab: 'Tab', ShiftLeft: 'Maj gauche', ShiftRight: 'Maj droite',
    ControlLeft: 'Ctrl gauche', ControlRight: 'Ctrl droite', AltLeft: 'Alt', AltRight: 'Alt Gr', Insert: 'Inser', Delete: 'Suppr',
    Home: 'Début', End: 'Fin', PageUp: 'Page préc.', PageDown: 'Page suiv.', Pause: 'Pause', ScrollLock: 'Arrêt défil.',
  }
  return NAMES[code] ?? code.replace(/^Numpad/, 'Pavé ').replace(/^Arrow/, 'Flèche ')
}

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
  /** La fenêtre a le focus (au premier plan). Sur PC, une fenêtre visible mais derrière un jeu ne l'a pas. */
  focused = $state(typeof document === 'undefined' || document.hasFocus())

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
  /** J'appelle et personne n'a encore décroché : « Appel en cours… » puis « Personne n'a répondu » après 30 s. */
  outgoing = $state<{ room: string; state: 'ringing' | 'missed' } | null>(null)
  private stopBack: (() => void) | null = null
  private outTimer: ReturnType<typeof setTimeout> | undefined
  /** Appuyer pour parler : touche tenue en ce moment. */
  pttHeld = $state(false)
  /** Paramètres > Appels est en train de lire une touche : on ne déclenche pas l'appuyer-pour-parler. */
  capturingKey = false
  /** PC : l'icône de la zone de notification existe (donc « Fermer = réduire » marche). */
  trayOk = $state(false)
  /** Volume de chaque personne pour moi seul (enregistré sur cet appareil). */
  userVol = $state<Record<string, UserVol>>(loadRaw('uvol', {}))
  private micBeforeDeaf = true
  /** Incrémenté à chaque raccrochage : un « rejoindre » en cours sait qu'il a été annulé. */
  private joinSeq = 0

  // --- réglages locaux (dossiers et favoris : par compte)
  prefs = $state<Prefs>(load('prefs', DEFAULT_PREFS))
  look = $state(load('look', DEFAULT_LOOK))
  folders = $state<Folder[]>([])
  favs = $state<Record<string, boolean>>({})

  private api = new Api(this.server, this.token)
  private gw: Gateway | null = null
  /** Le premier `hello` de la connexion temps réel est déjà arrivé : les suivants = reconnexion. */
  private helloSeen = false
  /** Accusés de lecture en attente (un par discussion, regroupés sur 1 s). */
  private readT: Record<string, ReturnType<typeof setTimeout>> = {}
  /** Dernier message signalé lu au serveur, par discussion (évite de renvoyer pour rien). */
  private readMark: Record<string, string> = {}
  /** Discussions en cache, de la plus ancienne à la plus récemment ouverte. */
  private recent: string[] = []

  constructor() {
    this.screen = this.prefs.startScreen as Screen
    // Les anciennes versions avaient coupé les animations à cause du réglage Windows : on les rallume une fois.
    if (this.prefs.animV < 2) { this.prefs.anim = true; this.prefs.animV = 2 }
    voice.onDrop = (why) => {
      if (!this.inCall) return
      // Rejoint depuis un autre appareil (même compte) : c'est lui qui est dans l'appel maintenant.
      if (why === 'elsewhere') { this.toast('Appel repris sur un autre appareil'); this.endCall() }
      // Sorti par le serveur : `voice_ended` dit pourquoi.
      else if (why === 'removed') this.endCall()
      // Connexion perdue : on prévient le serveur, sinon les autres nous croient encore là.
      else { this.toast('Appel coupé (connexion perdue)'); this.endCall(true) }
    }
    for (const [id, u] of Object.entries(this.userVol)) voice.setUserVolume(id, u.m ? 0 : u.v)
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
      $effect(() => save('uvol', this.userVol))
      // Non-lus : titre « (3) Fiscord » et pastille sur l'icône de la barre des tâches.
      $effect(() => { showUnread(this.me ? this.totalUnread : 0) })
      // Appuyer pour parler : la voix ne part que touche tenue.
      $effect(() => voice.setTransmit(this.prefs.ptt, this.pttHeld))
      // Hors de Fiscord (en jeu), la touche est écoutée par le système ; dans Fiscord, par la page.
      $effect(() => { setGlobalPtt(desktop && this.inCall && this.prefs.ptt && !this.focused ? this.prefs.pttKey : null) })
      $effect(() => { const on = this.prefs.closeTray; setCloseToTray(on).then((ok) => (this.trayOk = ok)) })
    })
    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.visible = !document.hidden
        if (this.visible) { this.gw?.poke(); const a = this.activeConv; if (a && this.attending) this.markRead(a) }
        // Retour des réglages du micro : on réessaie tout seul.
        if (this.visible && this.micRetryOnReturn) { this.micRetryOnReturn = false; devices.refresh(); if (this.inCall && !this.mic) this.retryMic() }
      })
      window.addEventListener('online', () => this.gw?.poke())
      window.addEventListener('focus', () => this.setFocus(true))
      window.addEventListener('blur', () => this.setFocus(false))
      onWindowFocus((f) => this.setFocus(f))
      document.documentElement.classList.toggle('idle', !this.focused)
      // Appuyer pour parler dans Fiscord (la touche n'est pas bloquée : elle s'écrit aussi dans le chat).
      window.addEventListener('keydown', (e) => {
        if (e.code === this.prefs.pttKey && this.prefs.ptt && this.inCall && !e.repeat && !this.capturingKey) this.pttHeld = true
      }, true)
      window.addEventListener('keyup', (e) => { if (e.code === this.prefs.pttKey && this.pttHeld) this.pttHeld = false }, true)
      onGlobalPtt((down) => { if (this.prefs.ptt && this.inCall) this.pttHeld = down })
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
  /**
   * Je regarde vraiment l'app : visible ET au premier plan sur PC (Fiscord sur le 2e écran ou
   * derrière un jeu ne compte pas : les messages y restent non lus, avec son et notification).
   * Sur téléphone, visible suffit.
   */
  get attending() { return this.visible && (touch || this.focused) }
  private setFocus(f: boolean) {
    if (this.focused === f) return
    this.focused = f
    // Les animations en boucle peuvent se mettre en pause quand la fenêtre est en arrière-plan.
    document.documentElement.classList.toggle('idle', !f)
    if (f) {
      this.gw?.poke()
      const a = this.activeConv
      if (a && this.visible) this.markRead(a)
    } else if (this.pttHeld) this.pttHeld = false // touche relâchée hors de la fenêtre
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
    // Le temps réel d'abord (en parallèle du chargement) : ce qui arrive pendant ce temps n'est pas perdu.
    // Un seul chargement complet au démarrage ; le suivant n'aura lieu qu'après une vraie coupure.
    this.connectGateway()
    await this.reload()
    if (!this.conv || !this.convs.some((c) => c.id === this.conv)) this.conv = this.convs[0]?.id ?? null
    if (this.conv) await this.openConv(this.conv)
    const chConv = this.currentChannel?.conversation_id
    if (chConv) await this.openConvData(chConv)
  }

  private connectGateway() {
    this.gw?.close()
    this.helloSeen = false
    const gw = new Gateway(() => this.api.wsUrl(), (e) => this.onEvent(e), (s) => {
      if (this.gw !== gw) return
      this.link = s
      // Après plusieurs échecs, on vérifie si la session n'a pas tout simplement expiré.
      if (s === 'off' && gw.failures === 3) this.api.me().catch(() => {})
    })
    // Session révoquée (mot de passe changé ailleurs, « déconnexion partout ») : retour à l'accueil.
    gw.onRevoked = () => { if (this.gw === gw) this.revoked() }
    this.gw = gw
    gw.connect()
  }

  /** Recharge tout depuis le serveur. `afterCut` : on vide les caches pour ne rien rater. */
  private async reload(afterCut = false) {
    try {
      const [users, convs, friends, guilds, vs] = await Promise.all([this.api.users(), this.api.conversations(), this.api.friends(), this.api.guilds(), this.api.voiceStates().catch(() => [] as VoiceState[])])
      this.voiceStates = Object.fromEntries(vs.map((v) => [v.room_id, v]))
      // Après une coupure, le serveur a pu m'enlever de l'appel : je m'y remets, sans refaire sonner
      // les autres (ceux qui avaient refusé ne sont pas rappelés). Appel disparu entre-temps : on raccroche.
      const room = this.callConv
      if (this.inCall && room && this.me && !this.voiceStates[room]?.user_ids.includes(this.me.id)) {
        this.api.voiceJoin(room, false).catch((x) => {
          if (x instanceof ApiError && (x.status === 403 || x.status === 404) && this.callConv === room) { this.toast('Cet appel n\'existe plus'); this.endCall() }
        })
      }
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
        if (a && this.attending) this.markRead(a)
      }
      // Quelqu'un a décroché pendant la coupure.
      const out = this.outgoing
      if (out && this.inRoom(out.room).some((u) => u !== this.me?.id)) this.stopOutgoing()
    } catch { /* on réessaiera à la prochaine reconnexion */ }
  }

  private expired() {
    this.forget()
    this.notice = 'Ta session a expiré. Reconnecte-toi.'
  }
  private revoked() {
    this.forget()
    this.notice = 'Tu as été déconnecté (mot de passe changé ou déconnexion de tous les appareils). Reconnecte-toi.'
  }

  forget() {
    this.gw?.close()
    this.gw = null
    this.helloSeen = false
    for (const t of Object.values(this.readT)) clearTimeout(t)
    this.readT = {}
    this.readMark = {}
    this.recent = []
    this.live.clear()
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
    this.touchCache(id)
    if (!this.msgs[id]) {
      // En cas d'erreur, on ne met rien en cache : on réessaiera à la prochaine ouverture.
      try { this.msgs[id] = await this.api.messages(id) } catch { /* réessai plus tard */ }
    }
    if (this.screen === 'dis' && this.attending) this.markRead(id)
  }

  /**
   * Marque une discussion comme lue, ici ET sur le serveur (sinon les messages lus en direct
   * revenaient en non-lus au redémarrage et sur les autres appareils). Regroupé sur 1 s par discussion,
   * et rien n'est envoyé si aucun nouveau message n'est arrivé depuis le dernier accusé.
   */
  markRead(id: string) {
    const c = this.convs.find((x) => x.id === id) ?? this.channelOf(id)
    const had = !!c?.unread
    if (c && c.unread) c.unread = 0
    const last = this.msgs[id]?.at(-1)?.id ?? this.convs.find((x) => x.id === id)?.last_message?.id
    if (!had && (!last || this.readMark[id] === last)) return
    clearTimeout(this.readT[id])
    this.readT[id] = setTimeout(() => {
      delete this.readT[id]
      if (last) this.readMark[id] = last
      this.api.markRead(id).catch(() => { delete this.readMark[id] })
    }, 1000)
  }

  /**
   * Garde la mémoire raisonnable sur une app ouverte des jours : les discussions plus regardées
   * gardent leurs 60 derniers messages (le reste se recharge en remontant), et au-delà de 25
   * discussions en cache, on oublie les plus anciennes.
   */
  private touchCache(id: string) {
    this.recent = [...this.recent.filter((x) => x !== id), id]
    const keep = new Set([this.conv, this.currentChannel?.conversation_id, this.callConv, id].filter(Boolean))
    for (const k of Object.keys(this.msgs)) {
      const list = this.msgs[k]
      if (!keep.has(k) && list.length > 150) list.splice(0, list.length - 60)
    }
    while (this.recent.length > 25) {
      const old = this.recent.shift()!
      if (!keep.has(old)) delete this.msgs[old]
    }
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
    if (this.ring?.conv === id) this.dismissRing()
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
    // Seuls les messages récents sont animés : inutile de garder la trace des vieux.
    if (this.live.size > 400) { const it = this.live.values(); for (let i = 0; i < 200; i++) this.live.delete(it.next().value!) }
    const fromMe = mine || m.author_id === this.me?.id
    const watching = this.activeConv === m.conversation_id && this.attending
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
    if (this.prefs.notifs && !this.attending) notify(title, body.slice(0, 140))
  }

  private onEvent(e: ServerEvent) {
    switch (e.type) {
      case 'hello':
        this.me = e.user
        this.online = Object.fromEntries(e.online.map((id) => [id, true]))
        // Chaque nouvelle connexion après la première = il y a eu une coupure (même « silencieuse ») :
        // on recharge pour récupérer ce qui est arrivé entre-temps.
        if (this.helloSeen) this.reload(true)
        this.helloSeen = true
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
        // Exclu, banni, ou serveur supprimé : si j'étais dans un de ses salons vocaux, je raccroche.
        if (this.inCall && this.guilds.find((g) => g.id === e.guild_id)?.channels.some((c) => c.id === this.callConv)) {
          this.toast('Tu n\'es plus dans ce serveur : appel terminé')
          this.endCall(true)
        }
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
        // On arrête de sonner si celui qui appelait a raccroché, ou si j'ai décroché sur un autre appareil.
        if (this.ring?.conv === e.room_id && (!e.user_ids.length || (this.me && e.user_ids.includes(this.me.id)))) this.dismissRing()
        // J'appelais : quelqu'un a décroché.
        if (this.outgoing?.room === e.room_id && e.user_ids.some((u) => u !== this.me?.id)) this.stopOutgoing()
        break
      }
      case 'voice_ended': {
        // Le serveur m'a sorti d'un appel (salon supprimé, exclu, rejoint un autre appel…).
        // « replaced » pendant que CET appareil rejoint un autre appel : c'est nous qui changeons d'appel.
        if (e.reason === 'replaced' && this.joining) break
        if (this.callConv === e.room_id && this.inCall) {
          this.endCall()
          this.toast(VOICE_ENDED[e.reason] ?? 'Appel terminé')
        }
        if (this.ring?.conv === e.room_id) this.dismissRing()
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
    // Mon salon vocal a disparu (supprimé, serveur quitté) : pas d'appel fantôme.
    const room = this.callConv
    if (this.inCall && room && !this.joining && !this.convs.some((c) => c.id === room) && !list.some((x) => x.channels.some((c) => c.id === room))) {
      this.toast('Le salon vocal a été supprimé')
      this.endCall(true)
    }
  }
  async loadGuilds() {
    try { this.setGuilds(await this.api.guilds()); this.users = await this.api.users() } catch { /* réessai à la reconnexion */ }
  }
  private async openConvData(id: string) {
    this.touchCache(id)
    if (!this.msgs[id]) { try { this.msgs[id] = await this.api.messages(id) } catch { /* plus tard */ } }
    if (this.activeConv === id && this.attending) this.markRead(id)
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
    if (this.inCall && this.guilds.find((g) => g.id === id)?.channels.some((c) => c.id === this.callConv)) this.endCall(true)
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

  /**
   * Rejoint (ou lance) un appel. `ring` : fait sonner les autres si l'appel était vide
   * (false quand on se remet dans un appel après une coupure).
   */
  async joinCall(room = this.conv, ring = true) {
    if (!room || this.joining) return
    if (this.inCall && this.callConv === room) return
    this.joining = room
    this.dismissRing()
    const seq = ++this.joinSeq
    // J'appelle une discussion où personne n'est : « Appel en cours… » et tonalité jusqu'à ce qu'on décroche.
    const calling = this.convs.some((c) => c.id === room) && !this.inRoom(room).some((u) => u !== this.me?.id)
    let cut = false
    try {
      // Le moteur d'appel est chargé à la demande (la 1re fois) avant de prévenir le serveur.
      await voice.load()
      if (seq !== this.joinSeq) return
      if (this.inCall) { cut = true; this.stopOutgoing(); await voice.disconnect() }
      const t = await this.api.voiceJoin(room, ring)
      // Raccroché pendant la demande : le serveur vient de nous compter dans l'appel, on le détrompe.
      if (seq !== this.joinSeq) { this.api.voiceLeave().catch(() => {}); return }
      this.callConv = room
      this.inCall = true
      this.pttHeld = false
      if (this.deaf) { this.deaf = false; this.mic = this.micBeforeDeaf }
      await voice.connect(t, {
        mic: this.mic, noise: this.prefs.noise, echo: this.prefs.echo, volume: this.prefs.outVol / 100,
        micDevice: devices.pick('in', this.prefs.micDevice), outDevice: canPickOutput ? devices.pick('out', this.prefs.outDevice) : '',
        gate: this.prefs.gate, gateDb: this.prefs.gateDb, ptt: this.prefs.ptt,
      })
      // Raccroché pendant la connexion.
      if (seq !== this.joinSeq) { voice.disconnect(); return }
      // Micro refusé ou introuvable : on rejoint quand même, micro coupé, avec le bandeau pour réessayer.
      if (this.mic && voice.micIssue) { this.mic = false; this.toast(voice.micIssue.text) }
      if (this.prefs.sounds) ding(0.08)
      if (calling && !this.inRoom(room).some((u) => u !== this.me?.id)) this.startOutgoing(room)
    } catch (x) {
      if (seq !== this.joinSeq) return
      this.toast((x as Error).message || 'Impossible de rejoindre l\'appel')
      // L'ancien appel a été coupé pour rejoindre celui-ci, ou le nouveau a échoué en route :
      // on ne reste jamais dans un appel muet qui n'existe plus que dans l'interface.
      if (this.inCall && (cut || this.callConv === room)) this.endCall(true)
    } finally { if (this.joining === room) this.joining = null }
  }
  leaveCall() { if (this.inCall) this.endCall(true) }
  private endCall(tellServer = false) {
    const was = this.inCall
    this.joinSeq++
    this.inCall = false
    this.callConv = null
    this.pttHeld = false
    this.stopOutgoing()
    voice.disconnect()
    voice.micIssue = null
    if (tellServer && was) this.api.voiceLeave().catch(() => {})
  }

  private startOutgoing(room: string) {
    this.stopOutgoing()
    this.outgoing = { room, state: 'ringing' }
    if (this.prefs.sounds) this.stopBack = ringback()
    // Comme la sonnerie d'en face : 30 s. Ensuite on reste dans l'appel (on peut attendre), sans tonalité.
    this.outTimer = setTimeout(() => {
      this.stopBack?.(); this.stopBack = null
      if (this.outgoing?.room === room) this.outgoing = { room, state: 'missed' }
    }, 30000)
  }
  private stopOutgoing() {
    clearTimeout(this.outTimer)
    this.stopBack?.()
    this.stopBack = null
    this.outgoing = null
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
  /** Casque : couper le son coupe aussi le micro ; le remettre rend au micro l'état d'avant (comme Discord). */
  toggleDeaf() {
    if (!this.deaf) { this.micBeforeDeaf = this.mic; this.deaf = true; this.mic = false }
    else { this.deaf = false; this.mic = this.micBeforeDeaf }
    voice.setVolume(this.deaf ? 0 : this.prefs.outVol / 100)
    if (this.inCall) voice.setMic(this.mic).then((ok) => { if (!ok && this.mic) { this.mic = false; this.toast(voice.micError) } })
  }
  /** Volume général de ce qu'on entend (Paramètres), appliqué tout de suite en appel. */
  setOutVol(v: number) {
    this.prefs.outVol = v
    if (!this.deaf) voice.setVolume(v / 100)
  }
  /** Volume d'une personne pour moi seul. */
  userVolume(id: string): UserVol { const u = this.userVol[id]; return { v: u?.v ?? 1, m: !!u?.m } }
  setUserVolume(id: string, v: number, muted?: boolean) {
    const m = muted ?? this.userVolume(id).m
    const next = { v: Math.round(Math.max(0, Math.min(MAX_USER_VOL, v)) * 100) / 100, m }
    if (next.v === 1 && !next.m) delete this.userVol[id]
    else this.userVol[id] = next
    voice.setUserVolume(id, m ? 0 : next.v)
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
    // Déjà dans l'appel sur un autre appareil : rien ne sonne ici.
    if (this.me && this.inRoom(conv).includes(this.me.id)) return
    this.dismissRing()
    this.ring = { conv, from }
    if (this.prefs.sounds) this.stopRing = ringtone()
    const who = this.user(from)?.display_name ?? 'Quelqu\'un'
    if (!this.attending && this.prefs.notifs) notify(`${who} t'appelle`, this.callName(conv))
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

  /** Ouvre la discussion privée avec quelqu'un (la crée si besoin). Pas ami : on va sur Contacts. */
  async openDm(userId: string) {
    const c = this.convs.find((x) => !x.is_group && x.members.some((m) => m.id === userId))
    if (c) { this.go('dis'); await this.openConv(c.id); return }
    try { await this.startConversation([userId]) } catch (x) { this.go('con'); this.toast((x as Error).message) }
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

  // ---------- médias (lot 2)
  /** Adresse du serveur (pour les /files/… relatifs). */
  get mediaBase() { return this.api.base }
  upload(file: Blob, name: string, o?: Parameters<Api['upload']>[2]) { return this.api.upload(file, name, o) }
  /** Envoie texte + pièces jointes ensemble. */
  async sendWithFiles(text: string, conv: string, replyTo: string | null | undefined, ids: string[]) {
    const m = await this.api.sendMedia(conv, text, replyTo, ids)
    this.addMessage(m, true)
  }
  unfurl(url: string) { return this.api.unfurl(url) }
  gifs(q = '') { return this.api.gifs(q) }
  proxied(url: string) { return this.api.proxied(url) }
}

export const app = new Store()
