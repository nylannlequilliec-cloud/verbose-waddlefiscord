// Appels vocaux et partage d'écran : ce que l'interface affiche (qui est là, qui parle, partage…).
// Le son et la vidéo vont directement de l'app au serveur LiveKit (pas par le serveur Fiscord).
// Le moteur LiveKit (./livekit, la plus grosse dépendance de l'app) n'est chargé qu'au premier
// appel : le démarrage de l'app reste léger.
import type { VoiceTicket } from './api'
import type { Engine } from './livekit'

export interface Tile {
  id: string
  me: boolean
  speaking: boolean
  muted: boolean
  /** Partage son écran en ce moment. */
  screen: boolean
  /** Je regarde son partage (jamais pour soi-même). */
  watched: boolean
  /** L'image du partage est arrivée (on peut l'afficher). */
  ready: boolean
}

export type Quality = 'smooth' | 'text' | 'source'
/**
 * Partage d'écran en H.264 (comme Discord) : encodé par la carte graphique sur PC (Media Foundation),
 * donc presque gratuit pour le processeur. L'AV1 d'avant était encodé « à la main » par le processeur.
 * - Fluide : garde les 60 i/s, baisse la définition si la connexion sature (jeux, vidéos).
 * - Net : garde la définition, baisse les i/s (texte, code, documents).
 */
export const QUALITY: Record<Quality, {
  name: string; label: string; w: number; h: number; fps: number; bitrate: number
  degradation: RTCDegradationPreference; hint: 'motion' | 'detail'
}> = {
  smooth: { name: 'Fluide', label: '1080p · 60 i/s', w: 1920, h: 1080, fps: 60, bitrate: 6_000_000, degradation: 'maintain-framerate', hint: 'motion' },
  text: { name: 'Net (texte)', label: '1080p · 30 i/s', w: 1920, h: 1080, fps: 30, bitrate: 4_000_000, degradation: 'maintain-resolution', hint: 'detail' },
  source: { name: 'Source', label: '1440p · 60 i/s', w: 2560, h: 1440, fps: 60, bitrate: 10_000_000, degradation: 'maintain-framerate', hint: 'motion' },
}

const android = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

/** Le partage d'écran n'existe pas dans la WebView Android (ni sur la plupart des téléphones). */
export const canShareScreen = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia
  && !/Android|iPhone|iPad/i.test(navigator.userAgent)

/**
 * Son des autres mixé par Web Audio : permet de monter le volume d'une personne au-delà de 100 %
 * (un <audio> plafonne à 100 %). Seulement là où Web Audio sait aussi choisir la sortie son (PC).
 */
export const boost = !android && typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
/** Volume maximum d'une personne (1 = 100 %). */
export const MAX_USER_VOL = boost ? 2 : 1

/** Problème de micro à montrer à l'utilisateur (avec de quoi le régler). */
export interface MicIssue {
  /** denied : refusé (WebView / Android) · system : bloqué par le système · busy : ne démarre pas · none : aucun micro */
  kind: 'denied' | 'system' | 'busy' | 'none' | 'other'
  text: string
}

/** Infos d'un flux vidéo (getStats) : codec, définition, images/s. */
export interface StreamInfo { codec: string; w: number; h: number; fps: number; kbps: number; hw?: boolean; limit?: string }

/** Traitement du micro : réduction de bruit (RNNoise / navigateur / rien), écho, gain auto, volume (1 = 100 %). */
export interface MicProc { noise: 'rnnoise' | 'browser' | 'off'; echo: boolean; agc: boolean; gain: number }

export interface ConnectOpts extends MicProc {
  mic: boolean; volume: number
  micDevice: string; outDevice: string; gate: boolean; gateDb: number
  /** Appuyer pour parler : true = la voix ne part que touche appuyée. */
  ptt: boolean
}

export class Voice {
  state = $state<'off' | 'connecting' | 'on' | 'reconnecting'>('off')
  tiles = $state<Tile[]>([])
  sharing = $state(false)
  /** Partages d'écran que je regarde (ids). */
  watching = $state<string[]>([])
  /** Qualité du partage en cours. */
  shareQ = $state<Quality>('smooth')
  /** Le navigateur bloque le son tant qu'on n'a pas touché l'écran. */
  needsClick = $state(false)
  /** Le micro n'a pas pu être ouvert (permission refusée, pas de micro…). */
  micIssue = $state<MicIssue | null>(null)
  /** Appareils réellement utilisés dans l'appel ('' = par défaut). */
  activeMic = $state('')
  activeOut = $state('')
  /** Réduction de bruit réellement active (« rnnoise » peut retomber sur « browser » si le WASM échoue). */
  noiseActive = $state<'rnnoise' | 'browser' | 'off' | ''>('')
  /** Erreur du traitement du micro (RNNoise indisponible…). */
  procError = $state('')
  /**
   * Appelé si la connexion LiveKit tombe définitivement (pas quand on raccroche soi-même) :
   * lost = réseau, elsewhere = rejoint depuis un autre appareil, removed = sorti par le serveur.
   */
  onDrop: ((why: 'lost' | 'elsewhere' | 'removed') => void) | null = null
  /** Micro coupé par un modérateur du serveur (on ne peut plus parler tant qu'il ne l'a pas rétabli). */
  modMuted = $state(false)
  /** Appelé quand un modérateur coupe ou rétablit mon micro. */
  onModMute: ((muted: boolean) => void) | null = null

  private eng: Engine | null = null
  private loading: Promise<Engine> | null = null
  /** Volume par personne (0 à MAX_USER_VOL, 0 = coupée pour moi), appliqué dès qu'on l'entend. */
  private userVol = new Map<string, number>()

  get micError() { return this.micIssue?.text ?? '' }
  /** Le moteur LiveKit est chargé (un appel a eu lieu). */
  get loaded() { return !!this.eng }

  /** Charge le moteur LiveKit, une seule fois. Peut être appelé en avance (survol de « Appeler »). */
  load(): Promise<Engine> {
    this.loading ??= import('./livekit').then((m) => {
      this.eng = new m.Engine(this)
      for (const [id, v] of this.userVol) this.eng.setUserVolume(id, v)
      return this.eng
    }).catch((e) => { this.loading = null; throw new Error('Impossible de charger les appels. Vérifie ta connexion. ' + ((e as Error).message || '')) })
    return this.loading
  }

  async connect(t: VoiceTicket, o: ConnectOpts) { await (await this.load()).connect(t, o) }
  async setMic(on: boolean): Promise<boolean> { return this.eng ? this.eng.setMic(on) : false }
  /** Change de micro ou de sortie son en plein appel. '' = appareil par défaut. */
  async switchDevice(kind: 'audioinput' | 'audiooutput', id: string) {
    if (kind === 'audioinput') this.activeMic = id
    else this.activeOut = id
    await this.eng?.switchDevice(kind, id)
  }
  /** Sensibilité du micro : automatique (gate = false) ou seuil manuel en dB. */
  setGate(on: boolean, db: number) { this.eng?.setGate(on, db) }
  /** Réduction de bruit, écho, gain auto, volume du micro, en plein appel. */
  setProcessing(o: MicProc) { this.eng?.setProcessing(o) }
  /** Volume de tout ce qu'on entend (0 = casque coupé). */
  setVolume(v: number) { this.eng?.setVolume(v) }
  /** Volume d'une personne pour moi seul (1 = normal, 0 = coupée). */
  setUserVolume(id: string, v: number) {
    this.userVol.set(id, v)
    this.eng?.setUserVolume(id, v)
  }
  /** Appuyer pour parler : `ptt` = mode actif, `held` = touche appuyée. */
  setTransmit(ptt: boolean, held: boolean) { this.eng?.setTransmit(ptt, held) }
  async share(on: boolean, q: Quality = 'smooth') { await this.eng?.share(on, q) }
  /** Regarder ou non le partage d'écran de `id` (rien n'est reçu tant qu'on ne regarde pas). */
  watch(id: string, on: boolean) { this.eng?.watch(id, on) }
  /** Image fixe de mon partage d'écran (aperçu). */
  async myScreenFrame(): Promise<ImageBitmap | null> { return this.eng ? this.eng.myScreenFrame() : null }
  /** Débloque le son (après un clic de l'utilisateur). */
  async unlock() { await this.eng?.unlock() }
  /** Accroche la vidéo du partage d'écran de `id` à un élément <video>. Renvoie de quoi la décrocher. */
  attachScreen(id: string, el: HTMLVideoElement): () => void { return this.eng?.attachScreen(id, el) ?? (() => {}) }
  /** Codec, définition et images/s du partage d'écran de `id` (le sien : ce qu'on envoie). */
  async screenStats(id: string): Promise<StreamInfo | null> { return this.eng ? this.eng.screenStats(id) : null }
  async disconnect() { await this.eng?.disconnect() }
}

export const voice = new Voice()
