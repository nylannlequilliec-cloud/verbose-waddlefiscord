// Profils (lot 2) : types du contrat serveur, décorations / effets intégrés, et le « bac à sable »
// du code perso (HTML/CSS sans JS) affiché dans une <iframe sandbox srcdoc>.
import type { User } from './api'

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible'
/** Statut vu par les autres : « invisible » devient « offline ». */
export type ShownStatus = Exclude<PresenceStatus, 'invisible'> | 'offline' | 'invisible'
export interface CustomStatus { text: string; emoji: string; expires_at: string | null }

/** Bannière : dégradé (couleurs + angle ; `stops`/`shape` en plus pour garder l'éditeur fidèle) ou image envoyée. */
export type Banner =
  | { kind: 'gradient'; colors: string[]; angle: number; stops?: number[]; shape?: 'linear' | 'radial' | 'conic' }
  | { kind: 'image'; upload_id: string; url: string }

export interface Profile extends User {
  bio?: string; pronouns?: string; banner?: Banner | null
  deco?: string; effect?: string
  custom_deco_code?: string; custom_effect_code?: string; custom_banner_code?: string
}
export type ProfilePatch = Partial<{
  bio: string; pronouns: string; avatar_id: string | null; banner: Banner | null; accent: string | null
  deco: string; effect: string; custom_deco_code: string; custom_effect_code: string; custom_banner_code: string
  status: PresenceStatus; custom_status: CustomStatus | null
}>
export interface Upload { id: string; url: string; mime: string; width: number; height: number }

export const STATUS: Record<ShownStatus, [string, string]> = {
  online: ['#5fd08a', 'En ligne'],
  idle: ['#f2c14e', 'Absent'],
  dnd: ['#e5484d', 'Ne pas déranger'],
  invisible: ['#80869a', 'Invisible'],
  offline: ['#6b7080', 'Hors ligne'],
}

/** Décorations d'avatar intégrées (CSS seulement, animées en transform/opacity). */
export const DECOS: [string, string][] = [
  ['none', 'Aucune'], ['neon', 'Anneau néon'], ['orbit', 'Orbite'], ['halo', 'Halo'], ['flames', 'Flammes'],
  ['stars', 'Étoiles'], ['aurora', 'Aurore'], ['frost', 'Givre'], ['ears', 'Oreilles de chat'], ['custom', 'Mon code'],
]
/** Effets de profil intégrés (particules en CSS, 12 max). */
export const EFFECTS: [string, string][] = [
  ['none', 'Aucun'], ['spark', 'Étincelles'], ['aurora', 'Aurore'], ['snow', 'Neige'], ['embers', 'Braises'],
  ['confetti', 'Confettis'], ['bubbles', 'Bulles'], ['twinkle', 'Scintillement'], ['hearts', 'Cœurs'], ['custom', 'Mon code'],
]

export const MAX_CODE = 8192
export const codeSize = (s: string) => new Blob([s]).size

export const TEMPLATES: Record<'deco' | 'effect' | 'banner', string> = {
  deco: `<style>
  /* La zone fait 130 % de l'avatar : l'avatar est au centre. */
  .ring{position:absolute;inset:6%;border-radius:50%;
    border:4px dashed #ff6b4a;animation:t 6s linear infinite}
  @keyframes t{to{transform:rotate(1turn)}}
</style>
<div class="ring"></div>`,
  effect: `<style>
  /* Par-dessus toute la carte de profil. Pas de JavaScript. */
  i{position:absolute;bottom:-10px;width:8px;height:8px;border-radius:50%;
    background:#ffd36b;animation:up 4s ease-in infinite}
  @keyframes up{to{transform:translateY(-110vh);opacity:0}}
</style>
<i style="left:15%"></i><i style="left:45%;animation-delay:1.3s"></i><i style="left:80%;animation-delay:2.6s"></i>`,
  banner: `<style>
  /* Par-dessus la bannière. */
  body{display:grid;place-items:center;font:700 28px system-ui;color:#fff;
    text-shadow:0 2px 12px #0008}
  span{animation:b 2s ease-in-out infinite}
  @keyframes b{50%{transform:translateY(-6px)}}
</style>
<span>✦ salut ✦</span>`,
}

/**
 * Nettoie le code perso avant de le mettre dans srcdoc. L'iframe est de toute façon sans
 * allow-scripts ni allow-same-origin, avec une CSP stricte : ceci est une 2e barrière
 * (pas de JS, pas de requête externe = pas de pistage d'adresse IP, pas de redirection).
 */
export function sanitize(code: string): string {
  const notData = (v: string) => !/^\s*['"]?\s*data:image\//i.test(v) && !/^\s*['"]?#/.test(v)
  return code
    .slice(0, MAX_CODE)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?(<\/script\s*>|$)/gi, '')
    .replace(/<\/?(script|iframe|frame|frameset|object|embed|applet|link|meta|base|form|input|button|textarea|select|portal|audio|video|source|track|noscript|template)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(src|href|xlink:href|srcset|action|formaction|poster|background|ping|data|lowsrc|dynsrc)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
      (m, _a, v: string) => (notData(v.replace(/^["']|["']$/g, '')) ? '' : m))
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*([^)]*)\)/gi, (m, v: string) => (notData(v) ? 'none' : m))
    .replace(/(-webkit-)?image-set\([^)]*\)/gi, (m) => (/(https?:|\/\/)/i.test(m) ? 'none' : m))
    .replace(/javascript:|vbscript:|expression\s*\(/gi, '')
}

/** Document complet pour <iframe sandbox srcdoc> : CSP stricte, fond transparent, rien de cliquable. */
export function srcdoc(code: string): string {
  return '<!doctype html><html><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`
    + '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color-scheme:normal}*{box-sizing:border-box}</style>'
    + '</head><body>' + sanitize(code) + '</body></html>'
}

/** Recadre une image (centre) au ratio voulu et l'encode en WebP ≤ `max` px de large. ratio 0 = garder. */
export async function toWebp(file: Blob, max: number, ratio = 1): Promise<Blob> {
  const bmp = await createImageBitmap(file)
  if (ratio <= 0) ratio = bmp.width / bmp.height
  let sw = bmp.width, sh = bmp.height
  if (sw / sh > ratio) sw = Math.round(sh * ratio)
  else sh = Math.round(sw / ratio)
  const sx = (bmp.width - sw) / 2, sy = (bmp.height - sh) / 2
  const w = Math.min(max, sw), h = Math.round(w / ratio)
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  c.getContext('2d')!.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h)
  bmp.close()
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', 0.86))
  if (!out) throw new Error('Image illisible')
  return out
}
