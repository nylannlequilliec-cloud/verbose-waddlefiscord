// Réduction de bruit forte : RNNoise (réseau de neurones de Xiph, compilé en WebAssembly) dans un
// AudioWorklet, branché comme « processeur » LiveKit sur la piste du micro. Chargé seulement en appel
// (ce module n'est importé que par livekit.ts, lui-même chargé à la demande).
// Le WASM et le worklet sont des fichiers de l'app (imports ?url de Vite) : rien n'est pris sur Internet.
import { RnnoiseWorkletNode, loadRnnoise } from '@sapphi-red/web-noise-suppressor'
import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url'
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url'
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url'
import type { Track, TrackProcessor, AudioProcessorOptions } from 'livekit-client'

let wasm: Promise<ArrayBuffer> | null = null

/** Micro → [RNNoise] → volume → piste envoyée. RNNoise travaille en 48 kHz : contexte audio à nous. */
export class MicProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  name = 'fiscord-mic'
  processedTrack?: MediaStreamTrack
  private ctx: AudioContext | null = null
  private src: MediaStreamAudioSourceNode | null = null
  private rn: RnnoiseWorkletNode | null = null
  private gainNode: GainNode | null = null

  constructor(readonly rnnoise: boolean, private gain: number) {}

  async init(opts: AudioProcessorOptions) {
    let ctx: AudioContext
    try { ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }) } catch { ctx = new AudioContext() }
    this.ctx = ctx
    this.src = ctx.createMediaStreamSource(new MediaStream([opts.track]))
    this.gainNode = ctx.createGain()
    this.gainNode.gain.value = this.gain
    const dest = ctx.createMediaStreamDestination()
    let head: AudioNode = this.src
    if (this.rnnoise) {
      wasm ??= loadRnnoise({ url: wasmUrl, simdUrl }).catch((e) => { wasm = null; throw e })
      const [bin] = await Promise.all([wasm, ctx.audioWorklet.addModule(workletUrl)])
      this.rn = new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: bin })
      this.src.connect(this.rn)
      head = this.rn
    }
    head.connect(this.gainNode).connect(dest)
    if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]).catch(() => {})
    this.processedTrack = dest.stream.getAudioTracks()[0]
  }

  async restart(opts: AudioProcessorOptions) { await this.destroy(); await this.init(opts) }

  setGain(v: number) {
    this.gain = v
    if (this.gainNode && this.ctx) this.gainNode.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05)
  }

  async destroy() {
    this.rn?.destroy()
    this.rn?.disconnect(); this.rn = null
    this.src?.disconnect(); this.src = null
    this.gainNode?.disconnect(); this.gainNode = null
    this.processedTrack?.stop(); this.processedTrack = undefined
    await this.ctx?.close().catch(() => {}); this.ctx = null
  }
}
