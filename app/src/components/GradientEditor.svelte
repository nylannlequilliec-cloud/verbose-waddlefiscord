<script lang="ts">
  // Éditeur de dégradé : arrêts de couleur déplaçables (glisser), ajout d'un clic sur la barre,
  // linéaire / radial / conique, angle, modèles. Aperçu en direct.
  import { gradCss, GRADS, mix, type Grad, type GradKind } from '../lib/theme'
  let { value = $bindable(), label = 'Dégradé', height = 90 }: { value: Grad; label?: string; height?: number } = $props()

  let sel = $state(0)
  let track = $state<HTMLDivElement>()
  const css = $derived(gradCss(value))
  const bar = $derived(gradCss({ ...value, type: 'linear', angle: 90 }))
  const cur = $derived(value.stops[Math.min(sel, value.stops.length - 1)])

  function set(patch: Partial<Grad>) { value = { ...value, ...patch } }
  function setStop(i: number, patch: Partial<{ c: string; p: number }>) {
    set({ stops: value.stops.map((s, j) => (j === i ? { ...s, ...patch } : s)) })
  }
  const pos = (e: PointerEvent) => {
    const r = track!.getBoundingClientRect()
    return Math.round(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)))
  }
  /** Couleur du dégradé à une position (pour un nouvel arrêt). */
  function colorAt(p: number) {
    const st = [...value.stops].sort((a, b) => a.p - b.p)
    const b = st.findIndex((s) => s.p >= p)
    if (b <= 0) return st[Math.max(0, b)]?.c ?? st[0].c
    const a = st[b - 1], z = st[b]
    return mix(a.c, z.c, (p - a.p) / Math.max(1, z.p - a.p))
  }
  let drag = -1
  function down(e: PointerEvent, i: number) {
    e.stopPropagation()
    sel = i; drag = i
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function move(e: PointerEvent) { if (drag >= 0) setStop(drag, { p: pos(e) }) }
  function up() { drag = -1 }
  function add(e: PointerEvent) {
    if (value.stops.length >= 8) return
    const p = pos(e)
    set({ stops: [...value.stops, { c: colorAt(p), p }] })
    sel = value.stops.length - 1
  }
  function remove() {
    if (value.stops.length <= 2) return
    set({ stops: value.stops.filter((_, j) => j !== sel) })
    sel = 0
  }
  function key(e: KeyboardEvent, i: number) {
    const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (d) { e.preventDefault(); setStop(i, { p: Math.max(0, Math.min(100, value.stops[i].p + d * (e.shiftKey ? 10 : 1))) }) }
    if (e.key === 'Delete' || e.key === 'Backspace') { sel = i; remove() }
  }
  const KINDS: [GradKind, string][] = [['linear', 'Linéaire'], ['radial', 'Radial'], ['conic', 'Conique']]
</script>

<div class="ge">
  <div class="pv" style="background:{css};height:{height}px" role="img" aria-label="Aperçu : {label}"></div>
  <div class="gside">
    <div bind:this={track} class="trk" style="background:{bar}" onpointerdown={add} role="group" aria-label="Arrêts de couleur : clic pour en ajouter, glisser pour déplacer">
      {#each value.stops as s, i (i)}
        <button type="button" class="hd" class:on={i === sel} style="left:{s.p}%;background:{s.c}" aria-label="Arrêt {i + 1} à {s.p} %" title="Glisser · Suppr pour enlever"
          onpointerdown={(e) => down(e, i)} onpointermove={move} onpointerup={up} onpointercancel={up} onkeydown={(e) => key(e, i)} onclick={() => (sel = i)}></button>
      {/each}
    </div>
    <div class="ctl">
      <input type="color" value={cur?.c} oninput={(e) => setStop(sel, { c: e.currentTarget.value })} aria-label="Couleur de l'arrêt">
      <input class="field hex" value={cur?.c} onchange={(e) => { const v = e.currentTarget.value.trim(); if (/^#[0-9a-f]{6}$/i.test(v)) setStop(sel, { c: v }) }} aria-label="Code couleur" maxlength="7">
      <span class="pct">{cur?.p} %</span>
      <button type="button" class="btn sm" onclick={remove} disabled={value.stops.length <= 2}>Enlever</button>
      <button type="button" class="btn sm" onclick={() => set({ stops: value.stops.map((s) => ({ ...s, p: 100 - s.p })) })} title="Inverser le dégradé">⇄</button>
    </div>
    <div class="ctl">
      <span class="segs">{#each KINDS as [k, l] (k)}<button type="button" class="seg" class:on={value.type === k} onclick={() => set({ type: k })}>{l}</button>{/each}</span>
      {#if value.type !== 'radial'}
        <label class="ang"><span>Angle</span><input type="range" min="0" max="360" step="1" value={value.angle} oninput={(e) => set({ angle: +e.currentTarget.value })}><b>{value.angle}°</b></label>
      {/if}
    </div>
    <div class="pre">
      {#each GRADS as [n, g] (n)}<button type="button" class="pz" title={n} aria-label="Modèle {n}" style="background:{gradCss(g)}" onclick={() => { value = structuredClone(g); sel = 0 }}></button>{/each}
    </div>
  </div>
</div>

<style>
  .ge{display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start}
  .pv{flex:1 1 180px;min-width:160px;border-radius:14px;border:1px solid var(--border);transition:background calc(.3s*var(--spd)) var(--ease)}
  .gside{flex:2 1 260px;display:flex;flex-direction:column;gap:10px;min-width:0}
  .trk{position:relative;height:26px;border-radius:999px;border:1px solid var(--border);cursor:copy;margin:0 10px;touch-action:none}
  .hd{position:absolute;top:50%;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5);cursor:grab;padding:0;touch-action:none;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .hd.on{transform:scale(1.25);box-shadow:0 0 0 2px var(--accent),0 2px 8px rgba(0,0,0,.5)}
  .hd:active{cursor:grabbing}
  .ctl{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  input[type=color]{width:44px;height:38px;border:0;padding:0;background:none;cursor:pointer}
  .hex{width:96px;height:38px;font:13px 'JetBrains Mono',monospace}
  .pct{font:12px 'JetBrains Mono',monospace;color:var(--muted);min-width:42px}
  .btn.sm{height:36px;padding:0 12px;background:var(--surface2);color:var(--text)}
  .segs{display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px}
  .ang{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);flex:1 1 160px}
  .ang input{flex:1;min-width:80px}
  .ang b{font:12px 'JetBrains Mono',monospace;color:var(--text);min-width:36px}
  .pre{display:flex;gap:6px;flex-wrap:wrap}
  .pz{width:34px;height:24px;border-radius:8px;border:1px solid var(--border);cursor:pointer;padding:0;transition:transform calc(.2s*var(--spd)) var(--ease)}
  .pz:hover{transform:translateY(-2px) scale(1.08)}
</style>
