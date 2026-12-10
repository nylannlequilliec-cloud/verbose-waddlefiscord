// Signaux de nouveau message : son court + notification système (Tauri sur PC/Android, sinon navigateur).
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'

const inTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
let allowed: boolean | null = null

export async function askPermission() {
  try {
    if (inTauri()) {
      allowed = (await isPermissionGranted()) || (await requestPermission()) === 'granted'
    } else if ('Notification' in window) {
      allowed = Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted'
    }
  } catch { allowed = false }
  return allowed
}

export async function notify(title: string, body: string) {
  if (allowed === null) await askPermission()
  if (!allowed) return
  try {
    if (inTauri()) sendNotification({ title, body })
    else new Notification(title, { body })
  } catch { /* pas grave */ }
}

let ctx: AudioContext | null = null
/** Petit « ding » synthétisé (pas de fichier son à charger). */
export function ding(volume = 0.15) {
  try {
    ctx ??= new AudioContext()
    const t = ctx.currentTime
    for (const [f, d] of [[880, 0], [1320, 0.09]] as const) {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = f
      g.gain.setValueAtTime(0, t + d)
      g.gain.linearRampToValueAtTime(volume, t + d + 0.01)
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.25)
      o.connect(g).connect(ctx.destination)
      o.start(t + d)
      o.stop(t + d + 0.3)
    }
  } catch { /* pas de son possible */ }
}

/** Ouvre un lien dans le navigateur du système (jamais dans l'app). */
export async function openLink(url: string) {
  if (!/^https?:\/\//i.test(url)) return
  if (inTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
  } else window.open(url, '_blank', 'noopener')
}

/** Copie un texte dans le presse-papiers ; renvoie false si impossible. */
export async function copyText(t: string) {
  try { await navigator.clipboard.writeText(t); return true } catch {
    try {
      const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select()
      const ok = document.execCommand('copy'); a.remove(); return ok
    } catch { return false }
  }
}

/** Sonnerie d'appel synthétisée qui boucle ; renvoie la fonction pour l'arrêter. */
export function ringtone(volume = 0.12): () => void {
  let stop = false
  const play = () => {
    if (stop) return
    try {
      ctx ??= new AudioContext()
      const t = ctx.currentTime
      for (const [f, d] of [[660, 0], [880, 0.18], [660, 0.36], [880, 0.54]] as const) {
        const o = ctx.createOscillator()
        const g = ctx.createGain()
        o.type = 'triangle'
        o.frequency.value = f
        g.gain.setValueAtTime(0, t + d)
        g.gain.linearRampToValueAtTime(volume, t + d + 0.02)
        g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.17)
        o.connect(g).connect(ctx.destination)
        o.start(t + d)
        o.stop(t + d + 0.2)
      }
    } catch { /* pas de son possible */ }
  }
  play()
  const timer = setInterval(play, 2000)
  return () => { stop = true; clearInterval(timer) }
}

/**
 * Tonalité de retour d'appel (côté appelant, en attendant qu'on décroche) : un « tuuu » doux
 * toutes les 4 s, comme un téléphone qui sonne chez l'autre. Renvoie la fonction pour l'arrêter.
 */
export function ringback(volume = 0.05): () => void {
  let stop = false
  const nodes: OscillatorNode[] = []
  const play = () => {
    if (stop) return
    try {
      ctx ??= new AudioContext()
      if (ctx.state === 'suspended') ctx.resume().catch(() => {})
      const t = ctx.currentTime
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(volume, t + 0.08)
      g.gain.setValueAtTime(volume, t + 1.1)
      g.gain.linearRampToValueAtTime(0, t + 1.3)
      g.connect(ctx.destination)
      for (const f of [440, 480]) {
        const o = ctx.createOscillator()
        o.type = 'sine'
        o.frequency.value = f
        o.connect(g)
        o.start(t)
        o.stop(t + 1.35)
        nodes.push(o)
        o.onended = () => nodes.splice(nodes.indexOf(o), 1)
      }
    } catch { /* pas de son possible */ }
  }
  play()
  const timer = setInterval(play, 4000)
  return () => {
    stop = true
    clearInterval(timer)
    for (const o of nodes.splice(0)) { try { o.stop() } catch { /* déjà fini */ } }
  }
}
