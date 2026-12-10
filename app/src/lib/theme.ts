// Format des thèmes Fiscord : un jeu de variables CSS. Un thème partagé ne peut contenir
// QUE ces variables, avec des couleurs ou un rayon valides : jamais de CSS libre ni de JS.
export const KEYS = ['bg', 'surface', 'surface2', 'border', 'text', 'muted', 'accent', 'on-accent', 'radius', 'field'] as const
export type ThemeKey = (typeof KEYS)[number]
export type Theme = Record<ThemeKey, string>

const RAW: Record<string, string[]> = {
  Nuit: ['#0d0e12', '#171920', '#1f222b', '#2a2e39', '#e9ebf2', '#9298ab', '#ff6b4a', '#1b0904', '18px', '#646a7d'],
  OLED: ['#000000', '#0b0b0d', '#16161b', '#24242b', '#f2f2f5', '#9a9aa6', '#1f6fe0', '#ffffff', '14px', '#62626e'],
  Forêt: ['#0c1310', '#132019', '#1a2b22', '#284033', '#e6f2ea', '#93ad9f', '#3fbf7f', '#06140c', '18px', '#5f7d6c'],
  Sakura: ['#160f14', '#21161e', '#2b1d27', '#3d2a37', '#f7e9f1', '#b99aac', '#ff6fa8', '#1a0710', '24px', '#836877'],
  Braise: ['#140e0b', '#1f1611', '#2a1e17', '#3d2c21', '#f5ebe4', '#b39d8f', '#ff7a3d', '#1a0b03', '10px', '#806c5f'],
  Clair: ['#f1f2f7', '#ffffff', '#e9ebf2', '#d5d9e3', '#15171e', '#565b6b', '#c2410c', '#ffffff', '18px', '#858b9b'],
}
const themeObj = (a: string[]) => Object.fromEntries(KEYS.map((k, i) => [k, a[i]])) as Theme
export const THEMES: Record<string, Theme> = Object.fromEntries(Object.entries(RAW).map(([k, v]) => [k, themeObj(v)]))

export const toCode = (t: Theme) => '/* Ton thème Fiscord */\n' + KEYS.map((k) => `--${k}: ${t[k]};`).join('\n')

const COLOR = /^(#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d.,\s%]+\)|hsla?\([\d.,\s%deg]+\))$/i

/** Lit un thème codé par l'utilisateur. Renvoie le thème et la liste des lignes ignorées. */
export function parseThemeCode(code: string, base: Theme): { theme: Theme; ignored: string[] } {
  const theme = { ...base }
  const ignored: string[] = []
  code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/[\n;]/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((l) => {
      const m = l.match(/^--([a-z0-9-]+)\s*:\s*(.+)$/i)
      if (!m || !(KEYS as readonly string[]).includes(m[1])) { ignored.push(l.slice(0, 24)); return }
      const key = m[1] as ThemeKey
      const v = m[2].trim()
      if (key === 'radius' ? !/^\d{1,2}px$/.test(v) : !COLOR.test(v)) { ignored.push('--' + key); return }
      theme[key] = v
    })
  return { theme, ignored }
}

export const BANNERS: [string, string][] = [
  ['Rayures', 'repeating-linear-gradient(135deg,#ff6b4a 0 18px,#e8573a 18px 36px)'],
  ['Aube', 'linear-gradient(120deg,#ff7a3d,#ff6fa8 55%,#ffd36b)'],
  ['Points', 'radial-gradient(circle,#38e1ff 2px,transparent 3px) 0 0/16px 16px,#0f2b3a'],
  ['Forêt', 'linear-gradient(160deg,#1f6b45,#3fbf7f)'],
  ['Grille', 'linear-gradient(#ffffff22 1px,transparent 1px) 0 0/20px 20px,linear-gradient(90deg,#ffffff22 1px,transparent 1px) 0 0/20px 20px,#2b2f3a'],
  ['Braise', 'linear-gradient(180deg,#3d1a0d,#ff7a3d)'],
]

export const PRESETS: [string, string, number[]][] = [
  ['fiscord', 'Fiscord', [0.2, 0.8, 0.2, 1]],
  ['lin', 'Linéaire', [0, 0, 1, 1]],
  ['doux', 'Douce', [0.25, 0.1, 0.25, 1]],
  ['rebond', 'Rebond', [0.34, 1.56, 0.64, 1]],
  ['snap', 'Snap', [0.9, 0, 0.1, 1]],
  ['ressort', 'Ressort', [0.5, 1.8, 0.4, 0.8]],
  ['lent', 'Démarrage lent', [0.7, 0, 0.84, 0]],
]

/** Luminance relative (WCAG) d'une couleur #rgb/#rrggbb ; null si non lisible. */
export function luminance(c: string): number | null {
  const m = c.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i)
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const isLight = (bg: string) => (luminance(bg) ?? 0) > 0.4
export function contrast(a: string, b: string): number | null {
  const la = luminance(a), lb = luminance(b)
  if (la === null || lb === null) return null
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

// ---------- Dégradés (éditeur multi-arrêts) et couleurs dérivées
export type GradKind = 'linear' | 'radial' | 'conic'
export interface Grad { type: GradKind; angle: number; stops: { c: string; p: number }[] }

export function gradCss(g: Grad): string {
  const st = [...g.stops].sort((a, b) => a.p - b.p).map((s) => `${s.c} ${Math.round(s.p)}%`).join(',')
  if (g.type === 'radial') return `radial-gradient(circle at 50% 50%,${st})`
  if (g.type === 'conic') return `conic-gradient(from ${g.angle}deg at 50% 50%,${st})`
  return `linear-gradient(${g.angle}deg,${st})`
}
const g = (type: GradKind, angle: number, ...cs: string[]): Grad =>
  ({ type, angle, stops: cs.map((c, i) => ({ c, p: cs.length > 1 ? (i / (cs.length - 1)) * 100 : 0 })) })
export const GRADS: [string, Grad][] = [
  ['Corail', g('linear', 120, '#ff6b4a', '#ff9a6b', '#ffd36b')],
  ['Aube', g('linear', 120, '#ff7a3d', '#ff6fa8', '#ffd36b')],
  ['Lagon', g('linear', 160, '#0f2b3a', '#1f8a8a', '#6fd3c1')],
  ['Forêt', g('linear', 160, '#1f6b45', '#3fbf7f')],
  ['Braise', g('linear', 180, '#3d1a0d', '#ff7a3d')],
  ['Nuit', g('radial', 0, '#2a2e39', '#0d0e12')],
  ['Tournesol', g('conic', 0, '#ffd36b', '#ff6b4a', '#ffd36b')],
  ['Menthe', g('linear', 45, '#b5e07a', '#6fd3c1')],
]
export const DEFAULT_GRAD: Grad = GRADS[0][1]
export const gradColors = (x: Grad) => [...x.stops].sort((a, b) => a.p - b.p).map((s) => s.c)

const hex6 = (c: string) => {
  const m = c.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i)
  if (!m) return null
  return m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]
}
/** Change la saturation d'une couleur #hex (f = 1 : inchangée). Les autres formats passent tels quels. */
export function saturate(c: string, f: number): string {
  const h = hex6(c)
  if (!h || f === 1) return c
  const [r, gg, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
  const l = 0.299 * r + 0.587 * gg + 0.114 * b
  const x = (v: number) => Math.max(0, Math.min(255, Math.round(l + (v - l) * f))).toString(16).padStart(2, '0')
  return '#' + x(r) + x(gg) + x(b)
}
/** Texte lisible sur une couleur d'accent. */
export const onColor = (c: string) => ((luminance(c) ?? 0) > 0.45 ? '#15171e' : '#ffffff')
/** Mélange deux couleurs #hex (t = 0 : a, 1 : b). */
export function mix(a: string, b: string, t: number): string {
  const ha = hex6(a), hb = hex6(b)
  if (!ha || !hb) return a
  return '#' + [0, 2, 4].map((i) => Math.round(parseInt(ha.slice(i, i + 2), 16) * (1 - t) + parseInt(hb.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')
}
