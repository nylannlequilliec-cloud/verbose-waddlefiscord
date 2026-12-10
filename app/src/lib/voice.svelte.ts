// Appels vocaux et partage d'écran avec LiveKit.
// Le son et la vidéo vont directement de l'app au serveur LiveKit (pas par le serveur Fiscord).
// Ce module ne connaît que la « salle » LiveKit ; qui a le droit d'y entrer, c'est le serveur Fiscord
// qui le décide en donnant (ou pas) un ticket.
import {
  Room, RoomEvent, Track, ConnectionState, DisconnectReason,
  type RemoteTrack, type RemoteParticipant, type Participant, type VideoCodec,
} from 'livekit-client'
import type { VoiceTicket } from './api'

export interface Tile {
  id: string
  me: boolean
  speaking: boolean
  muted: boolean
  /** Partage son écran en ce moment. */
  screen: boolean
}

export type Quality = 'eco' | 'hd'
/** Partage d'écran : « éco » = 1080p 30 i/s (~3 Mb/s), « HD » = 1440p 60 i/s (~8 Mb/s). */
export const QUALITY: Record<Quality, { label: string; w: number; h: number; fps: number; bitrate: number }> = {
  eco: { label: '1080p · 30 i/s', w: 1920, h: 1080, fps: 30, bitrate: 3_000_000 },
  hd: { label: '1440p · 60 i/s', w: 2560, h: 1440, fps: 60, bitrate: 8_000_000 },
}

/** Le partage d'écran n'existe pas dans la WebView Android (ni sur la plupart des téléphones). */
export const canShareScreen = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia
  && !/Android|iPhone|iPad/i.test(navigator.userAgent)

const CODEC: VideoCodec = 'av1'

class Voice {
  state = $state<'off' | 'connecting' | 'on' | 'reconnecting'>('off')
  tiles = $state<Tile[]>([])
  sharing = $state(false)
  /** Le navigateur bloque le son tant qu'on n'a pas touché l'écran. */
  needsClick = $state(false)
  /** Le micro n'a pas pu être ouvert (permission refusée, pas de micro…). */
  micError = $state('')

  private room: Room | null = null
  private volume = 1
  /** Appelé si la connexion LiveKit tombe définitivement (pas quand on raccroche soi-même). */
  onDrop: (() => void) | null = null

  async connect(t: VoiceTicket, o: { mic: boolean; noise: boolean; echo: boolean; volume: number }) {
    await this.disconnect()
    this.state = 'connecting'
    this.micError = ''
    this.volume = o.volume
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: { noiseSuppression: o.noise, echoCancellation: o.echo, autoGainControl: true },
      publishDefaults: { videoCodec: CODEC, backupCodec: { codec: 'h264' }, dtx: true, red: true },
    })
    this.room = room
    const refresh = () => { if (this.room === room) this.refresh() }
    room
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.TrackPublished, refresh)
      .on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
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

  async setMic(on: boolean) {
    const r = this.room
    if (!r) return false
    try {
      await r.localParticipant.setMicrophoneEnabled(on)
      this.micError = ''
      return true
    } catch (e) {
      const n = (e as Error).name
      this.micError = n === 'NotAllowedError' ? 'Micro refusé : autorise-le dans les réglages de l\'appareil.'
        : n === 'NotFoundError' ? 'Aucun micro trouvé.' : 'Micro indisponible.'
      return false
    } finally { this.refresh() }
  }

  /** Volume de tout ce qu'on entend (0 = casque coupé). */
  setVolume(v: number) {
    this.volume = v
    for (const p of this.room?.remoteParticipants.values() ?? []) {
      p.setVolume(v, Track.Source.Microphone)
      p.setVolume(v, Track.Source.ScreenShareAudio)
    }
  }

  async share(on: boolean, q: Quality = 'eco') {
    const r = this.room
    if (!r) return
    const Q = QUALITY[q]
    try {
      await r.localParticipant.setScreenShareEnabled(on,
        { audio: true, systemAudio: 'include', resolution: { width: Q.w, height: Q.h, frameRate: Q.fps }, contentHint: 'motion', selfBrowserSurface: 'exclude' },
        { screenShareEncoding: { maxBitrate: Q.bitrate, maxFramerate: Q.fps }, videoCodec: CODEC, backupCodec: { codec: 'h264' } })
      this.sharing = on
    } catch (e) {
      this.sharing = false
      // Annuler la fenêtre de choix n'est pas une erreur.
      if ((e as Error).name !== 'NotAllowedError') throw new Error('Partage d\'écran impossible : ' + (e as Error).message)
    } finally { this.refresh() }
  }

  /** Débloque le son (après un clic de l'utilisateur). */
  async unlock() { try { await this.room?.startAudio() } catch { /* réessaiera */ } this.needsClick = !(this.room?.canPlaybackAudio ?? true) }

  /** Accroche la vidéo du partage d'écran de `id` à un élément <video>. Renvoie de quoi la décrocher. */
  attachScreen(id: string, el: HTMLVideoElement): () => void {
    const p: Participant | undefined = id === this.room?.localParticipant.identity ? this.room.localParticipant : this.room?.remoteParticipants.get(id)
    const track = p?.getTrackPublication(Track.Source.ScreenShare)?.track
    if (!track) return () => {}
    track.attach(el)
    return () => { track.detach(el) }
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
