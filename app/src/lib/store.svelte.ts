// État global de l'app (runes Svelte 5). Ce qui vient du serveur + les réglages locaux.
import { Api, ApiError, Gateway, normalizeServer, type Channel, type ChannelPatch, type Conversation, type Friends, type Guild, type GuildEmoji, type GuildPatch, type Member, type MemberPatch, type Message, type RolePatch, type ServerEvent, type User, type VoiceState, type CallLog } from './api'
import { P, canC, chanPerms, has, timedOut, topColor } from './perms'
import { THEMES, toCode, DEFAULT_GRAD, type Theme, type Grad } from './theme'
import { STATUS, type PresenceStatus, type ShownStatus, type CustomStatus, type Profile, type ProfilePatch } from './profile'
import { load, loadRaw, save, PAL, blip, comboMatch } from './util'
import { ding, notify, askPermission, ringtone, ringback } from './notify'
// Léger : l'état des appels. Le moteur LiveKit, lui, n'est chargé qu'au premier appel.
import { voice, MAX_USER_VOL, type Quality } from './voice.svelte'
import { devices, canPickOutput } from './devices.svelte'
import { mentions } from './rich'
import { invoke } from '@tauri-apps/api/core'
import { desktop, setCloseToTray, setGlobalPtt, onGlobalPtt, onWindowFocus, showUnread, hideShareBar } from './desktop'

export type Screen = 'dis' | 'con' | 'com' | 'ami' | 'pro' | 'set'
export type Status = PresenceStatus
/** Bruit du micro : RNNoise (WASM), celui du navigateur, ou rien. */
export type NoiseMode = 'rnnoise' | 'browser' | 'off'
/** Catégories de Paramètres. */
export type SetTab = 'profil' | 'apparence' | 'anim' | 'chat' | 'voix' | 'notifs' | 'keys' | 'prive' | 'a11y' | 'avance' | 'about'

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
  micDevice: '', outDevice: '', gate: false, gateDb: -50, shareQ: 'smooth' as Quality, sharePreview: false, hideShareBar: true,
  // ---- lot 2 : version des réglages (migrations), voix
  prefsV: 0, noiseMode: (touch ? 'browser' : 'rnnoise') as NoiseMode, agc: true, inVol: 100, callSounds: true,
  // Apparence
  fontSize: 14, density: 'cozy' as 'cozy' | 'compact', msgGap: 6, bubbles: true, sat: 100, glass: false,
  bgMode: 'plain' as 'plain' | 'gradient' | 'image', accentGrad: false, navGrad: false,
  // Fond en dégradé : voile sombre par-dessus (0–90 %) et opacité des panneaux (20–95 %).
  bgDim: 62, panelAlpha: 45,
  // Discussion (lus aussi par ChatPanel / MessageRow)
  group: true, embeds: true, gifAutoplay: true, bigEmoji: true, spoilers: 'click' as 'click' | 'show', sendTyping: true,
  // Notifications
  notifPreview: true, guildAll: false, ringSound: true, titleBadge: true, dndSched: false, dndFrom: '23:00', dndTo: '08:00',
  // Raccourcis
  muteKey: 'Ctrl+Maj+KeyM', deafKey: 'Ctrl+Maj+KeyD', searchKey: true,
  // Confidentialité (local pour l'instant)
  friendReq: 'all' as 'all' | 'friends' | 'none', showActivity: true,
  // Accessibilité
  reduceMotion: false, highContrast: false, dyslexia: false, underline: false, profileFx: true,
  // Avancé
  devMode: false,
  // Lot 5 : noms à côté des icônes de la barre du haut ; mode muet (id → fin en ms, -1 = toujours)
  // et discussions épinglées en haut de la liste (gardés sur cet appareil).
  navLabels: false, mutes: {} as Record<string, number>, pins: [] as string[],
}
export type Prefs = typeof DEFAULT_PREFS

export const DEFAULT_LOOK = {
  themeName: 'Nuit', theme: THEMES.Nuit as Theme, code: toCode(THEMES.Nuit),
  bz: [0.2, 0.8, 0.2, 1], spd: 1, preset: 'fiscord',
  banner: 0, deco: 'neon', effect: 'spark', bio: '',
  // lot 2 : dégradés de l'app (fond, accent, barre du haut)
  bgGrad: DEFAULT_GRAD as Grad, accentG: DEFAULT_GRAD as Grad, navG: DEFAULT_GRAD as Grad,
}

export interface Folder { id: string; name: string; color: string; open: boolean; m: string[] }
/** Copie locale de la dernière session (affichage instantané au lancement). */
const SNAP = 'fiscord.snap'
const SNAP_V = 1
interface Snap { v: number; server: string; me: User; users: User[]; convs: Conversation[]; friends: Friends; guilds: Guild[]; msgs: Record<string, Message[]> }
/** Volume d'une personne pour moi seul : v (1 = 100 %), m = coupée pour moi. */
export interface UserVol { v: number; m: boolean }

/** Pourquoi le serveur m'a sorti d'un appel (événement `voice_ended`). */
const VOICE_ENDED: Record<string, string> = {
  deleted: 'Le salon vocal a été supprimé',
  kicked: 'Tu as été retiré de l\'appel',
  left: 'Appel terminé : tu as quitté le groupe ou le serveur',
  replaced: 'Appel quitté : tu en as rejoint un autre',
  moderated: 'Un modérateur t\'a sorti du salon vocal',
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
  /** Coupure qui dure (plus de 2 s) : c'est seulement là qu'on affiche « Reconnexion… », sans clignoter. */
  cut = $state(false)
  private cutT: ReturnType<typeof setTimeout> | undefined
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
  /** Membres des serveurs déjà ouverts (surnoms, rôles, couleurs) : par serveur. */
  guildMembers = $state<Record<string, Member[]>>({})
  /** Dernier envoi dans un salon en mode lent : pour le compte à rebours. */
  lastSent = $state<Record<string, number>>({})
  /** Paramètres du serveur ouverts en plein écran (id du serveur). */
  guildSettings = $state<string | null>(null)
  /** Salon dont on règle les paramètres. */
  chanSettings = $state<string | null>(null)
  private membersT: Record<string, ReturnType<typeof setTimeout>> = {}
  guild = $state<string | null>(localStorage.getItem('fiscord.guild'))
  chan = $state<string | null>(localStorage.getItem('fiscord.chan'))

  // --- interface
  screen = $state<Screen>('dis')
  conv = $state<string | null>(localStorage.getItem('fiscord.conv') || null)
  alt = $state(false)
  search = $state(false)
  /** Recherche limitée à une discussion ou un salon (bouton loupe de l'en-tête), sinon partout. */
  searchScope = $state<string | null>(null)
  /** Saut demandé vers un message (résultat de recherche) : la discussion le charge puis le montre. */
  jumpReq = $state<{ conv: string; id: string } | null>(null)
  prof = $state(false)
  status = $state<Status>(({ on: 'online', away: 'idle' } as Record<string, Status>)[localStorage.getItem('fiscord.status') ?? ''] ?? (localStorage.getItem('fiscord.status') as Status) ?? 'online')
  /** Statut perso (texte + emoji + expiration). */
  customStatus = $state<CustomStatus | null>(loadRaw('cstatus', null))
  /** Statut des autres (événements `presence`). */
  presence = $state<Record<string, { status?: PresenceStatus; custom_status?: CustomStatus | null }>>({})
  /** Profils complets déjà chargés (bannière, bio, déco…). */
  profiles = $state<Record<string, Profile>>({})
  /** Le serveur ne connaît pas encore les profils (404) : on n'insiste pas. */
  profilesOff = $state(false)
  /** Mon profil gardé sur cet appareil (serveur pas encore à jour). */
  myLocal = $state<Partial<Profile>>({})
  /** Carte de profil ouverte (et l'élément cliqué, pour la placer). */
  card = $state<{ id: string; rect: { x: number; y: number; w: number; h: number } | null } | null>(null)
  /** Catégorie ouverte dans Paramètres. */
  setTab = $state<SetTab>('profil')
  /** Horloge (30 s) pour les statuts perso qui expirent et le « Ne pas déranger » programmé. */
  now = $state(Date.now())
  /** Image de fond de l'app (data: URL, gardée à part : trop grosse pour `look`). */
  bgImg = $state(localStorage.getItem('fiscord.bgimg') || '')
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
  /** Derniers appels (null = pas encore chargés). */
  calls = $state<CallLog[] | null>(null)
  /** Date du dernier passage sur l'écran Appels : les appels manqués plus récents font un badge. */
  callsSeen = $state(0)
  private callsT: ReturnType<typeof setTimeout> | undefined
  /** Onglet de l'écran Amis (gardé entre deux visites). */
  friendTab = $state<'online' | 'all' | 'pending' | 'blocked' | 'add'>((localStorage.getItem('fiscord.ftab') as 'online') || 'online')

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
  /** Discussions affichées depuis le cache local : rafraîchies en arrière-plan à leur ouverture. */
  private stale = new Set<string>()
  /** Un chargement complet a réussi depuis le lancement. */
  private synced = false
  private reloadQ: Promise<boolean> | null = null
  private reloadAgain = false
  private snapT: ReturnType<typeof setInterval> | undefined

  constructor() {
    this.screen = this.prefs.startScreen as Screen
    // Les anciennes versions avaient coupé les animations à cause du réglage Windows : on les rallume une fois.
    if (this.prefs.animV < 2) { this.prefs.anim = true; this.prefs.animV = 2 }
    // Lot 2 : l'ancien interrupteur « Suppression du bruit » devient un mode.
    if (this.prefs.prefsV < 1) { if (!this.prefs.noise) this.prefs.noiseMode = 'off'; this.prefs.prefsV = 1 }
    voice.onDrop = (why) => {
      if (!this.inCall) return
      // Rejoint depuis un autre appareil (même compte) : c'est lui qui est dans l'appel maintenant.
      if (why === 'elsewhere') { this.toast('Appel repris sur un autre appareil'); this.endCall() }
      // Sorti par le serveur : `voice_ended` dit pourquoi.
      else if (why === 'removed') this.endCall()
      // Connexion perdue : on prévient le serveur, sinon les autres nous croient encore là.
      else { this.toast('Appel coupé (connexion perdue)'); this.endCall(true) }
    }
    voice.onModMute = (muted) => {
      if (muted) { this.mic = false; this.toast('Un modérateur t\'a coupé le micro') }
      else this.toast('Un modérateur a rétabli ton micro')
    }
    for (const [id, u] of Object.entries(this.userVol)) voice.setUserVolume(id, u.m ? 0 : u.v)
    // Micro / casque branché ou débranché : on suit (et on revient à l'appareil choisi quand il revient).
    devices.onChange(() => this.applyDevices())
    devices.start()
    this.api.onUnauthorized = () => this.expired()
    $effect.root(() => {
      $effect(() => save('prefs', this.prefs))
      $effect(() => { if (this.me) save('look.' + this.me.id, this.look) })
      $effect(() => { localStorage.setItem('fiscord.guild', this.guild ?? ''); localStorage.setItem('fiscord.chan', this.chan ?? ''); localStorage.setItem('fiscord.conv', this.conv ?? '') })
      // Couleurs du thème pour le squelette de démarrage (lu avant le code de l'app, voir public/boot.js).
      $effect(() => {
        const t = this.look.theme as Record<string, string>
        try { localStorage.setItem('fiscord.boot', JSON.stringify({ bg: t.bg, surface: t.surface, border: t.border, text: t.text, radius: this.prefs.radius + 'px' })) } catch { /* plein */ }
      })
      $effect(() => { if (this.me) save('folders.' + this.me.id, this.folders) })
      $effect(() => { if (this.me) save('favs.' + this.me.id, this.favs) })
      $effect(() => { if (this.me) save('callsSeen.' + this.me.id, this.callsSeen) })
      $effect(() => { localStorage.setItem('fiscord.status', this.status) })
      $effect(() => save('uvol', this.userVol))
      // Non-lus : titre « (3) Fiscord » et pastille sur l'icône de la barre des tâches.
      $effect(() => { showUnread(this.me && this.prefs.titleBadge ? this.totalUnread : 0) })
      $effect(() => save('cstatus', this.customStatus))
      $effect(() => { try { if (this.bgImg) localStorage.setItem('fiscord.bgimg', this.bgImg); else localStorage.removeItem('fiscord.bgimg') } catch { this.toast('Image trop lourde pour être gardée') } })
      // Sons d'arrivée / de départ dans l'appel.
      let n = 0
      $effect(() => {
        const k = voice.tiles.length
        if (this.inCall && this.prefs.callSounds && n > 0 && k !== n && voice.state === 'on') blip(k > n)
        n = k
      })
      // Appuyer pour parler : la voix ne part que touche tenue.
      $effect(() => voice.setTransmit(this.prefs.ptt, this.pttHeld))
      // Hors de Fiscord (en jeu), la touche est écoutée par le système ; dans Fiscord, par la page.
      $effect(() => { setGlobalPtt(desktop && this.inCall && this.prefs.ptt && !this.focused ? this.prefs.pttKey : null) })
      $effect(() => { const on = this.prefs.closeTray; setCloseToTray(on).then((ok) => (this.trayOk = ok)) })
    })
    if (typeof window !== 'undefined') {
      let hiddenAt = 0
      document.addEventListener('visibilitychange', () => {
        this.visible = !document.hidden
        // En arrière-plan : on garde une copie pour réafficher tout de suite au prochain lancement.
        if (!this.visible) { hiddenAt = Date.now(); this.saveSnap() }
        if (this.visible) { this.gw?.poke(Date.now() - hiddenAt); const a = this.activeConv; if (a && this.attending) this.markRead(a) }
        // Retour des réglages du micro : on réessaie tout seul.
        if (this.visible && this.micRetryOnReturn) { this.micRetryOnReturn = false; devices.refresh(); if (this.inCall && !this.mic) this.retryMic() }
      })
      window.addEventListener('online', () => this.gw?.poke(Infinity))
      window.addEventListener('pagehide', () => this.saveSnap())
      window.addEventListener('focus', () => this.setFocus(true))
      window.addEventListener('blur', () => this.setFocus(false))
      onWindowFocus((f) => this.setFocus(f))
      document.documentElement.classList.toggle('idle', !this.focused)
      // Appuyer pour parler dans Fiscord (la touche n'est pas bloquée : elle s'écrit aussi dans le chat).
      window.addEventListener('keydown', (e) => {
        if (e.code === this.prefs.pttKey && this.prefs.ptt && this.inCall && !e.repeat && !this.capturingKey) this.pttHeld = true
      }, true)
      window.addEventListener('keyup', (e) => { if (e.code === this.prefs.pttKey && this.pttHeld) this.pttHeld = false }, true)
      // Raccourcis : couper le micro / le son (pendant un appel).
      window.addEventListener('keydown', (e) => {
        if (this.capturingKey || !this.inCall) return
        if (comboMatch(e, this.prefs.muteKey)) { e.preventDefault(); this.toggleMic() }
        else if (comboMatch(e, this.prefs.deafKey)) { e.preventDefault(); this.toggleDeaf() }
      })
      setInterval(() => {
        this.now = Date.now()
        const cs = this.customStatus
        if (cs?.expires_at && Date.parse(cs.expires_at) <= this.now) this.customStatus = null
      }, 30000)
      onGlobalPtt((down) => { if (this.prefs.ptt && this.inCall) this.pttHeld = down })
      // Bouton retour Android / souris : revient à l'écran précédent au lieu de quitter.
      history.replaceState({ screen: this.screen }, '')
      window.addEventListener('popstate', (e) => {
        if (this.card) { this.card = null; history.pushState({ screen: this.screen }, ''); return }
        if (this.search || this.prof) { this.search = false; this.prof = false; history.pushState({ screen: this.screen }, ''); return }
        const s = (e.state?.screen as Screen) ?? 'dis'
        this.alt = s === 'ami' || s === 'set'
        if (s === 'con' && this.screen !== 'con') this.loadCalls()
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
  // Les discussions, salons et serveurs en sourdine ne comptent pas dans les pastilles.
  totalUnread = $derived(this.convs.reduce((n, c) => n + (this.isMuted(c.id) ? 0 : c.unread || 0), 0))
  guildUnread = $derived(this.guilds.some((g) => !this.isMuted(g.id) && g.channels.some((c) => c.unread > 0 && !this.isMuted(c.id))))

  // ---------- mode muet et épingles (gardés sur cet appareil)
  /** Fin de la sourdine (ms, -1 = jusqu'à nouvel ordre), ou null si pas en sourdine. `id` : discussion, salon ou serveur. */
  muteUntil(id: string | null | undefined): number | null {
    if (!id) return null
    const t = this.prefs.mutes?.[id]
    if (t === undefined || (t !== -1 && t <= this.now)) return null
    return t
  }
  isMuted(id: string | null | undefined) { return this.muteUntil(id) !== null }
  /** Une conversation est-elle en sourdine (elle-même, ou son salon, ou son serveur) ? */
  convMuted(convId: string): boolean {
    if (this.isMuted(convId)) return true
    const x = this.chanCtx(convId)
    return !!x && (this.isMuted(x.c.id) || this.isMuted(x.g.id))
  }
  /** Sourdine pour `minutes` (null = jusqu'à ce que je la retire). */
  mute(id: string, minutes: number | null) {
    this.prefs.mutes = { ...this.prefs.mutes, [id]: minutes === null ? -1 : Date.now() + minutes * 60000 }
  }
  unmute(id: string) {
    const m = { ...this.prefs.mutes }
    delete m[id]
    this.prefs.mutes = m
  }
  /** Texte court : « jusqu'à 18:30 », « jusqu'à nouvel ordre ». */
  muteLabel(id: string): string {
    const t = this.muteUntil(id)
    if (t === null) return ''
    if (t === -1) return "jusqu'à nouvel ordre"
    const d = new Date(t)
    const same = d.toDateString() === new Date(this.now).toDateString()
    return "jusqu'à " + (same ? '' : d.toLocaleDateString('fr-FR', { weekday: 'short' }) + ' ') + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  }
  isPinned(id: string) { return !!this.prefs.pins?.includes(id) }
  togglePin(id: string) {
    const p = this.prefs.pins ?? []
    this.prefs.pins = p.includes(id) ? p.filter((x) => x !== id) : [id, ...p]
  }
  /** Discussions : épinglées d'abord (dans l'ordre où je les ai épinglées), puis les plus récentes. */
  sortedConvs = $derived.by(() => {
    const pins = this.prefs.pins ?? []
    if (!pins.length) return this.convs
    const byId = new Map(this.convs.map((c) => [c.id, c]))
    const top = pins.map((id) => byId.get(id)).filter((c): c is Conversation => !!c)
    return [...top, ...this.convs.filter((c) => !pins.includes(c.id))]
  })
  private channelOf(convId: string): Channel | undefined {
    for (const g of this.guilds) for (const c of g.channels) if (c.conversation_id === convId) return c
  }
  /** Le salon et son serveur derrière une conversation (rien pour une discussion privée). */
  chanCtx(convId: string | null | undefined): { g: Guild; c: Channel } | null {
    if (!convId) return null
    for (const g of this.guilds) for (const c of g.channels) if (c.conversation_id === convId) return { g, c }
    return null
  }
  /** Ce que je peux faire dans une conversation (discussion privée : tout, sauf gérer les messages des autres). */
  convCan(convId: string | null | undefined, bit: number): boolean {
    const x = this.chanCtx(convId)
    if (!x) return bit !== P.MANAGE_MESSAGES
    if (bit !== P.VIEW && timedOut(x.g.timeout_until, this.now) && !has(chanPerms(x.g, x.c), P.ADMIN)) return false
    return canC(x.g, x.c, bit)
  }
  blockedIds = $derived(new Set((this.friends.blocked ?? []).map((u) => u.id)))
  memberOf(gid: string, uid: string): Member | undefined { return this.guildMembers[gid]?.find((m) => m.user.id === uid) }
  /** Nom affiché dans un serveur : surnom, sinon nom. */
  nameIn(gid: string | null | undefined, uid: string): string {
    const m = gid ? this.memberOf(gid, uid) : undefined
    return m?.nick || m?.user.display_name || this.user(uid)?.display_name || '…'
  }
  /** Couleur du plus haut rôle coloré. */
  colorIn(gid: string | null | undefined, uid: string): string | null {
    if (!gid) return null
    const g = this.guilds.find((x) => x.id === gid)
    return topColor(g, this.memberOf(gid, uid)?.roles)
  }
  /** Tous les emojis de mes serveurs, par id (pour les afficher n'importe où). */
  emojiById = $derived.by(() => {
    const m: Record<string, GuildEmoji> = {}
    for (const g of this.guilds) for (const e of g.emojis ?? []) m[e.id] = e
    return m
  })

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

  /**
   * Affichage instantané au lancement (comme Discord) : on remet la dernière session enregistrée sur
   * l'appareil (discussions, amis, serveurs, derniers messages), puis tout se rafraîchit en arrière-plan.
   * Renvoie false s'il n'y a rien d'utilisable (1er lancement, autre serveur, autre version).
   */
  hydrate(): boolean {
    if (!this.token || this.me) return !!this.me
    try {
      const s = JSON.parse(localStorage.getItem(SNAP) ?? 'null') as Snap | null
      if (!s || s.v !== SNAP_V || s.server !== this.server || !s.me?.id) return false
      this.useLocal(s.me)
      this.users = s.users ?? []
      this.convs = s.convs ?? []
      this.friends = s.friends ?? { friends: [], incoming: [], outgoing: [] }
      this.setGuilds(s.guilds ?? [])
      this.msgs = s.msgs ?? {}
      for (const id of Object.keys(this.msgs)) this.stale.add(id)
      if (this.conv && !this.convs.some((c) => c.id === this.conv)) this.conv = this.convs[0]?.id ?? null
      return true
    } catch { return false }
  }

  /** Copie locale de la session (au passage en arrière-plan, à la fermeture et toutes les 30 s). */
  saveSnap() {
    if (!this.me || !this.token || !this.synced) return
    const ids = [...new Set([this.conv, this.currentChannel?.conversation_id, ...[...this.recent].reverse()].filter(Boolean) as string[])].slice(0, 8)
    const msgs: Record<string, Message[]> = {}
    for (const id of ids) { const l = this.msgs[id]; if (l?.length) msgs[id] = l.slice(-40) }
    const base = { v: SNAP_V, server: this.server, me: this.me, users: this.users, convs: this.convs, friends: this.friends, guilds: this.guilds }
    try {
      let txt = JSON.stringify({ ...base, msgs })
      if (txt.length > 1_500_000) txt = JSON.stringify({ ...base, msgs: {} })
      localStorage.setItem(SNAP, txt)
    } catch { /* stockage plein : tant pis, prochain lancement normal */ }
  }

  /** Reprend une session enregistrée. Lance une erreur si le serveur est injoignable (sauf si le cache a déjà tout affiché). */
  async resume() {
    if (!this.token) return
    if (this.me) {
      // Déjà affiché depuis le cache : le reste arrive en arrière-plan. Session expirée → retour à l'accueil (onUnauthorized).
      void this.start(this.me, true)
      this.api.me().then((me) => { if (this.me?.id === me.id) { this.me = me; this.adoptMe(me) } }).catch(() => {})
      return
    }
    const me = await this.api.me()
    await this.start(me)
  }

  private useLocal(me: User) {
    this.me = me
    this.folders = loadRaw('folders.' + me.id, [])
    this.favs = loadRaw('favs.' + me.id, {})
    this.callsSeen = loadRaw('callsSeen.' + me.id, 0)
    this.look = load('look.' + me.id, { ...DEFAULT_LOOK })
    this.adoptMe(me)
    this.myLocal = loadRaw('profile.' + me.id, null) ?? {}
  }

  private async start(me: User, cached = false) {
    if (!cached) this.useLocal(me)
    // Le temps réel d'abord (en parallèle du chargement) : ce qui arrive pendant ce temps n'est pas perdu.
    // Tout part en même temps (liste, amis, serveurs ET messages de la discussion ouverte) : un seul aller-retour.
    this.connectGateway()
    clearInterval(this.snapT)
    this.snapT = setInterval(() => { if (this.visible) this.saveSnap() }, 30000)
    // Avec le cache, on connaît déjà le salon ouvert : ses messages partent aussi dans ce même aller-retour.
    const first = [...new Set([this.conv, this.currentChannel?.conversation_id].filter(Boolean) as string[])]
    await Promise.all([this.reload(), ...first.map((id) => this.fetchMsgs(id))])
    this.loadCalls()
    if (!this.conv || !this.convs.some((c) => c.id === this.conv)) this.conv = this.convs[0]?.id ?? null
    // Pas d'attente ici : le chat affiche son squelette le temps que ses messages arrivent.
    if (this.conv) void this.openConv(this.conv)
    const chConv = this.currentChannel?.conversation_id
    if (chConv) void this.openConvData(chConv)
    this.saveSnap()
  }

  private connectGateway() {
    this.gw?.close()
    this.helloSeen = false
    const gw = new Gateway(() => this.api.wsUrl(), (e) => this.onEvent(e), (s) => {
      if (this.gw !== gw) return
      this.link = s
      // Les essais ratés redisent « off » : le minuteur n'est lancé qu'une fois par coupure.
      if (s === 'on') { clearTimeout(this.cutT); this.cutT = undefined; this.cut = false }
      else if (!this.cut && !this.cutT) this.cutT = setTimeout(() => { this.cutT = undefined; this.cut = this.link === 'off' }, 2000)
      // Après plusieurs échecs, on vérifie si la session n'a pas tout simplement expiré.
      if (s === 'off' && gw.failures === 3) this.api.me().catch(() => {})
    })
    // Session révoquée (mot de passe changé ailleurs, « déconnexion partout ») : retour à l'accueil.
    gw.onRevoked = () => { if (this.gw === gw) this.revoked() }
    this.gw = gw
    gw.connect()
  }

  /**
   * Recharge tout depuis le serveur. `afterCut` : après une coupure (ou au lancement depuis le cache),
   * les discussions ouvertes sont remises à jour tout de suite, les autres le seront à leur ouverture.
   * Un seul chargement à la fois ; une demande pendant un chargement en relance un juste après.
   */
  private reload(afterCut = false): Promise<boolean> {
    if (this.reloadQ) { this.reloadAgain = true; return this.reloadQ }
    const run = async () => {
      let ok = await this.reloadOnce(afterCut)
      while (this.reloadAgain) { this.reloadAgain = false; ok = await this.reloadOnce(true) }
      return ok
    }
    this.reloadQ = run().finally(() => (this.reloadQ = null))
    return this.reloadQ
  }
  private async reloadOnce(afterCut: boolean): Promise<boolean> {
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
      this.synced = true
      if (afterCut) {
        const keep = [this.conv, this.currentChannel?.conversation_id].filter(Boolean) as string[]
        // Les autres gardent leurs messages (affichés tout de suite) et se mettent à jour à leur ouverture.
        for (const id of Object.keys(this.msgs)) if (!keep.includes(id)) this.stale.add(id)
        await Promise.all(keep.map((id) => this.fetchMsgs(id)))
        const a = this.activeConv
        if (a && this.attending) this.markRead(a)
      }
      // Quelqu'un a décroché pendant la coupure.
      const out = this.outgoing
      if (out && this.inRoom(out.room).some((u) => u !== this.me?.id)) this.stopOutgoing()
      return true
    } catch { return false /* on réessaiera à la prochaine reconnexion */ }
  }

  /** Derniers messages d'une discussion, fusionnés avec ce qu'on a déjà (sans rien perdre ni doubler). */
  private async fetchMsgs(id: string) {
    try {
      const fresh = await this.api.messages(id)
      this.stale.delete(id)
      const list = this.msgs[id]
      // Rien en cache, ou un trou entre le cache et la page reçue (longue absence) : on repart de la page reçue.
      if (!list?.length || (fresh.length >= 50 && fresh[0].created_at > list[list.length - 1].created_at)) { this.msgs[id] = fresh; return }
      // Chat riche : ce qui a été modifié ou supprimé entre-temps est remis à jour.
      const ids = new Set(fresh.map((m) => m.id))
      const from = fresh[0]?.created_at
      for (let i = list.length - 1; i >= 0; i--) if (from && list[i].created_at >= from && !ids.has(list[i].id)) list.splice(i, 1)
      for (const m of fresh) if (!insertSorted(list, m)) list[list.findIndex((x) => x.id === m.id)] = m
    } catch { /* réessai à la prochaine ouverture */ }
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
    this.synced = false
    this.stale.clear()
    clearInterval(this.snapT)
    clearTimeout(this.cutT)
    this.cutT = undefined
    this.cut = false
    localStorage.removeItem(SNAP)
    for (const t of Object.values(this.readT)) clearTimeout(t)
    this.readT = {}
    this.readMark = {}
    this.recent = []
    this.live.clear()
    this.token = null
    this.me = null
    this.convs = []
    this.calls = null
    this.callsSeen = 0
    clearTimeout(this.callsT)
    this.msgs = {}
    this.users = []
    this.guilds = []
    this.guildMembers = {}
    this.lastSent = {}
    this.guildSettings = null
    this.chanSettings = null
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
  async block(id: string) { await this.api.block(id); await this.loadFriends() }
  async unblock(id: string) { await this.api.unblock(id); await this.loadFriends() }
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
    // Pas encore là : on attend (squelette). En cache mais peut-être pas à jour : affiché tout de suite, rafraîchi derrière.
    if (!this.msgs[id]) await this.fetchMsgs(id)
    else if (this.stale.has(id)) void this.fetchMsgs(id)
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
    this.lastSent[conv] = Date.now()
  }
  /** Secondes à attendre avant de pouvoir réécrire (mode lent), 0 sinon. */
  slowLeft(convId: string | null | undefined): number {
    const x = this.chanCtx(convId)
    const secs = x?.c.slowmode_secs ?? 0
    if (!x || !secs || has(chanPerms(x.g, x.c), P.MANAGE_MESSAGES) || has(chanPerms(x.g, x.c), P.MANAGE_CHANNELS)) return 0
    const last = this.lastSent[convId!] ?? 0
    return Math.max(0, Math.ceil((last + secs * 1000 - this.now) / 1000))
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
  mentionsMe(text: string, convId?: string) {
    if (mentions(text, this.me?.username)) return true
    const x = this.chanCtx(convId)
    if (!x || !text.includes('@')) return false
    if (/(^|\s)@(everyone|here)\b/i.test(text)) return true
    const mine = new Set(x.g.my_roles ?? [])
    return (x.g.roles ?? []).some((r) => mine.has(r.id) && new RegExp(`(^|\\s)@${r.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'i').test(text))
  }
  async pinMessage(m: Message, on: boolean) { this.putMessage(await this.api.pin(m.id, on)) }
  pins(conv: string) { return this.api.pins(conv) }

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
    if (!this.prefs.sendTyping) return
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
        // En sourdine : seule une mention directe (@monpseudo) sonne encore.
        const loud = this.convMuted(m.conversation_id) ? mentions(m.content, this.me?.username) : this.prefs.guildAll || this.mentionsMe(m.content, m.conversation_id)
        if (loud) this.ping(`${this.user(m.author_id)?.display_name ?? 'Quelqu\'un'} · #${ch.name}`, m.content)
      }
      return
    }
    const c = this.convs[i]
    const updated = { ...c, last_message: m, unread: fromMe || watching ? c.unread : (c.unread || 0) + 1 }
    this.convs = [updated, ...this.convs.filter((_, j) => j !== i)]
    if (!fromMe) {
      if (watching) this.markRead(m.conversation_id)
      else if (!this.isMuted(m.conversation_id)) this.signal(updated, m)
    }
  }

  private signal(c: Conversation, m: Message) {
    const who = this.user(m.author_id)?.display_name ?? 'Quelqu\'un'
    this.ping(c.is_group ? `${who} · ${this.convName(c)}` : who, m.content)
  }

  /** Son + notification système (si l'app est en arrière-plan). */
  private ping(title: string, body: string) {
    if (this.quiet) return
    if (this.prefs.sounds) ding()
    if (this.prefs.notifs && !this.attending) notify(title, this.prefs.notifPreview ? body.slice(0, 140) : 'Nouveau message')
  }

  private onEvent(e: ServerEvent) {
    switch (e.type) {
      case 'hello':
        this.me = e.user
        this.online = Object.fromEntries(e.online.map((id) => [id, true]))
        // Chaque nouvelle connexion après la première = il y a eu une coupure (même « silencieuse ») :
        // on recharge pour récupérer ce qui est arrivé entre-temps.
        if (this.helloSeen) this.reload(true)
        // 1re connexion : si le chargement du démarrage a échoué (réseau absent au lancement), on le refait.
        else if (!this.synced && !this.reloadQ) this.reload(true)
        this.helloSeen = true
        break
      case 'presence': {
        const p = e as typeof e & { status?: PresenceStatus; custom_status?: CustomStatus | null }
        this.online = { ...this.online, [p.user_id]: p.online }
        if (p.status !== undefined || p.custom_status !== undefined) {
          const cur = this.presence[p.user_id] ?? {}
          this.presence[p.user_id] = { status: p.status ?? cur.status, custom_status: p.custom_status !== undefined ? p.custom_status : cur.custom_status }
        }
        break
      }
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
        if (this.guildMembers[e.guild_id]) this.loadMembers(e.guild_id, true)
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
        if (this.me?.id === u.id) { this.me = u; this.adoptMe(u) }
        if (this.profiles[u.id]) this.profiles[u.id] = { ...this.profiles[u.id], ...u }
        if (u.status !== undefined || u.custom_status !== undefined) this.presence[u.id] = { status: u.status, custom_status: u.custom_status }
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
        // Appel de discussion qui commence ou finit : l'historique a changé.
        if (e.kind === 'conv' && this.calls) this.loadCalls(true)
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

  // ---------- appels récents
  /** Charge les derniers appels (soon : regroupe les rafales d'événements). */
  loadCalls(soon = false) {
    clearTimeout(this.callsT)
    const run = async () => {
      try { this.calls = await this.api.calls() } catch { if (!this.calls) this.calls = [] }
    }
    if (soon) { this.callsT = setTimeout(run, 600); return Promise.resolve() }
    return run()
  }
  /** Appel manqué : quelqu'un d'autre a appelé, l'appel est fini et je n'y suis jamais entré. */
  isMissed(c: CallLog) { return !!c.ended_at && c.started_by !== this.me?.id && !c.participants.includes(this.me?.id ?? '') }
  missedN = $derived((this.calls ?? []).filter((c) => this.isMissed(c) && Date.parse(c.started_at) > this.callsSeen).length)
  /** Rappelle (ou rejoint) la discussion d'un appel passé. */
  async callBack(c: CallLog) {
    if (!this.convs.some((x) => x.id === c.conversation_id)) { this.toast('Cette discussion n\'existe plus'); return }
    // Comme un appel lancé depuis un contact : on ouvre la discussion pour voir l'appel.
    this.go('dis')
    void this.openConv(c.conversation_id)
    await this.joinCall(c.conversation_id)
  }

  // ---------- navigation
  go(s: Screen) {
    // Une seule place pour tous les réglages : « Profil » = Paramètres > Mon profil.
    if (s === 'pro') { this.setTab = 'profil'; s = 'set' }
    if (s !== this.screen) history.pushState({ screen: s }, '')
    // La barre affichée suit l'écran : Amis, Profil et Paramètres sont sur la 2e barre.
    this.alt = s === 'ami' || s === 'set'
    if (s === 'con' && this.screen !== 'con') this.loadCalls()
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
    if (!this.msgs[id]) await this.fetchMsgs(id)
    else if (this.stale.has(id)) void this.fetchMsgs(id)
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
  async createChannel(name: string, kind: 'text' | 'voice' | 'category', parent?: string | null) {
    if (!this.guild) return
    const c = await this.api.createChannel(this.guild, name, kind, parent)
    await this.loadGuilds()
    if (kind === 'text') this.pickChannel(c.id)
    return c
  }
  async editChannel(id: string, patch: ChannelPatch) { await this.api.editChannel(id, patch); await this.loadGuilds() }
  async deleteChannel(id: string) { await this.api.deleteChannel(id); await this.loadGuilds() }
  members(id: string) { return this.api.members(id) }
  /** Charge (ou recharge) les membres d'un serveur dans le cache. `soon` : regroupe les rafales d'événements. */
  loadMembers(gid: string, soon = false) {
    clearTimeout(this.membersT[gid])
    const run = () => this.api.members(gid).then((m) => { this.guildMembers[gid] = m }).catch(() => {})
    if (soon) this.membersT[gid] = setTimeout(run, 250)
    else return run()
  }
  async updateGuild(id: string, patch: GuildPatch) { this.upsertGuild(await this.api.updateGuild(id, patch)) }
  async updateMember(g: string, u: string, patch: MemberPatch) { await this.api.updateMember(g, u, patch); await this.loadMembers(g) }
  async disconnect(g: string, u: string) { await this.api.disconnect(g, u) }
  async orderChannels(g: string, items: { id: string; position: number; parent_id: string | null }[]) {
    // Tout de suite à l'écran, puis la vraie liste du serveur.
    const gi = this.guilds.find((x) => x.id === g)
    if (gi) for (const it of items) { const c = gi.channels.find((x) => x.id === it.id); if (c) { c.position = it.position; c.parent_id = it.parent_id } }
    try { await this.api.orderChannels(g, items) } finally { await this.loadGuilds() }
  }
  async putOverwrite(chan: string, target: string, kind: 'role' | 'member', allow: number, deny: number) { await this.api.putOverwrite(chan, target, kind, allow, deny); await this.loadGuilds() }
  async deleteOverwrite(chan: string, target: string) { await this.api.deleteOverwrite(chan, target); await this.loadGuilds() }
  auditLog(g: string) { return this.api.auditLog(g) }
  async createRole(g: string, patch: RolePatch & { name: string }) { const r = await this.api.createRole(g, patch); await this.loadGuilds(); return r }
  async updateRole(id: string, patch: RolePatch) { await this.api.updateRole(id, patch); await this.loadGuilds() }
  async deleteRole(id: string) { await this.api.deleteRole(id); await this.loadGuilds() }
  async orderRoles(g: string, ids: string[]) { await this.api.orderRoles(g, ids); await this.loadGuilds() }
  async createEmoji(g: string, name: string, file: File) {
    const up = await this.api.upload(file, file.name)
    await this.api.createEmoji(g, name, up.id)
    await this.loadGuilds()
  }
  async renameEmoji(id: string, name: string) { await this.api.renameEmoji(id, name); await this.loadGuilds() }
  async deleteEmoji(id: string) { await this.api.deleteEmoji(id); await this.loadGuilds() }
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
        mic: this.mic, noise: this.prefs.noiseMode, echo: this.prefs.echo, agc: this.prefs.agc, gain: this.prefs.inVol / 100, volume: this.prefs.outVol / 100,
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
    if (next && voice.modMuted) { this.toast('Un modérateur a coupé ton micro sur ce serveur'); return }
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
    return voice.share(on, q).then(() => { if (on && voice.sharing && this.prefs.hideShareBar) hideShareBar() }, (x) => this.toast((x as Error).message))
  }
  /** Regarder ou non le partage d'écran de quelqu'un (comme « Regarder le stream » sur Discord). */
  watchScreen(id: string, on: boolean) { voice.watch(id, on) }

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
    if (from === this.me?.id || (this.inCall && this.callConv === conv) || this.quiet) return
    // Déjà dans l'appel sur un autre appareil : rien ne sonne ici.
    if (this.me && this.inRoom(conv).includes(this.me.id)) return
    this.dismissRing()
    this.ring = { conv, from }
    if (this.prefs.sounds && this.prefs.ringSound) this.stopRing = ringtone()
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

  // ---------- lot 5 : recherche dans les messages, admin
  searchMessages(q: string, conv?: string | null) { return this.api.searchMessages(q, { conv: conv ?? undefined, limit: 25 }) }
  /** Ouvre la discussion ou le salon d'un message et le montre (en rechargeant l'historique si besoin). */
  async goToMessage(m: Message) {
    const x = this.chanCtx(m.conversation_id)
    this.jumpReq = { conv: m.conversation_id, id: m.id }
    if (x) {
      this.go('com')
      if (this.guild !== x.g.id) this.pickGuild(x.g.id)
      this.pickChannel(x.c.id)
    } else {
      this.go('dis')
      await this.openConv(m.conversation_id)
    }
  }
  /** Où est ce message : « Léa » (discussion) ou « #général · Les potes » (salon). */
  placeOf(convId: string): string {
    const x = this.chanCtx(convId)
    if (x) return `#${x.c.name} · ${x.g.name}`
    return this.convName(this.convs.find((c) => c.id === convId)) || 'Discussion'
  }
  adminMe() { return this.api.adminMe() }
  adminReset(username: string) { return this.api.adminReset(username) }

  /** Ouvre la discussion privée avec quelqu'un (la crée si besoin). Pas ami : on va sur Contacts. */
  async openDm(userId: string) {
    const c = this.convs.find((x) => !x.is_group && x.members.some((m) => m.id === userId))
    if (c) { this.go('dis'); await this.openConv(c.id); return }
    try { await this.startConversation([userId]) } catch (x) { this.go('ami'); this.toast((x as Error).message) }
  }

  // ---------- voix : traitement du micro (lot 2)
  /** Réduction de bruit, écho, gain auto, volume du micro : appliqués tout de suite en appel. */
  setVoiceProc(patch: Partial<Pick<Prefs, 'noiseMode' | 'echo' | 'agc' | 'inVol'>>) {
    Object.assign(this.prefs, patch)
    const p = this.prefs
    voice.setProcessing({ noise: p.noiseMode, echo: p.echo, agc: p.agc, gain: p.inVol / 100 })
  }

  // ---------- statut & profils (lot 2)
  /** Silence : « Ne pas déranger », ou dans la plage programmée. */
  get quiet(): boolean {
    if (this.status === 'dnd') return true
    if (!this.prefs.dndSched) return false
    const d = new Date(this.now), m = d.getHours() * 60 + d.getMinutes()
    const t = (s: string) => { const [h, mn] = s.split(':').map(Number); return (h || 0) * 60 + (mn || 0) }
    const a = t(this.prefs.dndFrom), b = t(this.prefs.dndTo)
    return a <= b ? m >= a && m < b : m >= a || m < b
  }
  /** Ce que les autres voient de quelqu'un (moi : mon vrai choix, « invisible » compris). */
  statusOf(id: string | undefined): ShownStatus {
    if (!id) return 'offline'
    if (id === this.me?.id) return this.link === 'on' ? this.status : 'offline'
    if (!this.online[id]) return 'offline'
    const s = this.presence[id]?.status ?? this.people[id]?.status ?? 'online'
    return s === 'invisible' ? 'offline' : s
  }
  statusColor(id: string | undefined) { return STATUS[this.statusOf(id)][0] }
  /** Statut perso encore valide. */
  customOf(id: string | undefined): CustomStatus | null {
    if (!id) return null
    const cs = id === this.me?.id ? this.customStatus : this.presence[id]?.custom_status !== undefined ? this.presence[id].custom_status : this.people[id]?.custom_status
    if (!cs || (!cs.text && !cs.emoji)) return null
    if (cs.expires_at && Date.parse(cs.expires_at) <= this.now) return null
    if (id !== this.me?.id && this.statusOf(id) === 'offline') return null
    return cs
  }
  /** Infos de profil reçues du serveur sur moi. */
  private adoptMe(u: User) {
    if (u.status) this.status = u.status
    if (u.custom_status !== undefined) this.customStatus = u.custom_status
  }
  setStatus(s: Status) {
    this.status = s
    this.api.updateProfile({ status: s }).catch(() => { /* ancien serveur : gardé ici */ })
  }
  setCustomStatus(cs: CustomStatus | null) {
    this.customStatus = cs && (cs.text.trim() || cs.emoji) ? { ...cs, text: cs.text.trim().slice(0, 128) } : null
    this.api.updateProfile({ custom_status: this.customStatus }).catch(() => {})
  }
  fileUrl(rel: string | null | undefined) { return this.api.fileUrl(rel) }
  /** Ouvre la carte de profil de quelqu'un, près de l'élément cliqué (bas de l'écran sur téléphone). */
  openProfile(userId: string, anchor?: Element | null) {
    // Re-clic sur ce qui vient de fermer la carte (clic « à côté ») : on la laisse fermée.
    if (this.lastClose.id === userId && Date.now() - this.lastClose.t < 350) return
    const r = anchor?.getBoundingClientRect()
    this.card = { id: userId, rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null }
    this.search = false; this.prof = false
    this.loadProfile(userId)
  }
  private lastClose = { id: '', t: 0 }
  closeProfile() { if (this.card) this.lastClose = { id: this.card.id, t: Date.now() }; this.card = null }
  private asked = new Set<string>()
  /** Profil complet de quelqu'un, chargé une fois (pour sa déco d'avatar par exemple). */
  wantProfile(id: string) {
    if (this.profilesOff || this.asked.has(id) || !this.me) return
    this.asked.add(id)
    this.loadProfile(id)
  }
  async loadProfile(id: string) {
    if (this.profilesOff) return
    try {
      const p = await this.api.profile(id)
      this.profiles[id] = p
      if (p.status !== undefined || p.custom_status !== undefined) this.presence[id] = { status: p.status ?? this.presence[id]?.status, custom_status: p.custom_status ?? null }
    } catch (x) {
      // Mon propre profil introuvable = le serveur ne connaît pas encore les profils.
      if (x instanceof ApiError && (x.status === 404 || x.status === 405) && id === this.me?.id) this.profilesOff = true
    }
  }
  /** Profil à afficher : celui du serveur, sinon le mien enregistré sur cet appareil. */
  profileOf(id: string): Profile | null {
    const u = this.people[id]
    const p = this.profiles[id]
    if (id === this.me?.id) {
      return { ...this.myLocal, ...(p ?? {}), ...(this.me as User) } as Profile
    }
    return p ? { ...p, ...(u ?? {}) } : u ? { ...u } : null
  }
  async saveProfile(patch: ProfilePatch): Promise<boolean> {
    const id = this.me?.id
    if (!id) return false
    try {
      const r = await this.api.updateProfile(patch)
      const next = r && typeof r === 'object' && 'id' in r ? r : { ...(this.profiles[id] ?? this.me), ...patch }
      this.profiles[id] = next as Profile
      if (r && 'id' in r) this.me = { ...this.me!, ...r }
      this.profilesOff = false
      this.myLocal = {}
      save('profile.' + id, null)
      return true
    } catch (x) {
      // Bannière avec arrêts / forme (champs en plus) refusée par un serveur strict : on renvoie sans.
      if (x instanceof ApiError && x.status === 400 && patch.banner?.kind === 'gradient' && (patch.banner.stops || patch.banner.shape)) {
        const { stops: _s, shape: _f, ...plain } = patch.banner
        return this.saveProfile({ ...patch, banner: plain })
      }
      if (x instanceof ApiError && (x.status === 404 || x.status === 405)) {
        // Serveur pas encore à jour : gardé sur cet appareil (visible par moi seul).
        this.myLocal = { ...this.myLocal, ...patch } as Partial<Profile>
        save('profile.' + id, this.myLocal)
        this.toast('Serveur pas encore à jour : profil gardé sur cet appareil')
        return true
      }
      throw x
    }
  }
  uploadImage(blob: Blob, name: string) { return this.api.upload(blob, name) }
  /** Ouvre Paramètres sur une catégorie. */
  openSettings(tab: SetTab) { this.setTab = tab; this.go('set') }

  // ---------- réglages : remise à zéro, export / import, cache (lot 2)
  resetSettings() {
    this.prefs = { ...DEFAULT_PREFS, prefsV: 1, animV: 2 }
    this.look = { ...DEFAULT_LOOK }
    this.bgImg = ''
  }
  exportSettings(): string { return JSON.stringify({ fiscord: 1, prefs: this.prefs, look: this.look }, null, 2) }
  importSettings(json: string) {
    const d = JSON.parse(json) as { fiscord?: number; prefs?: Partial<Prefs>; look?: Partial<typeof DEFAULT_LOOK> }
    if (!d || d.fiscord !== 1) throw new Error('Ce fichier ne vient pas de Fiscord')
    const keep = <T extends object>(base: T, inc: object | undefined) =>
      Object.fromEntries(Object.entries(base).map(([k, v]) => [k, inc && k in inc && typeof (inc as Record<string, unknown>)[k] === typeof v ? (inc as Record<string, unknown>)[k] : v])) as T
    this.prefs = keep(this.prefs, d.prefs)
    this.look = keep(this.look, d.look)
  }
  clearCache() {
    this.msgs = {}
    this.profiles = {}
    this.asked.clear()
    this.profilesOff = false
    this.recent = []
    this.reload(true)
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
    this.lastSent[conv] = Date.now()
  }
  unfurl(url: string) { return this.api.unfurl(url) }
  gifs(q = '') { return this.api.gifs(q) }
  proxied(url: string) { return this.api.proxied(url) }
}

export const app = new Store()
