// Menu contextuel partagé (clic droit, appui long, bouton ⋯) : un seul menu à la fois, affiché par
// components/PopMenu.svelte. Les écrans donnent juste la liste des choix.
import { app } from './store.svelte'

export type MenuEntry =
  | { label: string; icon?: string; danger?: boolean; hint?: string; on?: boolean; run: () => void }
  | { head: string }
  | 'sep'

export const menu = $state<{ open: boolean; x: number; y: number; items: MenuEntry[]; ret: HTMLElement | null; label: string }>({
  open: false, x: 0, y: 0, items: [], ret: null, label: '',
})

/** Ouvre le menu sous un bouton, ou à l'endroit du clic droit / de l'appui long. */
export function openMenu(at: MouseEvent | HTMLElement, items: MenuEntry[], label = 'Options') {
  let x: number, y: number, ret: HTMLElement | null
  if (at instanceof HTMLElement) {
    const r = at.getBoundingClientRect()
    x = r.left; y = r.bottom + 6; ret = at
  } else {
    at.preventDefault()
    // Clic droit : à la souris. Clavier (touche Menu, x = y = 0) : sous l'élément.
    const el = at.currentTarget as HTMLElement | null
    if (!at.clientX && !at.clientY && el) { const r = el.getBoundingClientRect(); x = r.left; y = r.bottom + 6 }
    else { x = at.clientX; y = at.clientY }
    ret = el
  }
  Object.assign(menu, { open: true, x, y, items, ret, label })
}
export function closeMenu() { menu.open = false }

const DURATIONS: [number | null, string][] = [[15, 'Pendant 15 minutes'], [60, 'Pendant 1 heure'], [480, 'Pendant 8 heures'], [1440, 'Pendant 24 heures'], [null, "Jusqu'à ce que je réactive"]]

/** Choix « Rendre muet » pour une discussion, un salon ou un serveur. */
export function muteEntries(id: string): MenuEntry[] {
  if (app.isMuted(id)) return [{ label: 'Réactiver les notifications', icon: 'bell', hint: 'Muet ' + app.muteLabel(id), run: () => app.unmute(id) }]
  return [{ head: 'Rendre muet' }, ...DURATIONS.map(([m, l]): MenuEntry => ({ label: l, run: () => app.mute(id, m) }))]
}
