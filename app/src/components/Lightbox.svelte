<script lang="ts">
  // Visionneuse plein écran : ← → (ou glisser) entre les images, clic = zoom, Échap ou glisser vers le bas = fermer.
  import { layer } from '../lib/ui-helpers.svelte'
  import { openLink } from '../lib/notify'
  import type { MediaItem } from '../lib/media'
  import Icon from './Icon.svelte'

  let { items, index = 0, close }: { items: MediaItem[]; index?: number; close: () => void } = $props()

  // svelte-ignore state_referenced_locally
  let i = $state(index)
  let dir = $state(1)
  let zoom = $state<{ x: number; y: number } | null>(null)
  let drag = $state<{ dx: number; dy: number } | null>(null)
  let start: { x: number; y: number; id: number } | null = null
  let moved = false
  const cur = $derived(items[Math.min(i, items.length - 1)])

  function go(d: number) {
    if (items.length < 2) return
    dir = d
    zoom = null
    i = (i + d + items.length) % items.length
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1) } else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1) }
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 || zoom) return
    start = { x: e.clientX, y: e.clientY, id: e.pointerId }
    moved = false
  }
  function move(e: PointerEvent) {
    if (!start || e.pointerId !== start.id) return
    const dx = e.clientX - start.x, dy = e.clientY - start.y
    if (!moved && Math.hypot(dx, dy) < 8) return
    moved = true
    drag = Math.abs(dx) > Math.abs(dy) ? { dx, dy: 0 } : { dx: 0, dy: Math.max(0, dy) }
  }
  function up() {
    const d = drag
    start = null; drag = null
    if (!d) return
    if (d.dy > 110) close()
    else if (d.dx < -70) go(1)
    else if (d.dx > 70) go(-1)
  }
  function tapImg(e: MouseEvent) {
    e.stopPropagation()
    if (moved) { moved = false; return }
    if (zoom) { zoom = null; return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    zoom = { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }
  }
  function bg() { if (!moved) close() }
</script>

<svelte:window onkeydown={onKey} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="lb" role="dialog" tabindex="-1" aria-modal="true" aria-label="Image {i + 1} sur {items.length}" use:layer={{ open: true, close }}
  onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onclick={bg} {@attach (n) => n.focus()}
  style:--fade={drag ? Math.max(0.35, 1 - drag.dy / 400) : 1}>
  <div class="lbar" onclick={(e) => e.stopPropagation()}>
    <span class="nm" title={cur.name}>{cur.name}</span>
    {#if items.length > 1}<span class="cnt">{i + 1} / {items.length}</span>{/if}
    <button type="button" class="tb wide" onclick={() => openLink(cur.original)}><Icon name="download" size={18} /> <span>Ouvrir l'original</span></button>
    <button type="button" class="tb" onclick={close} aria-label="Fermer" title="Fermer (Échap)"><Icon name="x" size={20} sw={2.4} /></button>
  </div>
  {#key i}
    <div class="stage" style:--d={dir} style:transform={drag ? `translate(${drag.dx}px, ${drag.dy}px) scale(${1 - drag.dy / 1600})` : undefined} class:drag={!!drag}>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <img src={cur.src} alt={cur.name} draggable="false" class:zoom={!!zoom} onclick={tapImg}
        style:transform-origin={zoom ? `${zoom.x}% ${zoom.y}%` : undefined} />
    </div>
  {/key}
  {#if items.length > 1}
    <button type="button" class="nav l" onclick={(e) => { e.stopPropagation(); go(-1) }} aria-label="Image précédente"><Icon name="chev" size={26} sw={2.6} /></button>
    <button type="button" class="nav r" onclick={(e) => { e.stopPropagation(); go(1) }} aria-label="Image suivante"><Icon name="chev" size={26} sw={2.6} /></button>
  {/if}
</div>

<style>
  .lb { outline: 0; position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: rgba(6, 6, 8, calc(.92 * var(--fade))); touch-action: none; animation: lbIn calc(.35s * var(--spd)) ease both; -webkit-user-select: none; user-select: none }
  .lbar { position: absolute; top: 0; left: 0; right: 0; z-index: 2; display: flex; align-items: center; gap: 10px; padding: 10px 12px calc(10px) 18px; padding-top: max(10px, env(safe-area-inset-top)); background: linear-gradient(rgba(0, 0, 0, .6), transparent); color: #fff; animation: dn calc(.5s * var(--spd)) var(--ease) both }
  .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 14px Inter, sans-serif }
  .cnt { font: 600 13px Inter, sans-serif; opacity: .8; padding: 4px 10px; border-radius: 999px; background: rgba(255, 255, 255, .12) }
  .tb { height: 40px; min-width: 40px; padding: 0 10px; border: 0; border-radius: 12px; background: rgba(255, 255, 255, .12); color: #fff; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font: 600 13px Inter, sans-serif; cursor: pointer; transition: background .2s, transform calc(.2s * var(--spd)) var(--ease) }
  .tb:active { transform: scale(.92) }
  .stage { grid-area: 1 / 1; display: grid; place-items: center; width: 100vw; height: 100dvh; animation: lbSlide calc(.5s * var(--spd)) var(--ease) both }
  .stage.drag { animation: none }
  .stage:not(.drag) { transition: transform calc(.3s * var(--spd)) var(--ease) }
  img { max-width: 94vw; max-height: calc(100dvh - 120px); object-fit: contain; border-radius: 10px; box-shadow: 0 30px 80px rgba(0, 0, 0, .6); cursor: zoom-in; transition: transform calc(.4s * var(--spd)) var(--ease) }
  img.zoom { transform: scale(2.2); cursor: zoom-out; border-radius: 0 }
  .nav { position: absolute; top: 50%; z-index: 2; width: 52px; height: 52px; margin-top: -26px; border: 0; border-radius: 50%; background: rgba(255, 255, 255, .12); color: #fff; display: grid; place-items: center; cursor: pointer; transition: background .2s, transform calc(.25s * var(--spd)) var(--ease); animation: fadeIn calc(.6s * var(--spd)) ease both }
  .nav.l { left: 16px }
  .nav.l :global(svg) { transform: rotate(90deg) }
  .nav.r { right: 16px }
  .nav.r :global(svg) { transform: rotate(-90deg) }
  @media (hover: hover) {
    .tb:hover { background: rgba(255, 255, 255, .22) }
    .nav:hover { background: var(--accent); transform: scale(1.1) }
  }
  @media (max-width: 600px) {
    .nav { display: none }
    .tb.wide span { display: none }
  }
  @keyframes lbIn { from { background: rgba(6, 6, 8, 0) } }
  @keyframes fadeIn { from { opacity: 0 } }
  @keyframes lbSlide { from { opacity: 0; transform: translateX(calc(var(--d) * 60px)) scale(.92) } to { opacity: 1; transform: none } }
</style>
