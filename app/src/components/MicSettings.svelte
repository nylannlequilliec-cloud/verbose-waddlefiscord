<script lang="ts">
  // Paramètres > Appels : choix du micro et de la sortie son, test du micro avec vumètre
  // (comme « Faisons un test » sur Discord) et sensibilité du micro (auto ou seuil manuel).
  import { app } from '../lib/store.svelte'
  import { devices, canPickOutput, micErrorText } from '../lib/devices.svelte'

  let testing = $state(false)
  let starting = $state(false)
  let level = $state(-100)
  let err = $state('')
  let stream: MediaStream | null = null
  let ctx: AudioContext | null = null
  let raf = 0

  const MIN = -80
  const pct = (db: number) => Math.max(0, Math.min(100, ((db - MIN) / -MIN) * 100))
  /** Avec un seuil manuel : est-ce que les autres t'entendraient en ce moment ? */
  const passes = $derived(!app.prefs.gate || level >= app.prefs.gateDb)
  const missing = $derived((kind: 'in' | 'out') => {
    const id = kind === 'in' ? app.prefs.micDevice : app.prefs.outDevice
    return !!id && devices.labeled && !(kind === 'in' ? devices.inputs : devices.outputs).some((d) => d.id === id)
  })

  async function start() {
    stop()
    err = ''
    starting = true
    try {
      const id = devices.pick('in', app.prefs.micDevice)
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: id ? { exact: id } : undefined, noiseSuppression: app.prefs.noiseMode !== 'off', echoCancellation: app.prefs.echo, autoGainControl: app.prefs.agc },
      })
    } catch (e) {
      err = micErrorText((e as Error).name, (e as Error).message)
      starting = false
      return
    }
    devices.refresh() // les noms des appareils sont maintenant visibles
    ctx = new AudioContext()
    const an = ctx.createAnalyser()
    an.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Float32Array(an.fftSize)
    let env = 0
    const loop = () => {
      an.getFloatTimeDomainData(buf)
      let s = 0
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]
      // Montée immédiate, descente douce : la barre ne clignote pas.
      env = Math.max(Math.sqrt(s / buf.length), env * 0.85)
      level = 20 * Math.log10(env + 1e-9)
      raf = requestAnimationFrame(loop)
    }
    loop()
    testing = true
    starting = false
  }

  function stop() {
    cancelAnimationFrame(raf)
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    ctx?.close().catch(() => {})
    ctx = null
    testing = false
    level = -100
  }
  $effect(() => stop)

  function pick(kind: 'in' | 'out', id: string) {
    app.setDevice(kind, id)
    if (kind === 'in' && testing) start()
  }
</script>

<div class="mics">
  <div class="row">
    <label for="dev-in" class="lab"><b>Micro</b><small>Celui qu'on utilise pendant les appels</small></label>
    <select id="dev-in" class="field" value={app.prefs.micDevice} onchange={(e) => pick('in', e.currentTarget.value)}>
      {#if missing('in')}<option value={app.prefs.micDevice}>Micro choisi débranché (celui par défaut en attendant)</option>{/if}
      {#each devices.inputs as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
    </select>
  </div>
  {#if canPickOutput}
    <div class="row">
      <label for="dev-out" class="lab"><b>Sortie son</b><small>Casque ou haut-parleurs</small></label>
      <select id="dev-out" class="field" value={app.prefs.outDevice} onchange={(e) => pick('out', e.currentTarget.value)}>
        {#if missing('out')}<option value={app.prefs.outDevice}>Sortie choisie débranchée (celle par défaut en attendant)</option>{/if}
        {#each devices.outputs as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
      </select>
    </div>
  {/if}
  {#if !devices.labeled}
    <div class="row">
      <span class="lab"><small>Pour voir le nom de tes micros et casques, il faut autoriser le micro une fois.</small>{#if devices.error}<small role="alert" style="color:var(--danger)">{devices.error}</small>{/if}</span>
      <button class="btn" onclick={() => devices.unlock()} style="background:var(--accent);color:var(--on-accent)">Autoriser le micro pour voir la liste</button>
    </div>
  {/if}

  <div class="test">
    <div class="row" style="border:0;padding:0;min-height:0">
      <span class="lab"><b>Tester le micro</b><small>{testing ? 'Parle : la barre bouge avec ta voix.' : 'Vérifie que Fiscord t\'entend bien.'}</small></span>
      <button class="btn" class:on={testing} onclick={() => (testing ? stop() : start())} disabled={starting} aria-pressed={testing}>
        {testing ? 'Arrêter le test' : starting ? 'Ouverture…' : 'Tester le micro'}
      </button>
    </div>
    <div class="meter" role="meter" aria-label="Niveau du micro" aria-valuemin={MIN} aria-valuemax={0} aria-valuenow={Math.round(Math.max(MIN, level))}>
      <span class="lvl" class:pass={testing && passes} style="width:{testing ? pct(level) : 0}%"></span>
      {#if app.prefs.gate}<span class="thr" style="left:{pct(app.prefs.gateDb)}%" title="Seuil"></span>{/if}
    </div>
    {#if err}<p role="alert" class="err">{err}</p>{/if}
  </div>

  <div class="row">
    <span class="lab"><b>Sensibilité automatique</b><small>{app.prefs.gate ? 'Seuil manuel : en dessous, les autres ne t\'entendent pas (clavier, ventilo…).' : 'Fiscord laisse passer ta voix tout seul.'}</small></span>
    <button class="sw" class:on={!app.prefs.gate} role="switch" aria-checked={!app.prefs.gate} aria-label="Sensibilité automatique du micro" onclick={() => app.setGate(!app.prefs.gate)}></button>
  </div>
  {#if app.prefs.gate}
    <div class="row gate">
      <label for="gate-db" class="lab"><b>Seuil</b><small>{app.prefs.gateDb} dB · lance le test pour le régler</small></label>
      <input id="gate-db" type="range" min={MIN} max="0" step="1" value={app.prefs.gateDb} oninput={(e) => app.setGate(true, parseInt(e.currentTarget.value))}>
    </div>
  {/if}
</div>

<style>
  .mics{display:flex;flex-direction:column}
  .row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;border-top:1px solid var(--border);padding:6px 0;flex-wrap:wrap}
  .lab{display:flex;flex-direction:column;min-width:0;flex:1 1 160px}
  .lab b{font-size:14px}
  .lab small{font-size:12px;color:var(--muted)}
  select.field{flex:1 1 200px;max-width:100%;min-width:0;height:42px;cursor:pointer}
  .test{display:flex;flex-direction:column;gap:10px;border-top:1px solid var(--border);padding:10px 0}
  .test .btn{background:var(--surface2);color:var(--text)}
  .test .btn.on{background:var(--accent);color:var(--on-accent)}
  .meter{position:relative;height:12px;border-radius:999px;background:var(--surface2);overflow:hidden}
  .lvl{position:absolute;left:0;top:0;bottom:0;border-radius:999px;background:var(--muted);transition:width .06s linear,background .2s}
  .lvl.pass{background:#3ddc84;box-shadow:0 0 12px rgba(61,220,132,.6)}
  .thr{position:absolute;top:-2px;bottom:-2px;width:3px;margin-left:-1px;background:var(--accent);border-radius:2px;transition:left calc(.2s*var(--spd)) var(--ease)}
  .gate input{flex:1 1 200px}
  .err{margin:0;font-size:13px;color:var(--danger)}
</style>
