// Fonctions du PC (app Tauri Windows/Mac/Linux, pas Android ni navigateur) : zone de notification,
// appuyer-pour-parler global, non-lus sur l'icône de la barre des tâches, lancement au démarrage.
// Tout est sans effet ailleurs. Le code natif est dans src-tauri/src/desktop.rs.
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

/** Fenêtre Windows/Mac/Linux de l'app (pas Android, pas navigateur). */
export const desktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !/Android|iPhone|iPad/i.test(navigator.userAgent)
export const windows = desktop && /Windows/i.test(navigator.userAgent)

/** Windows : cache la barre « … partage votre écran » de WebView2 (comme son bouton « Masquer »). */
export function hideShareBar() {
  if (windows) invoke('hide_share_bar').catch(() => {})
}

/** « Fermer = réduire dans la barre des tâches ». Renvoie false si l'icône n'existe pas. */
export async function setCloseToTray(on: boolean): Promise<boolean> {
  if (!desktop) return false
  try { return await invoke<boolean>('set_close_to_tray', { on }) } catch { return false }
}

/** Lancement au démarrage de l'ordinateur. `on` absent : lit l'état. null = indisponible. */
export async function autostart(on?: boolean): Promise<boolean | null> {
  if (!desktop) return null
  try { return await invoke<boolean>('autostart', { on: on ?? null }) } catch { return null }
}

/** Touche d'appuyer-pour-parler en global (code DOM, ex. « KeyV »), ou null pour la libérer. */
export async function setGlobalPtt(key: string | null): Promise<boolean> {
  if (!desktop) return false
  try { await invoke('set_ptt_key', { key }); return true } catch { return false }
}

/** Écoute la touche d'appuyer-pour-parler globale (true = appuyée). */
export async function onGlobalPtt(f: (down: boolean) => void): Promise<() => void> {
  if (!desktop) return () => {}
  return listen<boolean>('ptt', (e) => f(!!e.payload))
}

/** Suit le focus de la fenêtre native (plus fiable que les événements de la page sous Windows). */
export async function onWindowFocus(f: (focused: boolean) => void): Promise<void> {
  if (!desktop) return
  try {
    await getCurrentWindow().onFocusChanged((e) => f(!!e.payload))
  } catch { /* les événements de la page suffiront */ }
}

const SIZE = 32
let lastUnread = -1
/**
 * Non-lus : titre de la fenêtre « (3) Fiscord », pastille corail sur l'icône de la barre des tâches
 * (Windows) et info-bulle de la zone de notification.
 */
export async function showUnread(n: number) {
  const title = n ? `(${n > 99 ? '99+' : n}) Fiscord` : 'Fiscord'
  if (typeof document !== 'undefined') document.title = title
  if (!desktop || n === lastUnread) return
  lastUnread = n
  getCurrentWindow().setTitle(title).catch(() => {})
  invoke('set_unread', { count: n, icon: n && windows ? badge(n) : null, size: SIZE }).catch(() => {})
}

/** Pastille ronde avec le nombre, en RGBA (32×32). */
function badge(n: number): number[] | null {
  try {
    const c = document.createElement('canvas')
    c.width = c.height = SIZE
    const g = c.getContext('2d')
    if (!g) return null
    g.fillStyle = '#ff6b4a'
    g.beginPath(); g.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 1, 0, Math.PI * 2); g.fill()
    const t = n > 9 ? '9+' : String(n)
    g.fillStyle = '#ffffff'
    g.font = `700 ${t.length > 1 ? 17 : 21}px Inter, "Segoe UI", sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(t, SIZE / 2, SIZE / 2 + 1)
    return Array.from(g.getImageData(0, 0, SIZE, SIZE).data)
  } catch { return null }
}
