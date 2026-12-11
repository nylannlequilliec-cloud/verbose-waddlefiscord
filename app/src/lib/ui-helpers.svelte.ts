// Petits outils d'interface partagés par les écrans :
// - couches (menus, panneaux, confirmations) qui se ferment au clic à côté et avec Échap, la plus récente d'abord ;
// - boîte de confirmation non bloquante (« Expulser Bob ? ») ;
// - animations en boucle mises en pause quand la fenêtre n'est pas au premier plan ;
// - nombre de non-lus d'une discussion au moment où on l'ouvre (séparateur « Nouveaux messages ») ;
// - pluriels (« 1 membre », « 3 membres »).
import { app } from './store.svelte'

const browser = typeof window !== 'undefined'

// ---------- animations en boucle : pause quand la fenêtre n'a pas le focus ou est cachée
// La classe `idle` sur <html> met en pause les pulsations, le néon, les étincelles… (voir app.css).
// On part du principe que la fenêtre est au premier plan : seul un vrai « blur » met en pause.
if (browser) {
  const root = document.documentElement
  const set = (idle: boolean) => root.classList.toggle('idle', idle)
  addEventListener('blur', () => set(true))
  addEventListener('focus', () => set(document.hidden))
  // Un clic ou une touche veut dire que la fenêtre est active (au cas où « focus » n'arrive pas).
  addEventListener('pointerdown', () => { if (root.classList.contains('idle')) set(document.hidden) }, true)
  document.addEventListener('visibilitychange', () => set(document.hidden || !document.hasFocus()))
  set(document.hidden)
}

// ---------- couches qui se referment toutes seules
// À poser sur l'élément qui contient le bouton ET le menu (pour que re-cliquer sur le bouton ne rouvre pas aussitôt) :
//   <div use:layer={{ open: menu, close: () => (menu = false) }}> <button aria-expanded={menu}/> {#if menu}…{/if} </div>
// Clic à côté : ferme les couches ouvertes après celle où l'on clique (ou toutes si on clique ailleurs).
// Échap : ferme seulement la plus récente (une confirmation avant le menu qui l'a ouverte).
export type LayerOpts = {
  open: boolean
  close: () => void
  /** Fermer aussi quand la fenêtre perd le focus (petits menus). */
  blur?: boolean
  /** Élément qui reprend le focus après Échap (sinon le bouton [aria-expanded] de la couche). */
  ret?: HTMLElement | null
}
type Layer = { node: HTMLElement; o: LayerOpts }
const stack: Layer[] = []

export function layer(node: HTMLElement, opts: LayerOpts) {
  const me: Layer = { node, o: opts }
  const sync = () => {
    const i = stack.indexOf(me)
    if (me.o.open && i < 0) stack.push(me)
    else if (!me.o.open && i >= 0) stack.splice(i, 1)
  }
  sync()
  return {
    update(n: LayerOpts) { me.o = n; sync() },
    destroy() { const i = stack.indexOf(me); if (i >= 0) stack.splice(i, 1) },
  }
}

/** Garde un menu flottant (position: fixed, top en px) dans l'écran : le remonte s'il dépasse en bas. */
export function fitY(node: HTMLElement, _key?: unknown) {
  let raf = 0
  const fit = () => {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      const h = node.offsetHeight
      const top = parseFloat(node.style.top) || node.getBoundingClientRect().top
      if (top + h > innerHeight - 8) node.style.top = Math.max(8, innerHeight - h - 8) + 'px'
    })
  }
  fit()
  const ro = new ResizeObserver(fit)
  ro.observe(node)
  addEventListener('resize', fit)
  return {
    update() { fit() },
    destroy() { cancelAnimationFrame(raf); ro.disconnect(); removeEventListener('resize', fit) },
  }
}

if (browser) {
  addEventListener('pointerdown', (e) => {
    if (!stack.length) return
    const t = e.target as Node
    let keep = -1
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].node.contains(t)) { keep = i; break }
    for (const l of stack.slice(keep + 1)) l.o.close()
  }, true)
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !stack.length) return
    const top = stack[stack.length - 1]
    e.preventDefault()
    e.stopPropagation()
    const inside = top.node.contains(document.activeElement)
    top.o.close()
    if (inside || top.o.ret) (top.o.ret ?? top.node.querySelector<HTMLElement>('[aria-expanded]'))?.focus()
  }, true)
  addEventListener('blur', () => { for (const l of stack.slice()) if (l.o.blur) l.o.close() })
}

// ---------- confirmation non bloquante
export type Ask = { title: string; text?: string; ok: string; danger?: boolean }
export const confirmBox = $state<{ cur: (Ask & { resolve: (v: boolean) => void; from: HTMLElement | null }) | null }>({ cur: null })

/** Demande une confirmation (carte en bas de l'écran, Échap ou clic à côté = annuler). */
export function ask(o: Ask): Promise<boolean> {
  confirmBox.cur?.resolve(false)
  const from = browser ? (document.activeElement as HTMLElement | null) : null
  return new Promise((resolve) => { confirmBox.cur = { ...o, resolve, from } })
}
export function answer(v: boolean) {
  const c = confirmBox.cur
  if (!c) return
  confirmBox.cur = null
  c.resolve(v)
  // Le focus revient là où il était (si l'élément existe encore).
  if (c.from?.isConnected) c.from.focus()
}

// ---------- non-lus au moment d'ouvrir une discussion
// Ouvrir une discussion remet son compteur à zéro tout de suite : on retient le dernier compteur non nul.
const lastUnread: Record<string, number> = {}
if (browser) {
  $effect.root(() => {
    $effect(() => {
      for (const c of app.convs) if (c.unread > 0) lastUnread[c.id] = c.unread
      for (const g of app.guilds) for (const ch of g.channels) if (ch.conversation_id && ch.unread > 0) lastUnread[ch.conversation_id] = ch.unread
    })
  })
}
/** Nombre de messages non lus qu'avait la discussion avant qu'on l'ouvre (et l'oublie). */
export function takeUnread(conv: string): number {
  const n = lastUnread[conv] ?? 0
  delete lastUnread[conv]
  return n
}

// ---------- texte
/** « 1 membre », « 0 membre », « 3 membres » (en français, 0 et 1 sont au singulier). */
export const plural = (n: number, one: string, many = one + 's') => `${n} ${n > 1 ? many : one}`
