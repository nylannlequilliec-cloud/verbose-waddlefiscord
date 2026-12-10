<script lang="ts">
  // Sélecteur de GIF : tendances, recherche (attend qu'on arrête de taper), mosaïque animée. Un clic envoie le GIF.
  import { onMount } from 'svelte'
  import { app } from '../lib/store.svelte'
  import { ApiError, type Gif } from '../lib/api'

  let { pick }: { pick: (g: Gif) => void } = $props()

  let q = $state('')
  let list = $state<Gif[] | null>(null)
  let err = $state('')
  let input = $state<HTMLInputElement>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let seq = 0

  async function load(text: string) {
    const n = ++seq
    err = ''
    try {
      const r = await app.gifs(text.trim())
      if (n === seq) list = r
    } catch (x) {
      if (n !== seq) return
      list = []
      const s = (x as ApiError).status
      err = s === 503 || s === 404 ? 'Les GIFs ne sont pas activés sur ce serveur (il faut une clé GIF côté serveur).' : (x as Error).message
    }
  }
  function onInput() {
    clearTimeout(timer)
    timer = setTimeout(() => load(q), 350)
  }
  onMount(() => {
    load('')
    // Sur téléphone, on ne fait pas surgir le clavier tout de suite.
    if (!matchMedia('(pointer: coarse)').matches) input?.focus()
    return () => clearTimeout(timer)
  })
  const src = (u: string) => (u.startsWith('/') ? app.mediaBase + u : u)
  const loaded = (e: Event) => (e.currentTarget as HTMLElement).classList.add('ok')
</script>

<div class="gp" role="dialog" aria-label="Choisir un GIF">
  <div class="sbar nofocus">
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
    <input bind:this={input} bind:value={q} oninput={onInput} placeholder="Chercher un GIF" aria-label="Chercher un GIF" enterkeyhint="search" />
  </div>
  <div class="hd">{q.trim() ? `Résultats pour « ${q.trim()} »` : 'Tendances'}</div>
  <div class="scroll">
    {#if err}
      <p class="gmsg">{err}</p>
    {:else if !list}
      <div class="mason">{#each { length: 8 } as _, i (i)}<span class="ph" style:height="{90 + ((i * 37) % 70)}px"></span>{/each}</div>
    {:else if !list.length}
      <p class="gmsg">Aucun GIF trouvé. Essaie un autre mot !</p>
    {:else}
      <div class="mason">
        {#each list as g, i (g.id)}
          <button type="button" class="gif" style:aspect-ratio={g.width && g.height ? `${g.width} / ${g.height}` : '4 / 3'} style:--i={Math.min(i, 12)} onclick={() => pick(g)} title={g.title} aria-label={g.title || 'GIF'}>
            <img src={src(g.url)} alt="" loading="lazy" decoding="async" onload={loaded} />
          </button>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .gp { position: absolute; right: 10px; bottom: calc(100% + 6px); z-index: 6; width: 440px; max-width: calc(100vw - 20px); height: min(440px, 62dvh); display: flex; flex-direction: column; border-radius: 16px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 -14px 44px rgba(0, 0, 0, .45); overflow: hidden; transform-origin: bottom right; animation: gpIn calc(.42s * var(--spd)) var(--ease) both }
  .sbar { display: flex; align-items: center; gap: 8px; margin: 10px 10px 4px; padding: 0 12px; height: 40px; border-radius: 11px; background: var(--bg); border: 1px solid var(--field); color: var(--muted) }
  .sbar:focus-within { border-color: var(--accent) }
  .sbar input { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; color: var(--text); font: 15px Inter, sans-serif }
  .hd { padding: 4px 14px 6px; font: 700 11px Inter, sans-serif; text-transform: uppercase; letter-spacing: .05em; color: var(--muted) }
  .scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 10px 10px; overscroll-behavior: contain }
  .mason { column-count: 2; column-gap: 6px }
  .gif, .ph { display: block; width: 100%; margin-bottom: 6px; break-inside: avoid; border-radius: 10px; background: var(--surface2) }
  .ph { animation: pulse 1.2s ease-in-out infinite alternate }
  .gif { position: relative; padding: 0; border: 0; overflow: hidden; cursor: pointer; animation: up calc(.45s * var(--spd)) var(--ease) both; animation-delay: calc(var(--i) * 30ms * var(--spd)); transition: transform calc(.25s * var(--spd)) var(--ease), box-shadow .25s }
  .gif img { display: block; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity calc(.4s * var(--spd)) ease }
  .gif img:global(.ok) { opacity: 1 }
  .gif:active { transform: scale(.95) }
  .gmsg { margin: 30px 16px; text-align: center; color: var(--muted); font-size: 14px; line-height: 1.5 }
  @media (hover: hover) { .gif:hover { transform: scale(1.04); box-shadow: 0 0 0 2px var(--accent), 0 10px 24px rgba(0, 0, 0, .4); z-index: 1 } }
  @media (min-width: 700px) { .mason { column-count: 3 } }
  @media (max-width: 600px) { .gp { left: 6px; right: 6px; width: auto; max-width: none } }
  @keyframes gpIn { from { opacity: 0; transform: translateY(18px) scale(.94) } to { opacity: 1; transform: none } }
  @keyframes pulse { from { opacity: .45 } to { opacity: 1 } }
</style>
