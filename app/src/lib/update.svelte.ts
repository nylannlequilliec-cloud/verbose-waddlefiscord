// Mises à jour « façon Discord » : l'app regarde toute seule s'il y a une nouvelle version,
// affiche un bouton vert, et un clic installe + relance.
// - PC : plugin updater de Tauri (télécharge l'installateur signé, l'installe, relance l'app).
// - Android : Android interdit à une app de se mettre à jour en silence ; on télécharge la
//   nouvelle APK et le téléphone demande juste « Mettre à jour ? ».
import { getVersion } from '@tauri-apps/api/app'
import { openLink } from './notify'

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
const android = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
const REPO = 'nylannlequilliec-cloud/verbose-waddlefiscord'
const APK = `https://github.com/${REPO}/releases/download/android/fiscord.apk`

/** "0.2.41" > "0.2.9" */
function newer(a: string, b: string) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

class Updater {
  version = $state('')
  /** Nouvelle version disponible (numéro). */
  next = $state<string | null>(null)
  /** Progression du téléchargement en %, ou null. */
  progress = $state<number | null>(null)
  error = $state('')
  private upd: { downloadAndInstall: (cb: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void> } | null = null
  private timer: ReturnType<typeof setInterval> | undefined

  start() {
    if (!inTauri || this.timer) return
    getVersion().then((v) => (this.version = v)).catch(() => {})
    setTimeout(() => this.check(), 4000)
    this.timer = setInterval(() => this.check(), 30 * 60 * 1000)
    // Au retour sur l'app (téléphone sorti de veille, fenêtre réaffichée) : on revérifie, au plus toutes les 10 min.
    let last = Date.now()
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - last > 10 * 60 * 1000) { last = Date.now(); this.check() }
    })
  }

  async check() {
    if (this.progress !== null) return
    try {
      if (android) {
        // Le numéro de la dernière APK est dans le titre de la release « android ».
        const r = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/android`, { headers: { Accept: 'application/vnd.github+json' } })
        if (!r.ok) return
        const v = /(\d+\.\d+\.\d+)/.exec((await r.json()).name ?? '')?.[1]
        const cur = this.version || (await getVersion())
        this.next = v && newer(v, cur) ? v : null
      } else {
        const { check } = await import('@tauri-apps/plugin-updater')
        const u = await check()
        this.upd = u
        this.next = u ? u.version : null
      }
    } catch { /* hors ligne : on réessaiera */ }
  }

  async install() {
    this.error = ''
    if (android) { await openLink(APK); return }
    if (!this.upd) return
    let total = 0, got = 0
    this.progress = 0
    try {
      await this.upd.downloadAndInstall((e) => {
        if (e.event === 'Started') total = e.data?.contentLength ?? 0
        else if (e.event === 'Progress') { got += e.data?.chunkLength ?? 0; this.progress = total ? Math.min(99, Math.round((got / total) * 100)) : 50 }
        else if (e.event === 'Finished') this.progress = 100
      })
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    } catch (x) {
      this.progress = null
      this.error = 'Mise à jour impossible : ' + ((x as Error)?.message ?? x)
    }
  }
}

export const updater = new Updater()
