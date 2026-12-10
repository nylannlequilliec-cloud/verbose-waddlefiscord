// Médias du chat : préparation des fichiers avant envoi (compression des photos), aperçus de liens
// (mis en cache, une seule requête par adresse), images passées par le serveur, tailles lisibles.
import { app } from './store.svelte'
import type { Unfurl } from './api'

/** Limites du serveur. */
export const MAX_FILES = 10
export const MAX_BYTES = 50 * 1024 * 1024
/** Côté le plus long d'une photo compressée. */
const MAX_SIDE = 2560

/** « 820 o », « 12 Ko », « 3,4 Mo ». */
export function fmtSize(n: number) {
  if (n < 1024) return `${n} o`
  const u = ['Ko', 'Mo', 'Go']
  let v = n / 1024, i = 0
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++ }
  return `${v.toLocaleString('fr-FR', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${u[i]}`
}

export type Kind = 'image' | 'video' | 'audio' | 'file'
export function kindOf(mime: string): Kind {
  if (/^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(mime)) return 'image'
  if (/^video\/(mp4|webm|ogg|quicktime)$/i.test(mime)) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'file'
}

/** Ce qu'affiche la visionneuse plein écran. */
export type MediaItem = { src: string; original: string; name: string; w?: number | null; h?: number | null }

/** URL complète d'un fichier du serveur (/files/… → https://serveur/files/…). */
export const fileUrl = (rel: string) => (/^https?:/i.test(rel) ? rel : app.mediaBase + rel)

// ---------- préparation avant envoi

/** GIF, PNG ou WebP animés : on n'y touche pas (la compression garderait la première image). */
async function animated(f: File) {
  if (f.type === 'image/gif') return true
  if (f.type !== 'image/png' && f.type !== 'image/webp') return false
  const head = new Uint8Array(await f.slice(0, 256 * 1024).arrayBuffer())
  const tag = f.type === 'image/png' ? [0x61, 0x63, 0x54, 0x4c] /* acTL */ : [0x41, 0x4e, 0x49, 0x4d] /* ANIM */
  outer: for (let i = 0; i < head.length - 4; i++) {
    for (let k = 0; k < 4; k++) if (head[i + k] !== tag[k]) continue outer
    return true
  }
  return false
}

async function encode(bmp: ImageBitmap, w: number, h: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h)
    const g = c.getContext('2d')
    if (!g) return null
    g.drawImage(bmp, 0, 0, w, h)
    return c.convertToBlob({ type: 'image/webp', quality: 0.85 })
  }
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  c.getContext('2d')?.drawImage(bmp, 0, 0, w, h)
  return new Promise((r) => c.toBlob(r, 'image/webp', 0.85))
}

function videoSize(f: File): Promise<{ width?: number; height?: number }> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(f)
    const done = (d: { width?: number; height?: number }) => { URL.revokeObjectURL(url); v.removeAttribute('src'); resolve(d) }
    const t = setTimeout(() => done({}), 4000)
    v.preload = 'metadata'
    v.muted = true
    v.onloadedmetadata = () => { clearTimeout(t); done({ width: v.videoWidth || undefined, height: v.videoHeight || undefined }) }
    v.onerror = () => { clearTimeout(t); done({}) }
    v.src = url
  })
}

/**
 * Fichier prêt à envoyer : les photos sont réduites (2560 px max) et passées en WebP (qualité 0,85)
 * si ça les allège ; GIF / images animées / vidéos / autres fichiers partent tels quels.
 * Les dimensions sont jointes quand on les connaît (la place de l'image est réservée à l'affichage).
 */
export async function prepare(f: File): Promise<{ blob: Blob; name: string; width?: number; height?: number }> {
  const name = f.name || 'fichier'
  const k = kindOf(f.type)
  if (k === 'video') return { blob: f, name, ...(await videoSize(f)) }
  if (k !== 'image') return { blob: f, name }
  let bmp: ImageBitmap
  try { bmp = await createImageBitmap(f) } catch { return { blob: f, name } }
  const { width, height } = bmp
  try {
    if (await animated(f)) return { blob: f, name, width, height }
    const s = Math.min(1, MAX_SIDE / Math.max(width, height))
    const w = Math.round(width * s), h = Math.round(height * s)
    const out = await encode(bmp, w, h).catch(() => null)
    // Pas de WebP (vieux WebKit) ou pas plus léger : on garde l'original.
    if (!out || out.type !== 'image/webp' || out.size >= f.size) return { blob: f, name, width, height }
    return { blob: out, name: name.replace(/\.[a-z0-9]{1,5}$/i, '') + '.webp', width: w, height: h }
  } finally { bmp.close() }
}

// ---------- aperçus de liens

/** Réponses déjà reçues (null = pas d'aperçu) et requêtes en cours, par adresse. */
const unfurls = new Map<string, Unfurl | null>()
const inflight = new Map<string, Promise<Unfurl | null>>()

export const cachedUnfurl = (url: string) => unfurls.get(url)
/** Aperçu connu d'avance (GIF choisi dans le sélecteur) : affiché sans attendre le serveur. */
export function seedUnfurl(u: Unfurl) { unfurls.set(u.url, u) }

export function getUnfurl(url: string): Promise<Unfurl | null> {
  if (unfurls.has(url)) return Promise.resolve(unfurls.get(url)!)
  let p = inflight.get(url)
  if (!p) {
    p = app.unfurl(url).then((u) => (u && u.kind ? u : null), () => null).then((u) => {
      inflight.delete(url)
      if (unfurls.size > 500) unfurls.delete(unfurls.keys().next().value!)
      unfurls.set(url, u)
      return u
    })
    inflight.set(url, p)
  }
  return p
}

/** Liens qui sont sûrement une image / un GIF / une vidéo (on cache le texte du lien en attendant l'aperçu). */
export const mediaLike = (url: string) =>
  /\.(gif|png|jpe?g|webp|avif|mp4|webm)(\?|#|$)/i.test(url) || /^https:\/\/(media\d*\.tenor\.com|media\d*\.giphy\.com|i\.giphy\.com)\//i.test(url)

// ---------- images des aperçus (via /api/proxy, qui demande l'en-tête d'authentification)

const blobs = new Map<string, Promise<string>>()
/** Adresse blob: de l'image (une seule requête par image ; les 150 dernières sont gardées). */
export function proxyImg(url: string): Promise<string> {
  // Adresse déjà signée par le serveur (« /api/proxy?url=…&sig=… ») : utilisable telle quelle dans <img>.
  if (url.startsWith('/api/proxy?')) return Promise.resolve(app.mediaBase + url)
  let p = blobs.get(url)
  if (!p) {
    p = app.proxied(url).then((b) => URL.createObjectURL(b))
    p.catch(() => blobs.delete(url))
    blobs.set(url, p)
    if (blobs.size > 150) {
      const [old, op] = blobs.entries().next().value!
      blobs.delete(old)
      // Laisse le temps à une image encore affichée de finir son rendu.
      op.then((u) => setTimeout(() => URL.revokeObjectURL(u), 60_000), () => {})
    }
  }
  return p
}

// ---------- GIF figés (réglage « Lire les GIF tout seuls » coupé)

/**
 * Action sur un <img> de GIF : une fois chargé, sa 1re image est copiée dans un canvas posé par-dessus.
 * Le GIF ne s'anime qu'au survol / au toucher / au focus du parent (comme Discord).
 */
export function gifStill(img: HTMLImageElement, isGif: boolean) {
  let cv: HTMLCanvasElement | null = null
  let badge: HTMLSpanElement | null = null
  let gif = isGif
  const host = img.parentElement
  const draw = () => {
    if (cv || !gif || app.prefs.gifAutoplay || !host || !img.naturalWidth) return
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    try { c.getContext('2d')!.drawImage(img, 0, 0) } catch { return }
    c.className = 'gif-still'
    c.setAttribute('aria-hidden', 'true')
    host.classList.add('gif-host')
    const b = document.createElement('span')
    b.className = 'gif-badge'
    b.textContent = 'GIF'
    host.append(c, b)
    cv = c
    badge = b
  }
  const play = () => host?.classList.add('gif-play')
  const stop = () => host?.classList.remove('gif-play')
  img.addEventListener('load', draw)
  if (img.complete) draw()
  host?.addEventListener('pointerenter', play)
  host?.addEventListener('pointerleave', stop)
  host?.addEventListener('focusin', play)
  host?.addEventListener('focusout', stop)
  return {
    update(v: boolean) { gif = v; if (!v) { cv?.remove(); badge?.remove(); cv = badge = null } else draw() },
    destroy() {
      img.removeEventListener('load', draw)
      host?.removeEventListener('pointerenter', play)
      host?.removeEventListener('pointerleave', stop)
      host?.removeEventListener('focusin', play)
      host?.removeEventListener('focusout', stop)
      cv?.remove()
      badge?.remove()
    },
  }
}
export const isGifUrl = (u: string) => /\.gif(\?|#|$)/i.test(u) || /^https:\/\/(media\d*\.tenor\.com|media\d*\.giphy\.com|i\.giphy\.com|static\.klipy\.com)\//i.test(u)
