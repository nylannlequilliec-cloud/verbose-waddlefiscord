// Petits menus qui se referment tout seuls : clic (ou toucher) en dehors, Échap.
// À poser sur l'élément qui contient le bouton ET le menu, pour que re-cliquer sur le bouton
// ne referme pas puis rouvre aussitôt.
//   <span use:dismiss={{ open: menu, close: () => (menu = false) }}> <button/> {#if menu}…{/if} </span>
type Opts = { open: boolean; close: () => void }

export function dismiss(node: HTMLElement, opts: Opts) {
  let o = opts
  const down = (e: PointerEvent) => { if (o.open && !node.contains(e.target as Node)) o.close() }
  const key = (e: KeyboardEvent) => {
    if (!o.open || e.key !== 'Escape') return
    e.stopPropagation()
    o.close()
    // Le focus revient sur le bouton qui a ouvert le menu (clavier).
    if (node.contains(document.activeElement)) node.querySelector<HTMLElement>('[aria-expanded]')?.focus()
  }
  // Phase de capture : rien dans la page ne peut empêcher la fermeture.
  window.addEventListener('pointerdown', down, true)
  window.addEventListener('keydown', key, true)
  // La fenêtre perd le focus (Alt+Tab, autre appli) : on range le menu.
  const blur = () => { if (o.open) o.close() }
  window.addEventListener('blur', blur)
  return {
    update(n: Opts) { o = n },
    destroy() {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', blur)
    },
  }
}

/**
 * Place un menu en position fixe contre son bouton, au-dessus ou en dessous selon la place,
 * pour qu'il ne soit jamais coupé par une zone qui défile (la vue d'appel en est une).
 *   <div class="menu" use:floating={bouton}>…</div>
 */
export function floating(node: HTMLElement, anchor: HTMLElement | undefined) {
  let a = anchor
  const place = () => {
    if (!a || !node.isConnected) return
    // Zoom effectif (Paramètres > Échelle de l'interface) : les positions CSS sont « avant zoom ».
    const z = (node as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
    node.style.position = 'fixed'
    node.style.maxHeight = ''
    const r = a.getBoundingClientRect()
    const m = node.getBoundingClientRect()
    const below = innerHeight - r.bottom - 12
    const above = r.top - 12
    const down = below >= m.height || below > above
    const room = Math.max(140, down ? below : above)
    const h = Math.min(m.height, room)
    if (m.height > room) node.style.maxHeight = room / z + 'px'
    const left = Math.max(8, Math.min(r.left + r.width / 2 - m.width / 2, innerWidth - m.width - 8))
    node.style.left = left / z + 'px'
    node.style.top = (down ? r.bottom + 8 : r.top - 8 - h) / z + 'px'
    node.dataset.side = down ? 'down' : 'up'
  }
  place()
  const ro = new ResizeObserver(place)
  ro.observe(node)
  addEventListener('resize', place)
  addEventListener('scroll', place, true)
  return {
    update(n: HTMLElement | undefined) { a = n; place() },
    destroy() { ro.disconnect(); removeEventListener('resize', place); removeEventListener('scroll', place, true) },
  }
}
