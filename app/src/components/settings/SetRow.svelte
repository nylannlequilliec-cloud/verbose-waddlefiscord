<script lang="ts">
  // Une ligne de réglage générique : interrupteur, choix, curseur.
  import { app, type Prefs } from '../../lib/store.svelte'
  import type { Row } from './types'
  let { row }: { row: Exclude<Row, { t: 'block' }> } = $props()
  const v = $derived(app.prefs[row.k])
  function put(x: unknown) {
    const r = row as { set?: (v: unknown) => void }
    if (r.set) r.set(x)
    else (app.prefs as Record<string, unknown>)[row.k as keyof Prefs] = x
  }
  const id = $derived('set-' + String(row.k))
</script>

<div class="srow">
  <span class="lab"><b id={id}>{row.l}</b>{#if row.h}<small>{row.h}</small>{/if}</span>
  {#if row.t === 'sw'}
    {@const on = row.inv ? !v : !!v}
    <button class="sw" class:on role="switch" aria-checked={on} aria-labelledby={id} onclick={() => put(row.inv ? on : !on)}></button>
  {:else if row.t === 'seg'}
    <span class="segs" role="radiogroup" aria-labelledby={id}>{#each row.o as [ov, ol] (ov)}<button class="seg" class:on={v === ov} role="radio" aria-checked={v === ov} onclick={() => put(ov)}>{ol}</button>{/each}</span>
  {:else if row.t === 'range'}
    <span class="rg"><input type="range" min={row.min} max={row.max} step={row.step} value={v as number} oninput={(e) => put(parseFloat(e.currentTarget.value))} aria-labelledby={id}><span class="val">{v}{row.u}</span></span>
  {/if}
</div>
