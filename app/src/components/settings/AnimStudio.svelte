<script lang="ts">
  // Studio d'animations : courbe de vitesse (cubic-bezier) éditable, vitesse globale, exemples en direct.
  import { app } from '../../lib/store.svelte'
  import { PRESETS } from '../../lib/theme'
  const ANIMS: [string, number][] = [["Changement d'écran", 380], ['Cartes', 450], ['Communautés', 500], ['Navbar', 450], ["Dock d'appel", 500], ['Messages', 300], ['Carte de profil', 420]]
  let pvDur = $state(600)
  let flip = $state(false)
  const bz = $derived(app.look.bz)
  const easeStr = $derived(`cubic-bezier(${bz.join(',')})`)
  function setBz(i: number, v: number) { const b = bz.slice(); b[i] = Math.round(v * 100) / 100; app.look.bz = b; app.look.preset = 'perso' }
  // Glisser les points de contrôle directement sur la courbe.
  let svg = $state<SVGSVGElement>()
  let dragPt = -1
  function ptDown(e: PointerEvent, i: number) { dragPt = i; (e.currentTarget as Element).setPointerCapture(e.pointerId) }
  function ptMove(e: PointerEvent) {
    if (dragPt < 0 || !svg) return
    const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY
    const q = p.matrixTransform(svg.getScreenCTM()!.inverse())
    setBz(dragPt * 2, Math.max(0, Math.min(1, q.x / 200)))
    setBz(dragPt * 2 + 1, Math.max(-0.5, Math.min(2, (200 - q.y) / 200)))
  }
</script>

  <div style="display:flex;flex-direction:column;gap:16px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
      <div><h2 style="margin:0;font-size:18px">Studio d'animations</h2><p style="margin:4px 0 0;font-size:13px;color:var(--muted)">La courbe de vitesse et la vitesse s'appliquent à toute l'app, en direct.</p></div>
      <span style="display:flex;align-items:center;gap:10px;font-size:14px;font-weight:600">Animations<button class="sw" class:on={app.prefs.anim} role="switch" aria-checked={app.prefs.anim} aria-label="Activer les animations" onclick={() => (app.prefs.anim = !app.prefs.anim)}></button></span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      {#each PRESETS as [id, label, v] (id)}<button class="pill" class:on={app.look.preset === id} onclick={() => { app.look.preset = id; app.look.bz = v.slice(); flip = !flip }}>{label}</button>{/each}
    </div>
    <div style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start">
      <div style="flex:0 0 260px;background:var(--bg);border:1px solid var(--border);border-radius:14px;padding:10px">
        <svg bind:this={svg} onpointermove={ptMove} onpointerup={() => (dragPt = -1)} viewBox="-12 -82 224 364" width="240" height="390" role="img" aria-label="Courbe de vitesse {easeStr}" style="display:block;max-width:100%;height:auto">
          <rect x="0" y="0" width="200" height="200" fill="none" stroke="var(--border)" stroke-width="1"></rect>
          <line x1="0" y1="100" x2="200" y2="100" stroke="var(--border)" stroke-dasharray="3 4"></line>
          <line x1="100" y1="0" x2="100" y2="200" stroke="var(--border)" stroke-dasharray="3 4"></line>
          <line x1="0" y1="200" x2={bz[0] * 200} y2={200 - bz[1] * 200} stroke="var(--muted)" stroke-width="1.5"></line>
          <line x1="200" y1="0" x2={bz[2] * 200} y2={200 - bz[3] * 200} stroke="var(--muted)" stroke-width="1.5"></line>
          <path d="M0,200 C{bz[0] * 200},{200 - bz[1] * 200} {bz[2] * 200},{200 - bz[3] * 200} 200,0" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round"></path>
          <circle cx={bz[0] * 200} cy={200 - bz[1] * 200} r="9" fill="var(--text)" style="cursor:grab;touch-action:none" role="presentation" onpointerdown={(e) => ptDown(e, 0)}></circle>
          <circle cx={bz[2] * 200} cy={200 - bz[3] * 200} r="9" fill="var(--text)" style="cursor:grab;touch-action:none" role="presentation" onpointerdown={(e) => ptDown(e, 1)}></circle>
          <text x="0" y="218" fill="var(--muted)" font-size="11">temps</text>
          <text x="200" y="-8" fill="var(--muted)" font-size="11" text-anchor="end">progression</text>
        </svg>
      </div>
      <div style="flex:1 1 260px;display:flex;flex-direction:column;gap:12px;min-width:0">
        {#each [['Point 1 · X', 0, 0, 1], ['Point 1 · Y', 1, -0.5, 2], ['Point 2 · X', 2, 0, 1], ['Point 2 · Y', 3, -0.5, 2]] as [label, i, min, max] (label)}
          <label style="display:grid;grid-template-columns:110px 1fr 48px;align-items:center;gap:10px;font-size:13px;color:var(--muted)">{label}<input type="range" {min} {max} step="0.01" value={bz[i as number]} oninput={(e) => setBz(i as number, parseFloat(e.currentTarget.value))}><span style="font:12px 'JetBrains Mono',monospace;color:var(--text)">{bz[i as number]}</span></label>
        {/each}
        <label style="display:grid;grid-template-columns:110px 1fr 48px;align-items:center;gap:10px;font-size:13px;color:var(--muted)">Vitesse globale<input type="range" min="0.25" max="3" step="0.05" bind:value={app.look.spd}><span style="font:12px 'JetBrains Mono',monospace;color:var(--text)">×{Number(app.look.spd).toFixed(2)}</span></label>
        <label style="display:grid;grid-template-columns:110px 1fr 48px;align-items:center;gap:10px;font-size:13px;color:var(--muted)">Durée de l'exemple<input type="range" min="100" max="2000" step="50" bind:value={pvDur}><span style="font:12px 'JetBrains Mono',monospace;color:var(--text)">{pvDur}ms</span></label>
        <code style="font:13px 'JetBrains Mono',monospace;background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px;overflow-x:auto">{easeStr} · {pvDur} ms</code>
      </div>
      <div style="flex:1 1 280px;display:flex;flex-direction:column;gap:12px;min-width:0">
        <div style="position:relative;height:48px;background:var(--surface2);border-radius:999px"><span style="position:absolute;top:6px;left:{flip ? 'calc(100% - 42px)' : '6px'};width:36px;height:36px;border-radius:50%;background:var(--accent);transition:left {pvDur}ms {easeStr}"></span></div>
        <div style="height:10px;background:var(--surface2);border-radius:999px;overflow:hidden"><span style="display:block;height:100%;width:{flip ? '100%' : '0%'};background:var(--accent);transition:width {pvDur}ms {easeStr}"></span></div>
        <div style="height:96px;display:grid;place-items:center;background:var(--surface2);border-radius:14px;overflow:hidden"><span style="width:120px;height:64px;border-radius:12px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;font-size:13px;font-weight:600;transform:{flip ? 'translateY(0) scale(1)' : 'translateY(24px) scale(.6)'};opacity:{flip ? 1 : 0.2};transition:transform {pvDur}ms {easeStr},opacity {pvDur}ms {easeStr}">Carte</span></div>
        <button class="btn" onclick={() => (flip = !flip)} style="align-self:flex-start;background:var(--accent);color:var(--on-accent)">Rejouer l'exemple</button>
      </div>
    </div>
    <div>
      <h3 style="margin:0 0 8px;font-size:14px">Durées dans l'app avec ce réglage</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        {#each ANIMS as [name, ms] (name)}<span style="padding:8px 12px;border-radius:10px;background:var(--surface2);font-size:13px">{name} <b style="font-family:'JetBrains Mono',monospace">{app.prefs.anim ? Math.round(ms * app.look.spd) : 0} ms</b></span>{/each}
      </div>
    </div>
  </div>
