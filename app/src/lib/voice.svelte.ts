// Appels vocaux et partage d'écran avec LiveKit.
// Le son et la vidéo vont directement de l'app au serveur LiveKit (pas par le serveur Fiscord).
// Ce module ne connaît que la « salle » LiveKit ; qui a le droit d'y entrer, c'est le serveur Fiscord
// qui le décide en donnant (ou pas) un ticket.
import {
  Room, RoomEvent, Track, ConnectionState, DisconnectReason, LocalAudioTrack, TrackEvent,
  type RemoteTrack, type RemoteParticipant, type Participant, type VideoCodec, type LocalTrackPublication,
} from 'livekit-client'
import type { VoiceTicket } from './api'
import { canPickOutput, micErrorText } from './devices.svelte'

export interface Tile {
  id: string
  me: boolean
  speaking: boolean
  muted: boolean
  /** Partage son écran en ce moment. */
  screen: boolean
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

/** Le partage d'écran n'existe pas dans la WebView Android (ni sur la plupart des téléphones). */
export const canShareScreen = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia
  && !/Android|iPhone|iPad/i.test(navigator.userAgent)

const CODEC: VideoCodec = 'h264'

/** Problème de micro à montrer à l'utilisateur (avec de quoi le régler). */
export interface MicIssue {
  /** denied : refusé (WebView / Android) · system : bloqué par le système · busy : ne démarre pas · none : aucun micro */
  kind: 'denied' | 'system' | 'busy' | 'none' | 'other'
  text: string
}

/** Infos d'un flux vidéo (getStats) : codec, définition, images/s. */
export interface StreamInfo { codec: string; w: number; h: number; fps: number; kbps: number; hw?: boolean; limit?: string }

export interface ConnectOpts {
  mic: boolean; noise: boolean; echo: boolean; volume: number
  micDevice: string; outDevice: string; gate: boolean; gateDb: number
}

/**
 * Porte de bruit (sensibilité manuelle) : quand le niveau du micro reste sous le seuil,
 * on envoie du silence (piste désactivée) sans « couper le micro » aux yeux des autres.
 * L'analyse tourne dans un AudioWorklet (public/gate-worklet.js), sur une copie de la piste.
 */
class MicGate {
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private src: MediaStreamAudioSourceNode | null = null
  private copy: MediaStreamTrack | null = null
  /** Piste micro analysée (change quand LiveKit redémarre le micro, ex. changement d'appareil). */
  private source: MediaStreamTrack | null = null
  private track: LocalAudioTrack | null = null
  private off: (() => void) | null = null
  db = -50

  async attach(track: LocalAudioTrack, db: number) {
    this.db = db
    if (this.track === track && this.source === track.mediaStreamTrack && this.copy?.readyState === 'live') { this.node?.port.postMessage({ db }); return }
    this.detach()
    this.track = track
    this.source = track.mediaStreamTrack
    const restarted = () => { if (this.track === track) this.attach(track, this.db) }
    track.on(TrackEvent.Restarted, restarted)
    this.off = () => track.off(TrackEvent.Restarted, restarted)
    try {
      this.ctx ??= new AudioContext()
      if (!this.node) {
        await this.ctx.audioWorklet.addModule('/gate-worklet.js')
        this.node = new AudioWorkletNode(this.ctx, 'fiscord-gate')
        this.node.connect(this.ctx.destination) // sortie muette, mais il faut être branché pour tourner
        this.node.port.onmessage = (e: MessageEvent<{ open: boolean }>) => {
          const t = this.track
          // Micro coupé à la main : c'est LiveKit qui gère, on ne touche à rien.
          if (t && !t.isMuted && t.mediaStreamTrack.enabled !== e.data.open) t.mediaStreamTrack.enabled = e.data.open
        }
      }
      if (this.track !== track) return
      this.copy = track.mediaStreamTrack.clone()
      this.copy.enabled = true
      this.src = this.ctx.createMediaStreamSource(new MediaStream([this.copy]))
      this.src.connect(this.node)
      this.node.port.postMessage({ db })
      if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {})
    } catch {
      // Pas d'AudioWorklet : on laisse le micro ouvert, comme en automatique.
      this.detach()
    }
  }

  setDb(db: number) { this.db = db; this.node?.port.postMessage({ db }) }

  detach() {
    this.off?.(); this.off = null
    this.src?.disconnect(); this.src = null
    this.copy?.stop(); this.copy = null
    this.source = null
    const t = this.track
    this.track = null
    if (t && !t.isMuted) t.mediaStreamTrack.enabled = true
  }

  close() {
    this.detach()
    this.node?.disconnect(); this.node = null
    this.ctx?.close().catch(() => {}); this.ctx = null
  }
}

class Voice {
  state = $state<'off' | 'connecting' | 'on' | 'reconnecting'>('off')
  tiles = $state<Tile[]>([])
  sharing = $state(false)
  /** Qualité du partage en cours. */
  shareQ = $state<Quality>('smooth')
  /** Le navigateur bloque le son tant qu'on n'a pas touché l'écran. */
  needsClick = $state(false)
  /** Le micro n'a pas pu être ouvert (permission refusée, pas de micro…). */
  micIssue = $state<MicIssue | null>(null)
  /** Appareils réellement utilisés dans l'appel ('' = par défaut). */
  activeMic = $state('')
  activeOut = $state('')

  private room: Room | null = null
  private volume = 1
  private gate = new MicGate()
  private gateOn = false
  /** Appelé si la connexion LiveKit tombe définitivement (pas quand on raccroche soi-même). */
  onDrop: (() => void) | null = null

  get micError() { return this.micIssue?.text ?? '' }

  async connect(t: VoiceTicket, o: ConnectOpts) {
    await this.disconnect()
    this.state = 'connecting'
    this.micIssue = null
    this.volume = o.volume
    this.gateOn = o.gate
    this.gate.db = o.gateDb
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: {
        noiseSuppression: o.noise, echoCancellation: o.echo, autoGainControl: true,
        // « exact » (Chrome ignore « ideal » pour le micro). S'il a été débranché entre-temps,
        // setMic retente tout seul avec celui par défaut.
        deviceId: o.micDevice ? { exact: o.micDevice } : undefined,
      },
      audioOutput: canPickOutput && o.outDevice ? { deviceId: o.outDevice } : undefined,
      publishDefaults: { videoCodec: CODEC, backupCodec: false, dtx: true, red: true },
    })
    this.room = room
    this.activeMic = o.micDevice
    this.activeOut = canPickOutput ? o.outDevice : ''
    const refresh = () => { if (this.room === room) this.refresh() }
    room
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.TrackPublished, refresh)
      .on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.LocalTrackPublished, (p: LocalTrackPublication) => {
        if (p.source === Track.Source.Microphone) this.syncGate()
        refresh()
      })
      .on(RoomEvent.LocalTrackUnpublished, (p) => {
        if (p.source === Track.Source.ScreenShare) this.sharing = false
        refresh()
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p: RemoteParticipant) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach()
          el.dataset.fiscord = 'voice'
          document.body.appendChild(el)
          p.setVolume(this.volume, track.source === Track.Source.ScreenShareAudio ? Track.Source.ScreenShareAudio : Track.Source.Microphone)
        }
        refresh()
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove())
        refresh()
      })
      .on(RoomEvent.ActiveDeviceChanged, (kind: MediaDeviceKind, id: string) => {
        if (this.room !== room) return
        if (kind === 'audioinput') this.activeMic = id === 'default' ? '' : id
        if (kind === 'audiooutput') this.activeOut = id === 'default' ? '' : id
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => { this.needsClick = !room.canPlaybackAudio })
      .on(RoomEvent.Reconnecting, () => { if (this.room === room) this.state = 'reconnecting' })
      .on(RoomEvent.Reconnected, () => { if (this.room === room) this.state = 'on' })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        if (this.room !== room) return
        this.cleanup()
        if (reason !== DisconnectReason.CLIENT_INITIATED) this.onDrop?.()
      })
    try {
      await room.connect(t.url, t.token)
    } catch (e) {
      this.cleanup()
      throw new Error('Impossible de joindre le serveur d\'appels. ' + ((e as Error).message || ''))
    }
    if (this.room !== room) return
    this.state = 'on'
    this.needsClick = !room.canPlaybackAudio
    if (o.mic) await this.setMic(true)
    this.refresh()
  }

  /**
   * Allume / coupe le micro. L'allumer redemande toujours le micro au système (getUserMedia) :
   * après un refus, il suffit de recliquer pour réessayer, on ne reste jamais bloqué.
   */
  async setMic(on: boolean): Promise<boolean> {
    const r = this.room
    if (!r) return false
    try {
      await r.localParticipant.setMicrophoneEnabled(on)
      this.micIssue = null
      // Micro vraiment utilisé (le choisi peut manquer : on a alors celui par défaut).
      const id = r.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack.getSettings().deviceId
      if (on && id !== undefined) this.activeMic = id === 'default' ? '' : id
      return true
    } catch (e) {
      const { name, message } = e as Error
      // Le micro choisi n'existe plus : on retente avec celui par défaut.
      if (on && (name === 'OverconstrainedError' || name === 'NotFoundError') && r.options.audioCaptureDefaults?.deviceId) {
        r.options.audioCaptureDefaults.deviceId = undefined
        this.activeMic = ''
        return this.setMic(true)
      }
      this.micIssue = {
        kind: name === 'NotAllowedError' || name === 'SecurityError' ? (/system/i.test(message) ? 'system' : 'denied')
          : name === 'NotReadableError' || name === 'AbortError' ? 'busy'
            : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'none' : 'other',
        text: micErrorText(name, message),
      }
      return false
    } finally { this.refresh() }
  }

  /** Change de micro ou de sortie son en plein appel. '' = appareil par défaut. */
  async switchDevice(kind: 'audioinput' | 'audiooutput', id: string) {
    const r = this.room
    if (kind === 'audioinput') this.activeMic = id
    else this.activeOut = id
    if (!r || (kind === 'audiooutput' && !canPickOutput)) return
    // « default » non strict : marche aussi là où il n'existe pas d'appareil nommé « default ».
    const toDefault = () => r.switchActiveDevice(kind, 'default', false)
    try {
      await (id ? r.switchActiveDevice(kind, id) : toDefault())
    } catch {
      // Appareil parti entre-temps : retour à celui par défaut.
      if (id) await toDefault().catch(() => {})
      if (kind === 'audioinput') this.activeMic = ''
      else this.activeOut = ''
    }
    if (kind === 'audioinput') this.syncGate()
  }

  /** Sensibilité du micro : automatique (gate = false) ou seuil manuel en dB. */
  setGate(on: boolean, db: number) {
    this.gateOn = on
    this.gate.setDb(db)
    this.syncGate()
  }

  private syncGate() {
    const pub = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)
    const t = pub?.track
    if (this.gateOn && t instanceof LocalAudioTrack) this.gate.attach(t, this.gate.db)
    else this.gate.detach()
  }

  /** Volume de tout ce qu'on entend (0 = casque coupé). */
  setVolume(v: number) {
    this.volume = v
    for (const p of this.room?.remoteParticipants.values() ?? []) {
      p.setVolume(v, Track.Source.Microphone)
      p.setVolume(v, Track.Source.ScreenShareAudio)
    }
  }

  async share(on: boolean, q: Quality = 'smooth') {
    const r = this.room
    if (!r) return
    const Q = QUALITY[q]
    try {
      await r.localParticipant.setScreenShareEnabled(on,
        { audio: true, systemAudio: 'include', resolution: { width: Q.w, height: Q.h, frameRate: Q.fps }, contentHint: Q.hint, selfBrowserSurface: 'exclude' },
        {
          videoCodec: CODEC, backupCodec: false,
          // Une seule version du flux : pas de petites copies à encoder en plus (simulcast), c'est ça qui coûtait.
          simulcast: false,
          screenShareEncoding: { maxBitrate: Q.bitrate, maxFramerate: Q.fps, priority: 'high' },
          degradationPreference: Q.degradation,
        })
      this.sharing = on
      if (on) this.shareQ = q
    } catch (e) {
      this.sharing = false
      // Annuler la fenêtre de choix n'est pas une erreur.
      if ((e as Error).name !== 'NotAllowedError') throw new Error('Partage d\'écran impossible : ' + (e as Error).message)
    } finally { this.refresh() }
  }

  /** Débloque le son (après un clic de l'utilisateur). */
  async unlock() { try { await this.room?.startAudio() } catch { /* réessaiera */ } this.needsClick = !(this.room?.canPlaybackAudio ?? true) }

  private participant(id: string): Participant | undefined {
    return id === this.room?.localParticipant.identity ? this.room.localParticipant : this.room?.remoteParticipants.get(id)
  }

  /** Accroche la vidéo du partage d'écran de `id` à un élément <video>. Renvoie de quoi la décrocher. */
  attachScreen(id: string, el: HTMLVideoElement): () => void {
    const track = this.participant(id)?.getTrackPublication(Track.Source.ScreenShare)?.track
    if (!track) return () => {}
    track.attach(el)
    return () => { track.detach(el) }
  }

  private lastBytes = new Map<string, { b: number; t: number }>()
  /** Codec, définition et images/s du partage d'écran de `id` (le sien : ce qu'on envoie). */
  async screenStats(id: string): Promise<StreamInfo | null> {
    const track = this.participant(id)?.getTrackPublication(Track.Source.ScreenShare)?.track
    const rep = await track?.getRTCStatsReport().catch(() => undefined)
    if (!rep) return null
    let info: StreamInfo | null = null
    rep.forEach((s) => {
      if ((s.type !== 'inbound-rtp' && s.type !== 'outbound-rtp') || s.kind !== 'video') return
      // Le flux envoyé le plus gros (il n'y en a qu'un sans simulcast).
      if (info && (s.frameWidth ?? 0) < info.w) return
      const codec = (rep.get(s.codecId)?.mimeType ?? '').replace(/^video\//i, '').toUpperCase()
      const bytes = s.type === 'inbound-rtp' ? s.bytesReceived : s.bytesSent
      const prev = this.lastBytes.get(id)
      const kbps = prev && s.timestamp > prev.t ? Math.round(((bytes - prev.b) * 8) / (s.timestamp - prev.t)) : 0
      this.lastBytes.set(id, { b: bytes, t: s.timestamp })
      info = {
        codec, w: s.frameWidth ?? 0, h: s.frameHeight ?? 0, fps: Math.round(s.framesPerSecond ?? 0), kbps,
        // true = encodeur matériel (carte graphique), false = logiciel. Absent si le navigateur ne le dit pas.
        hw: s.type === 'outbound-rtp' ? s.powerEfficientEncoder : s.powerEfficientDecoder,
        limit: s.qualityLimitationReason && s.qualityLimitationReason !== 'none' ? s.qualityLimitationReason : undefined,
      }
    })
    return info
  }

  async disconnect() {
    const r = this.room
    if (!r) return
    this.room = null
    this.cleanup()
    try { await r.disconnect() } catch { /* déjà coupé */ }
  }

  private cleanup() {
    this.room = null
    this.state = 'off'
    this.tiles = []
    this.sharing = false
    this.needsClick = false
    this.gate.close()
    this.lastBytes.clear()
    document.querySelectorAll('[data-fiscord="voice"]').forEach((el) => el.remove())
  }

  private refresh() {
    const r = this.room
    if (!r || r.state === ConnectionState.Disconnected) { this.tiles = []; return }
    const list: Participant[] = [r.localParticipant, ...r.remoteParticipants.values()]
    this.tiles = list.map((p) => ({
      id: p.identity,
      me: p === r.localParticipant,
      speaking: p.isSpeaking,
      muted: !p.isMicrophoneEnabled,
      screen: !!p.getTrackPublication(Track.Source.ScreenShare)?.track && !p.getTrackPublication(Track.Source.ScreenShare)?.isMuted,
    }))
  }
}

export const voice = new Voice()
