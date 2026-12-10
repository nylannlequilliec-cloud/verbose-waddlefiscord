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
