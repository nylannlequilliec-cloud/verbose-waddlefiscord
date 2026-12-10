// Description des réglages (Paramètres) : sert à l'affichage ET à la recherche.
import type { Prefs, SetTab } from '../../lib/store.svelte'

export type Row = { l: string; h?: string; kw?: string; when?: () => boolean } & (
  | { t: 'sw'; k: keyof Prefs; set?: (v: boolean) => void; inv?: boolean }
  | { t: 'seg'; k: keyof Prefs; o: [string, string][]; set?: (v: string) => void }
  | { t: 'range'; k: keyof Prefs; min: number; max: number; step: number; u: string; set?: (v: number) => void }
  | { t: 'block'; b: string; wide?: boolean }
)
export interface Group { tab: SetTab; title: string; desc?: string; wide?: boolean; rows: Row[] }
