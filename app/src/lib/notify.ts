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
