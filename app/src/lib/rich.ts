// Chat riche : emojis du sélecteur, emojis récents (sur cet appareil), mentions @pseudo.

/** ~40 emojis courants du sélecteur. */
export const EMOJIS = [
  '😀', '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤔', '😅',
  '😢', '😭', '😡', '😱', '😮', '😴', '🤯', '🥳', '😇', '🙃',
  '👍', '👎', '👏', '🙏', '💪', '👀', '🙌', '🤝', '👋', '🫶',
  '❤️', '💔', '🔥', '✨', '🎉', '💯', '✅', '❌', '⭐', '☕',
]
/** Réactions rapides par défaut (complétées par les récentes). */
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '🎉']
const KEY = 'fiscord.recentEmojis'

export function recentEmojis(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 8) : []
  } catch { return [] }
}

export function pushRecent(e: string) {
  const list = [e, ...recentEmojis().filter((x) => x !== e)].slice(0, 8)
  try { localStorage.setItem(KEY, JSON.stringify(list)) } catch { /* plein ou désactivé */ }
}

/** `n` emojis rapides : les récents d'abord, puis les classiques. */
export function quickEmojis(n = 6): string[] {
  return [...new Set([...recentEmojis(), ...QUICK])].slice(0, n)
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Le texte mentionne-t-il @pseudo (insensible à la casse, mot entier) ? */
export function mentions(text: string, username: string | undefined): boolean {
  if (!username || !text.includes('@')) return false
  return new RegExp(`(?:^|[^a-z0-9_.@])@${esc(username)}(?![a-z0-9_]|\\.[a-z0-9_])`, 'i').test(text)
}

/** Découpe un texte en morceaux « @pseudo » (pseudo connu) / texte normal. */
export function splitMentions(text: string, known: (u: string) => boolean): { at: boolean; t: string }[] {
  if (!text.includes('@')) return [{ at: false, t: text }]
  const out: { at: boolean; t: string }[] = []
  const re = /(^|[^a-z0-9_.@])@([a-z0-9_.]{3,24})/gi
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const name = m[2].replace(/\.+$/, '')
    if (!known(name.toLowerCase())) continue
    const start = m.index + m[1].length
    if (start > last) out.push({ at: false, t: text.slice(last, start) })
    out.push({ at: true, t: '@' + name })
    last = start + 1 + name.length
    re.lastIndex = last
  }
  if (last < text.length) out.push({ at: false, t: text.slice(last) })
  return out
}

// ---------- Découpage d'un message pour l'affichage (liens + mentions), mis en cache

export type Part = { kind: 'link' | 'at' | 'txt' | 'sp' | 'emo'; t: string; self?: boolean; id?: string }
/** Emoji de serveur : <:nom:id>. */
const EMO_RE = /<:([A-Za-z0-9_]{2,32}):([0-9a-f-]{36})>/
const EMO_ALL = /<:[A-Za-z0-9_]{2,32}:[0-9a-f-]{36}>/g
/** Liens http(s) : la ponctuation finale (point, virgule, parenthèse fermante…) reste en dehors du lien. */
export const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g
const SPOILER_RE = /\|\|([\s\S]+?)\|\|/
const MAX = 4000

/** Message fait seulement de 1 à 27 emojis (affiché en grand, comme Discord). */
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|[\u{1F3FB}-\u{1F3FF}]|\s)+$/u
export function emojiOnly(text: string): boolean {
  const t = text.replace(EMO_ALL, '\u2b50').trim()
  if (!t || t.length > 120 || !EMOJI_ONLY.test(t)) return false
  const n = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t.replace(/\s+/g, ''))].length
  return n > 0 && n <= 27
}
const cache = new Map<string, { known: Set<string>; me: string; parts: Part[] | null }>()

/**
 * Morceaux à afficher pour un message, ou `null` s'il n'y a ni lien ni mention (texte brut, le cas courant).
 * `key` = id + date de modification : un message modifié est redécoupé, les autres jamais.
 */
export function messageParts(key: string, text: string, known: Set<string>, me = ''): Part[] | null {
  const hit = cache.get(key)
  if (hit && hit.known === known && hit.me === me) return hit.parts
  let parts: Part[] | null = null
  if (text.includes('://') || text.includes('@') || text.includes('||') || text.includes('<:')) {
    const out: Part[] = []
    // ||spoiler|| d'abord (son contenu reste du texte brut), puis liens et mentions dans le reste.
    text.split(SPOILER_RE).forEach((chunk, j) => {
      if (j % 2 === 1) { out.push({ kind: 'sp', t: chunk }); return }
      chunk.split(URL_RE).forEach((p, i) => {
        if (i % 2 === 1) { out.push({ kind: 'link', t: p }); return }
        if (!p) return
        for (const s of splitMentions(p, (u) => known.has(u))) {
          if (s.at) { const n = s.t.slice(1).toLowerCase(); out.push({ kind: 'at', t: s.t, self: n === me || n === 'everyone' || n === 'here' }); continue }
          // Emojis de serveur dans le texte.
          const bits = s.t.split(EMO_RE)
          for (let k = 0; k < bits.length; k++) {
            if (k % 3 === 0) { if (bits[k]) out.push({ kind: 'txt', t: bits[k] }) }
            else if (k % 3 === 1) { out.push({ kind: 'emo', t: bits[k], id: bits[k + 1] }); k++ }
          }
        }
      })
    })
    if (out.some((p) => p.kind !== 'txt')) parts = out
  }
  if (cache.size > MAX) cache.delete(cache.keys().next().value!)
  cache.set(key, { known, me, parts })
  return parts
}
