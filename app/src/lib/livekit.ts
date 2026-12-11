// Moteur des appels (LiveKit), chargé à la demande par voice.svelte.ts au premier appel.
// Ce module ne connaît que la « salle » LiveKit ; qui a le droit d'y entrer, c'est le serveur Fiscord
// qui le décide en donnant (ou pas) un ticket. L'état affiché vit dans `ui` (voice.svelte.ts).
import {
  Room, RoomEvent, Track, ConnectionState, DisconnectReason, LocalAudioTrack, TrackEvent,
  type RemoteTrack, type RemoteParticipant, type Participant, type VideoCodec, type LocalTrackPublication,
  type RemoteTrackPublication,
} from 'livekit-client'
import type { VoiceTicket } from './api'
import { canPickOutput, micErrorText } from './devices.svelte'
import { QUALITY, boost, MAX_USER_VOL, type Voice, type Quality, type StreamInfo, type ConnectOpts, type MicProc } from './voice.svelte'
import type { MicProcessor } from './rnnoise'

const CODEC: VideoCodec = 'h264'

/**
 * Porte de bruit (sensibilité manuelle) : dit quand le niveau du micro passe le seuil.
 * L'analyse tourne dans un AudioWorklet (public/gate-worklet.js), sur une copie de la piste.
 * C'est le moteur qui coupe ou ouvre la piste (avec l'appuyer-pour-parler), pas la porte.
 */
class MicGate {
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private src: MediaStreamAudioSourceNode | null = null
  private copy: MediaStreamTrack | null = null
  /** Piste micro analysée (change quand LiveKit redémarre le micro, ex. changement d'appareil). */
  private source: MediaStreamTrack | null = null
  private track: LocalAudioTrack | null = null
  db = -50
  /** Le niveau passe le seuil (true quand la porte n'analyse rien). */
  open = true

  constructor(private onChange: () => void) {}

  async attach(track: LocalAudioTrack, db: number) {
    this.db = db
    if (this.track === track && this.source === track.mediaStreamTrack && this.copy?.readyState === 'live') { this.node?.port.postMessage({ db }); return }
    this.detach()
    this.track = track
    this.source = track.mediaStreamTrack
    try {
      this.ctx ??= new AudioContext()
      if (!this.node) {
        await this.ctx.audioWorklet.addModule('/gate-worklet.js')
        this.node = new AudioWorkletNode(this.ctx, 'fiscord-gate')
        this.node.connect(this.ctx.destination) // sortie muette, mais il faut être branché pour tourner
        this.node.port.onmessage = (e: MessageEvent<{ open: boolean }>) => {
          if (!this.track || this.open === e.data.open) return
          this.open = e.data.open
          this.onChange()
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
    this.src?.disconnect(); this.src = null
    this.copy?.stop(); this.copy = null
    this.source = null
    const had = !!this.track
    this.track = null
    this.open = true
    if (had) this.onChange()
  }

  close() {
    this.detach()
    this.node?.disconnect(); this.node = null
    this.ctx?.close().catch(() => {}); this.ctx = null
  }
}

export class Engine {
  private room: Room | null = null
  private volume = 1
  private userVol = new Map<string, number>()
  private gate = new MicGate(() => this.applyTransmit())
  private gateOn = false
  private ptt = false
  private pttHeld = false
  private offRestart: (() => void) | null = null
  /** Traitement du micro voulu (RNNoise, gain…). Appliqué à chaque nouvelle piste micro. */
  private proc: MicProc = { noise: 'browser', echo: true, agc: true, gain: 1 }
  /** Les changements de processeur passent un par un. */
  private procQ: Promise<void> = Promise.resolve()

  /**
   * Partages d'écran que je regarde (comme Discord : rien n'est reçu tant qu'on n'a pas cliqué « Regarder »,
   * ni l'image ni le son du partage ; ça n'occupe ni la connexion ni la carte graphique).
   */
  private watching = new Set<string>()

  constructor(private ui: Voice) {}

  /** Abonnement à une piste : la voix toujours, le partage d'écran seulement si je le regarde. */
  private sub(pub: RemoteTrackPublication, p: RemoteParticipant) {
    const screen = pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio
    const want = screen ? this.watching.has(p.identity) : true
    if (pub.isSubscribed !== want || pub.isDesired !== want) pub.setSubscribed(want)
  }

  /** Regarder (ou arrêter de regarder) le partage d'écran de `id`. */
  watch(id: string, on: boolean) {
    const p = this.room?.remoteParticipants.get(id)
    if (on) this.watching.add(id)
    else this.watching.delete(id)
    this.ui.watching = [...this.watching]
    if (p) p.trackPublications.forEach((pub) => this.sub(pub, p))
    this.refresh()
  }

  async connect(t: VoiceTicket, o: ConnectOpts) {
    await this.disconnect()
    const ui = this.ui
    ui.state = 'connecting'
    ui.micIssue = null
    ui.modMuted = false
    this.volume = o.volume
    this.gateOn = o.gate
    this.gate.db = o.gateDb
    this.ptt = o.ptt
    this.pttHeld = false
    this.proc = { noise: o.noise, echo: o.echo, agc: o.agc, gain: o.gain }
    ui.procError = ''
    ui.noiseActive = ''
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      // Son des autres mixé par Web Audio (PC) : volume par personne jusqu'à 200 %.
      webAudioMix: boost,
      audioCaptureDefaults: {
        // RNNoise remplace la réduction du navigateur (les deux à la fois abîment la voix).
        noiseSuppression: o.noise === 'browser', echoCancellation: o.echo, autoGainControl: o.agc,
        // « exact » (Chrome ignore « ideal » pour le micro). S'il a été débranché entre-temps,
        // setMic retente tout seul avec celui par défaut.
        deviceId: o.micDevice ? { exact: o.micDevice } : undefined,
      },
      audioOutput: canPickOutput && o.outDevice ? { deviceId: o.outDevice } : undefined,
      publishDefaults: { videoCodec: CODEC, backupCodec: false, dtx: true, red: true },
    })
    this.room = room
    ui.activeMic = o.micDevice
    ui.activeOut = canPickOutput ? o.outDevice : ''
    const refresh = () => { if (this.room === room) this.refresh() }
    room
      .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
        p.trackPublications.forEach((pub) => this.sub(pub, p))
        refresh()
      })
      .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
        if (this.watching.delete(p.identity)) ui.watching = [...this.watching]
        refresh()
      })
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.TrackPublished, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
        this.sub(pub, p)
        refresh()
      })
      .on(RoomEvent.TrackUnpublished, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
        // Partage arrêté : le prochain ne s'affichera pas tout seul (il faudra recliquer « Regarder »).
        if (pub.source === Track.Source.ScreenShare && this.watching.delete(p.identity)) ui.watching = [...this.watching]
        refresh()
      })
      .on(RoomEvent.LocalTrackPublished, (p: LocalTrackPublication) => {
        if (p.source === Track.Source.Microphone) this.micChanged()
        refresh()
      })
      .on(RoomEvent.LocalTrackUnpublished, (p) => {
        if (p.source === Track.Source.ScreenShare) ui.sharing = false
        refresh()
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p: RemoteParticipant) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach()
          el.dataset.fiscord = 'voice'
          document.body.appendChild(el)
          this.applyVolume(p)
        }
        refresh()
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove())
        refresh()
      })
      .on(RoomEvent.ActiveDeviceChanged, (kind: MediaDeviceKind, id: string) => {
        if (this.room !== room) return
        if (kind === 'audioinput') ui.activeMic = id === 'default' ? '' : id
        if (kind === 'audiooutput') ui.activeOut = id === 'default' ? '' : id
      })
      // Un modérateur me coupe le micro (ou me retire le droit de parler / partager) : LiveKit change mes droits.
      .on(RoomEvent.ParticipantPermissionsChanged, (_prev, p) => {
        if (this.room !== room || p !== room.localParticipant) return
        const perm = p.permissions
        const srcs = perm?.canPublishSources ?? []
        // 2 = MICROPHONE (protocole LiveKit) ; liste vide = toutes les sources permises.
        const canMic = !!perm?.canPublish && (srcs.length === 0 || srcs.includes(2))
        if (ui.modMuted !== !canMic) { ui.modMuted = !canMic; ui.onModMute?.(!canMic) }
        if (!canMic) room.localParticipant.setMicrophoneEnabled(false).catch(() => {})
        refresh()
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => { if (this.room === room) ui.needsClick = !room.canPlaybackAudio })
      .on(RoomEvent.Reconnecting, () => { if (this.room === room) ui.state = 'reconnecting' })
      .on(RoomEvent.Reconnected, () => { if (this.room === room) ui.state = 'on' })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        if (this.room !== room) return
        this.cleanup()
        if (reason === DisconnectReason.CLIENT_INITIATED) return
        ui.onDrop?.(reason === DisconnectReason.DUPLICATE_IDENTITY ? 'elsewhere'
          : reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED ? 'removed' : 'lost')
      })
    try {
      // Abonnements choisis à la main (voir sub) : pas de partage d'écran reçu sans le demander.
      await room.connect(t.url, t.token, { autoSubscribe: false })
    } catch (e) {
      if (this.room === room) this.cleanup()
      throw new Error('Impossible de joindre le serveur d\'appels. ' + ((e as Error).message || ''))
    }
    if (this.room !== room) return
    ui.state = 'on'
    ui.needsClick = !room.canPlaybackAudio
    for (const p of room.remoteParticipants.values()) p.trackPublications.forEach((pub) => this.sub(pub, p))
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
    const ui = this.ui
    try {
      await r.localParticipant.setMicrophoneEnabled(on)
      ui.micIssue = null
      // Micro vraiment utilisé (le choisi peut manquer : on a alors celui par défaut).
      const id = r.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack.getSettings().deviceId
      if (on && id !== undefined) ui.activeMic = id === 'default' ? '' : id
      // LiveKit rouvre la piste en grand : l'appuyer-pour-parler et la porte reprennent la main.
      if (on) this.applyTransmit()
      return true
    } catch (e) {
      const { name, message } = e as Error
      // Le micro choisi n'existe plus : on retente avec celui par défaut.
      if (on && (name === 'OverconstrainedError' || name === 'NotFoundError') && r.options.audioCaptureDefaults?.deviceId) {
        r.options.audioCaptureDefaults.deviceId = undefined
        ui.activeMic = ''
        return this.setMic(true)
      }
      ui.micIssue = {
        kind: name === 'NotAllowedError' || name === 'SecurityError' ? (/system/i.test(message) ? 'system' : 'denied')
          : name === 'NotReadableError' || name === 'AbortError' ? 'busy'
            : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'none' : 'other',
        text: micErrorText(name, message),
      }
      return false
    } finally { this.refresh() }
  }

  async switchDevice(kind: 'audioinput' | 'audiooutput', id: string) {
    const r = this.room
    if (!r || (kind === 'audiooutput' && !canPickOutput)) return
    // « default » non strict : marche aussi là où il n'existe pas d'appareil nommé « default ».
    const toDefault = () => r.switchActiveDevice(kind, 'default', false)
    try {
      await (id ? r.switchActiveDevice(kind, id) : toDefault())
    } catch {
      // Appareil parti entre-temps : retour à celui par défaut.
      if (id) await toDefault().catch(() => {})
      if (kind === 'audioinput') this.ui.activeMic = ''
      else this.ui.activeOut = ''
    }
    if (kind === 'audioinput') this.micChanged()
  }

  setGate(on: boolean, db: number) {
    this.gateOn = on
    this.gate.setDb(db)
    this.syncGate()
  }

  setTransmit(ptt: boolean, held: boolean) {
    this.ptt = ptt
    this.pttHeld = held
    this.applyTransmit()
  }

  private micTrack(): LocalAudioTrack | undefined {
    const t = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track
    return t instanceof LocalAudioTrack ? t : undefined
  }

  /** La piste micro a changé (publiée, autre appareil) : on rebranche porte et appuyer-pour-parler. */
  private micChanged() {
    const t = this.micTrack()
    this.offRestart?.()
    this.offRestart = null
    if (t) {
      const restarted = () => { this.syncGate(); this.applyTransmit() }
      t.on(TrackEvent.Restarted, restarted)
      this.offRestart = () => t.off(TrackEvent.Restarted, restarted)
    }
    this.syncGate()
    this.applyTransmit()
    if (t) this.applyProcessor()
  }

  /**
   * Réglages du micro changés en plein appel. Réduction du navigateur / écho / gain auto : la piste
   * est rouverte avec les nouvelles contraintes. RNNoise et volume : processeur posé, retiré ou ajusté.
   */
  setProcessing(o: MicProc) {
    const before = this.proc
    this.proc = o
    const r = this.room
    if (!r) return
    const browserNs = o.noise === 'browser'
    const d = r.options.audioCaptureDefaults
    if (d) { d.noiseSuppression = browserNs; d.echoCancellation = o.echo; d.autoGainControl = o.agc }
    const t = this.micTrack()
    if (t && ((before.noise === 'browser') !== browserNs || before.echo !== o.echo || before.agc !== o.agc)) {
      this.procQ = this.procQ.then(() => t.restartTrack({ ...d, noiseSuppression: browserNs, echoCancellation: o.echo, autoGainControl: o.agc })
        .then(() => { this.syncGate(); this.applyTransmit() }).catch(() => {}))
    }
    this.applyProcessor()
  }

  /** Pose (ou enlève) le processeur du micro selon `proc`. Sans effet s'il est déjà bon. */
  private applyProcessor() {
    this.procQ = this.procQ.then(async () => {
      const t = this.micTrack()
      if (!t) return
      const { noise, gain } = this.proc
      const want = noise === 'rnnoise' || Math.abs(gain - 1) > 0.01
      const cur = t.getProcessor() as MicProcessor | undefined
      try {
        if (!want) { if (cur) await t.stopProcessor() }
        else if (cur?.name === 'fiscord-mic' && cur.rnnoise === (noise === 'rnnoise')) cur.setGain(gain)
        else {
          const { MicProcessor } = await import('./rnnoise')
          await t.setProcessor(new MicProcessor(noise === 'rnnoise', gain))
        }
        this.ui.noiseActive = noise
        this.ui.procError = ''
      } catch (e) {
        console.warn('Traitement du micro impossible', e)
        // RNNoise indisponible (pas d'AudioWorklet / WASM bloqué) : réduction du navigateur à la place.
        this.ui.procError = 'Réduction forte indisponible ici : celle du navigateur est utilisée.'
        this.ui.noiseActive = 'browser'
        if (t.getProcessor()) await t.stopProcessor().catch(() => {})
        if (noise === 'rnnoise') await t.restartTrack({ ...this.room?.options.audioCaptureDefaults, noiseSuppression: true }).catch(() => {})
      }
      // La piste envoyée a changé : porte de bruit et appuyer-pour-parler suivent.
      this.syncGate()
      this.applyTransmit()
    })
  }

  private syncGate() {
    const t = this.micTrack()
    if (this.gateOn && t) this.gate.attach(t, this.gate.db)
    else this.gate.detach()
  }

  /**
   * La voix part seulement si : touche appuyée (en appuyer-pour-parler) et niveau au-dessus du seuil
   * (en sensibilité manuelle). Sinon la piste envoie du silence, sans « couper le micro » aux yeux des
   * autres. Micro coupé à la main : c'est LiveKit qui gère, on ne touche à rien.
   */
  private applyTransmit() {
    const t = this.micTrack()
    if (!t || t.isMuted) return
    const open = (!this.ptt || this.pttHeld) && (!this.gateOn || this.gate.open)
    if (t.mediaStreamTrack.enabled !== open) t.mediaStreamTrack.enabled = open
  }

  setVolume(v: number) {
    this.volume = v
    for (const p of this.room?.remoteParticipants.values() ?? []) this.applyVolume(p)
  }

  setUserVolume(id: string, v: number) {
    this.userVol.set(id, Math.max(0, Math.min(MAX_USER_VOL, v)))
    const p = this.room?.remoteParticipants.get(id)
    if (p) this.applyVolume(p)
  }

  private applyVolume(p: RemoteParticipant) {
    // Un <audio> refuse plus de 100 % : sans Web Audio, on plafonne.
    const v = Math.min(boost ? MAX_USER_VOL : 1, this.volume * (this.userVol.get(p.identity) ?? 1))
    p.setVolume(v, Track.Source.Microphone)
    p.setVolume(v, Track.Source.ScreenShareAudio)
  }

  async share(on: boolean, q: Quality = 'smooth') {
    const r = this.room
    if (!r) return
    const ui = this.ui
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
      ui.sharing = on
      if (on) ui.shareQ = q
    } catch (e) {
      ui.sharing = false
      // Annuler la fenêtre de choix n'est pas une erreur.
      if ((e as Error).name !== 'NotAllowedError') throw new Error('Partage d\'écran impossible : ' + (e as Error).message)
    } finally { this.refresh() }
  }

  async unlock() {
    try { await this.room?.startAudio() } catch { /* réessaiera */ }
    this.ui.needsClick = !(this.room?.canPlaybackAudio ?? true)
  }

  private participant(id: string): Participant | undefined {
    return id === this.room?.localParticipant.identity ? this.room.localParticipant : this.room?.remoteParticipants.get(id)
  }

  attachScreen(id: string, el: HTMLVideoElement): () => void {
    const track = this.participant(id)?.getTrackPublication(Track.Source.ScreenShare)?.track
    if (!track) return () => {}
    track.attach(el)
    return () => { track.detach(el) }
  }

  /** Une image fixe de mon propre partage (aperçu sans effet miroir animé). */
  async myScreenFrame(): Promise<ImageBitmap | null> {
    const t = this.room?.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack
    if (!t || t.readyState !== 'live') return null
    const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> } }).ImageCapture
    if (IC) {
      try { return await new IC(t).grabFrame() } catch { /* on essaie autrement */ }
    }
    const v = document.createElement('video')
    v.muted = true
    v.srcObject = new MediaStream([t])
    try {
      await v.play()
      await new Promise((ok) => setTimeout(ok, 80))
      return await createImageBitmap(v)
    } catch { return null } finally { v.pause(); v.srcObject = null }
  }

  private lastBytes = new Map<string, { b: number; t: number }>()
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
    const ui = this.ui
    this.room = null
    ui.state = 'off'
    ui.tiles = []
    ui.sharing = false
    ui.needsClick = false
    this.offRestart?.()
    this.offRestart = null
    this.gate.close()
    this.lastBytes.clear()
    this.watching.clear()
    ui.watching = []
    document.querySelectorAll('[data-fiscord="voice"]').forEach((el) => el.remove())
  }

  private refresh() {
    const r = this.room
    if (!r || r.state === ConnectionState.Disconnected) { this.ui.tiles = []; return }
    const list: Participant[] = [r.localParticipant, ...r.remoteParticipants.values()]
    this.ui.tiles = list.map((p) => {
      const me = p === r.localParticipant
      const sp = p.getTrackPublication(Track.Source.ScreenShare)
      // Chez les autres, la piste n'existe qu'une fois abonné : on regarde la publication.
      const screen = !!sp && !sp.isMuted && (!me || !!sp.track)
      return {
        id: p.identity,
        me,
        speaking: p.isSpeaking,
        muted: !p.isMicrophoneEnabled,
        screen,
        watched: screen && !me && this.watching.has(p.identity),
        ready: screen && !!sp?.track,
      }
    })
  }
}
