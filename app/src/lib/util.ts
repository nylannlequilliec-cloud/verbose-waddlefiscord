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
