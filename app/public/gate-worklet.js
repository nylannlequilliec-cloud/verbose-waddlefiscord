// Porte de bruit du micro (sensibilité « manuelle », comme Discord).
// Tourne sur le fil audio du navigateur : elle reste réactive même quand Fiscord est caché
// derrière un jeu en plein écran (les minuteurs JavaScript, eux, sont ralentis).
// Envoie { open, db } : open = le micro doit passer, db = niveau actuel (dBFS).
class FiscordGate extends AudioWorkletProcessor {
  constructor() {
    super()
    this.thr = -50
    this.open = false
    this.quiet = 0
    this.env = 0
    this.n = 0
    this.port.onmessage = (e) => { if (typeof e.data?.db === 'number') this.thr = e.data.db }
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (ch && ch.length) {
      let s = 0
      for (let i = 0; i < ch.length; i++) s += ch[i] * ch[i]
      const rms = Math.sqrt(s / ch.length)
      // Montée immédiate, descente douce (~50 ms) : on ne coupe pas entre deux syllabes.
      this.env = Math.max(rms, this.env * 0.95)
      const db = 20 * Math.log10(this.env + 1e-9)
      const was = this.open
      if (db >= this.thr) { this.open = true; this.quiet = 0 }
      // Hystérésis : on ne referme que 4 dB sous le seuil, et après 300 ms de calme.
      else if (db < this.thr - 4) { this.quiet += ch.length / sampleRate; if (this.quiet >= 0.3) this.open = false }
      else this.quiet = 0
      if (was !== this.open || ++this.n % 40 === 0) this.port.postMessage({ open: this.open, db })
    }
    return true
  }
}
registerProcessor('fiscord-gate', FiscordGate)
