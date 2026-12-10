export const PAL = ['#b5e07a', '#ffb36b', '#6fd3c1', '#f59bbd', '#8cc0ff', '#d6e36f']

/** Initiales (2 lettres max). */
export const ini = (n: string) =>
  (n || '?').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?'

/** Couleur stable dérivée d'un nom ou d'un id. */
export const col = (n: string) => PAL[[...(n || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % PAL.length]

export function fmtTime(iso: string, h24: boolean) {
  const d = new Date(iso)
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', hour12: !h24 })
}

export function fmtDay(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const y = new Date(); y.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui"
  if (d.toDateString() === y.toDateString()) return 'Hier'
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
}

/** Lit/écrit un objet JSON dans le stockage local. */
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem('fiscord.' + key)
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback
  } catch {
    return fallback
  }
}
export function loadRaw<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem('fiscord.' + key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
export function save(key: string, value: unknown) {
  try { localStorage.setItem('fiscord.' + key, JSON.stringify(value)) } catch { /* plein ou désactivé */ }
}

let blipCtx: AudioContext | null = null
/** Petit son d'arrivée (montant) ou de départ (descendant) dans un appel. */
export function blip(up: boolean, volume = 0.08) {
  try {
    blipCtx ??= new AudioContext()
    const t = blipCtx.currentTime
    const o = blipCtx.createOscillator(), gn = blipCtx.createGain()
    o.type = 'triangle'
    o.frequency.setValueAtTime(up ? 520 : 780, t)
    o.frequency.exponentialRampToValueAtTime(up ? 780 : 460, t + 0.16)
    gn.gain.setValueAtTime(0, t)
    gn.gain.linearRampToValueAtTime(volume, t + 0.02)
    gn.gain.exponentialRampToValueAtTime(0.0001, t + 0.3)
    o.connect(gn).connect(blipCtx.destination)
    o.start(t); o.stop(t + 0.32)
  } catch { /* pas de son */ }
}

/** Raccourci clavier « Ctrl+Maj+KeyM » : la touche correspond-elle ? */
export function comboMatch(e: KeyboardEvent, combo: string): boolean {
  if (!combo) return false
  const parts = combo.split('+')
  const code = parts.pop()
  return e.code === code && e.ctrlKey === parts.includes('Ctrl') && e.shiftKey === parts.includes('Maj') && e.altKey === parts.includes('Alt')
}
export function comboOf(e: KeyboardEvent): string | null {
  if (/^(Control|Shift|Alt|Meta)(Left|Right)$/.test(e.code)) return null
  return [e.ctrlKey && 'Ctrl', e.shiftKey && 'Maj', e.altKey && 'Alt', e.code].filter(Boolean).join('+')
}
export const comboName = (c: string) => c.split('+').map((p) => p.replace(/^Key/, '').replace(/^Digit/, '')).join(' + ')
