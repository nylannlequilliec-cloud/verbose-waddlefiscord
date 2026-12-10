<script lang="ts">
  import { app, touch, keyName, type Prefs } from '../lib/store.svelte'
  import { PRESETS } from '../lib/theme'
  import { askPermission } from '../lib/notify'
  import { desktop, windows, autostart } from '../lib/desktop'
  import MicSettings from '../components/MicSettings.svelte'
  import { updater } from '../lib/update.svelte'
  let checking = $state(false)
  async function checkNow() { checking = true; await updater.check(); checking = false; app.toast(updater.next ? `Version ${updater.next} disponible` : 'Tu as la dernière version') }

  type Item = { k: keyof Prefs; label: string; hint: string; type: 't' | 's' | 'r'; min?: number; max?: number; step?: number; unit?: string; opts?: [string, string][] }
  // « soon » : réglage enregistré mais pas encore branché (arrive avec la fonction concernée).
  const SECTIONS: { title: string; desc: string; soon?: boolean; items: Item[] }[] = [
    { title: 'Apparence', desc: "Taille, forme et densité de l'interface.", items: [
      { k: 'scale', label: "Échelle de l'interface", hint: 'Agrandit ou réduit tout le contenu', type: 'r', min: 80, max: 130, step: 5, unit: '%' },
      { k: 'radius', label: 'Arrondi des coins', hint: 'Cartes, panneaux et bulles', type: 'r', min: 0, max: 28, step: 1, unit: 'px' },
      { k: 'startScreen', label: 'Écran au démarrage', hint: 'Onglet ouvert au lancement', type: 's', opts: [['dis', 'Discussion'], ['con', 'Contacts'], ['com', 'Communautés']] },
    ] },
    { title: 'Discussion', desc: 'Affichage et envoi des messages.', items: [
      { k: 'avatars', label: 'Afficher les avatars', hint: 'À côté de chaque message', type: 't' },
      { k: 'typing', label: 'Indicateur « écrit… »', hint: "Montrer quand quelqu'un écrit", type: 't' },
      { k: 'h24', label: 'Heure sur 24 h', hint: '21:04 au lieu de 9:04 PM', type: 't' },
      { k: 'enter', label: 'Envoyer avec Entrée', hint: 'Maj + Entrée pour un retour à la ligne', type: 't' },
    ] },
    { title: 'Appels', desc: 'Micro, sortie son et réglages de la voix.', items: [
      { k: 'noise', label: 'Suppression du bruit', hint: 'Clavier, ventilo… (au prochain appel)', type: 't' },
      { k: 'echo', label: "Annulation d'écho", hint: 'Utile sans casque (au prochain appel)', type: 't' },
      { k: 'outVol', label: 'Volume des autres', hint: 'Ce que tu entends', type: 'r', min: 0, max: 100, step: 5, unit: '%' },
    ] },
    ...(desktop ? [{ title: 'Ordinateur', desc: windows ? 'Fiscord sur Windows : fenêtre et démarrage.' : 'Fiscord sur ton ordinateur : fenêtre et démarrage.', items: [
      { k: 'closeTray', label: 'Fermer = réduire dans la barre des tâches', hint: 'Le × garde Fiscord ouvert près de l\'heure (messages et appels continuent). Clic droit sur l\'icône > Quitter pour fermer vraiment.', type: 't' },
    ] as Item[] }] : []),
    { title: 'Notifications', desc: 'Quand un message arrive et que tu regardes ailleurs.', items: [
      { k: 'notifs', label: 'Notifications', hint: "Sur l'ordinateur et le téléphone (statut « Ne pas déranger » = silence)", type: 't' },
      { k: 'sounds', label: 'Sons', hint: 'Petit son à chaque nouveau message', type: 't' },
    ] },
    { title: 'Accessibilité', desc: "Confort de lecture et d'utilisation.", items: [
      { k: 'focusRing', label: 'Contour de focus', hint: 'Navigation au clavier', type: 't' },
      { k: 'bigTargets', label: 'Grandes cibles', hint: 'Boutons plus gros au tactile', type: 't' },
    ] },
  ]
  const ANIMS: [string, number][] = [["Changement d'écran", 380], ['Cartes', 450], ['Communautés', 500], ['Navbar', 450], ["Dock d'appel", 500], ['Messages', 300]]

  let pvDur = $state(600)
  let flip = $state(false)
  const bz = $derived(app.look.bz)
  const easeStr = $derived(`cubic-bezier(${bz.join(',')})`)
  function setBz(i: number, v: number) { const b = bz.slice(); b[i] = Math.round(v * 100) / 100; app.look.bz = b; app.look.preset = 'perso' }
  function setP(k: keyof Prefs, v: unknown) {
    (app.prefs as Record<string, unknown>)[k] = v
    if (k === 'notifs' && v) askPermission()
    if (k === 'outVol') app.setOutVol(v as number)
  }

  // --- Appuyer pour parler : choix de la touche
  let capturing = $state(false)
  function startCapture() { capturing = true; app.capturingKey = true }
  function stopCapture() { capturing = false; app.capturingKey = false }
  $effect(() => stopCapture)
  function captureKey(e: KeyboardEvent) {
    if (!capturing) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') { stopCapture(); return }
    app.prefs.pttKey = e.code
    app.prefs.pttName = e.key.length === 1 && e.key !== ' ' ? e.key.toUpperCase() : keyName(e.code)
    stopCapture()
  }
  /** Touches que le système sait écouter quand Fiscord est en arrière-plan (pas Maj/Ctrl/Alt seules). */
  const globalOk = $derived(/^(Key[A-Z]|Digit\d|F\d{1,2}|Numpad\w+|NumLock|Backquote|Backslash|Bracket(Left|Right)|Comma|Equal|Minus|Period|Quote|Semicolon|Slash|Space|Tab|CapsLock|Insert|Delete|Home|End|Page(Up|Down)|Pause|ScrollLock|PrintScreen|Arrow\w+)$/.test(app.prefs.pttKey))

  // --- Lancement au démarrage (lu dans le système, pas dans les réglages de l'app)
  let auto = $state<boolean | null>(null)
  if (desktop) autostart().then((v) => (auto = v))
  async function toggleAuto() {
    const want = !auto
    const got = await autostart(want)
    if (got === null) app.toast('Impossible de changer le lancement au démarrage')
    else auto = got
  }
</script>

<svelte:window onkeydowncapture={captureKey} />

<section class="scr" style="display:flex;flex-direction:column;gap:16px">
  <h1 style="margin:0;font:700 26px 'Space Grotesk',sans-serif">Paramètres</h1>
  <div class="card flat" style="padding:18px;display:flex;flex-direction:column;gap:16px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
      <div><h2 style="margin:0;font-size:18px">Studio d'animations</h2><p style="margin:4px 0 0;font-size:13px;color:var(--muted)">La courbe de vitesse et la vitesse s'appliquent à toute l'app, en direct.</p></div>
      <span style="display:flex;align-items:center;gap:10px;font-size:14px;font-weight:600">Animations<button class="sw" class:on={app.prefs.anim} role="switch" aria-checked={app.prefs.anim} aria-label="Activer les animations" onclick={() => (app.prefs.anim = !app.prefs.anim)}></button></span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      {#each PRESETS as [id, label, v] (id)}<button class="pill" class:on={app.look.preset === id} onclick={() => { app.look.preset = id; app.look.bz = v.slice(); flip = !flip }}>{label}</button>{/each}
    </div>
    <div style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start">
      <div style="flex:0 0 260px;background:var(--bg);border:1px solid var(--border);border-radius:14px;padding:10px">
        <svg viewBox="-12 -82 224 364" width="240" height="390" role="img" aria-label="Courbe de vitesse {easeStr}" style="display:block;max-width:100%;height:auto">
          <rect x="0" y="0" width="200" height="200" fill="none" stroke="var(--border)" stroke-width="1"></rect>
          <line x1="0" y1="100" x2="200" y2="100" stroke="var(--border)" stroke-dasharray="3 4"></line>
          <line x1="100" y1="0" x2="100" y2="200" stroke="var(--border)" stroke-dasharray="3 4"></line>
          <line x1="0" y1="200" x2={bz[0] * 200} y2={200 - bz[1] * 200} stroke="var(--muted)" stroke-width="1.5"></line>
          <line x1="200" y1="0" x2={bz[2] * 200} y2={200 - bz[3] * 200} stroke="var(--muted)" stroke-width="1.5"></line>
          <path d="M0,200 C{bz[0] * 200},{200 - bz[1] * 200} {bz[2] * 200},{200 - bz[3] * 200} 200,0" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round"></path>
          <circle cx={bz[0] * 200} cy={200 - bz[1] * 200} r="7" fill="var(--text)"></circle>
          <circle cx={bz[2] * 200} cy={200 - bz[3] * 200} r="7" fill="var(--text)"></circle>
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
  <div class="g-set">
    {#each SECTIONS as sec, si (sec.title)}
      <div class="card flat it" style="animation-delay:{si * 60}ms;padding:16px 18px 8px;opacity:{sec.soon ? 0.6 : 1}">
        <h2 style="margin:0;font-size:16px">{sec.title}</h2>
        <p style="margin:4px 0 8px;font-size:13px;color:var(--muted)">{sec.desc}</p>
        {#if sec.title === 'Appels'}
          <MicSettings />
          <div class="row">
            <span class="lab"><b>Mode du micro</b><small>{app.prefs.ptt ? 'On ne t\'entend que quand tu tiens la touche.' : 'Ta voix part dès que tu parles.'}</small></span>
            <span class="segs">
              <button class="seg" class:on={!app.prefs.ptt} aria-pressed={!app.prefs.ptt} onclick={() => (app.prefs.ptt = false)}>Détection vocale</button>
              <button class="seg" class:on={app.prefs.ptt} aria-pressed={app.prefs.ptt} onclick={() => (app.prefs.ptt = true)}>Appuyer pour parler</button>
            </span>
          </div>
          {#if app.prefs.ptt}
            <div class="row">
              <span class="lab"><b>Touche pour parler</b>
                <small>{!globalOk ? 'Cette touche ne marche que quand Fiscord est au premier plan.'
                  : desktop ? 'Marche aussi en jeu. Pendant un appel, hors de Fiscord, cette touche est réservée à Fiscord : choisis-en une que le jeu n\'utilise pas.'
                    : 'Marche quand Fiscord est au premier plan.'}</small></span>
              <button class="btn key" class:cap={capturing} onclick={() => (capturing ? stopCapture() : startCapture())} onblur={stopCapture} aria-live="polite">
                {capturing ? 'Appuie sur une touche… (Échap : annuler)' : app.prefs.pttName || keyName(app.prefs.pttKey)}
              </button>
            </div>
          {/if}
        {/if}
        {#each sec.items.filter((x) => !(touch && x.k === 'enter')) as it (it.k)}
          {@const v = app.prefs[it.k]}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;border-top:1px solid var(--border);padding:6px 0">
            <span style="display:flex;flex-direction:column;min-width:0"><span style="font-size:14px;font-weight:600">{it.label}</span><span style="font-size:12px;color:var(--muted)">{it.hint}</span></span>
            {#if it.type === 't'}<button class="sw" class:on={!!v} role="switch" aria-checked={!!v} aria-label={it.label} onclick={() => setP(it.k, !v)}></button>{/if}
            {#if it.type === 's'}<span style="display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px;flex-shrink:0">{#each it.opts ?? [] as [ov, ol] (ov)}<button class="seg" class:on={v === ov} onclick={() => setP(it.k, ov)}>{ol}</button>{/each}</span>{/if}
            {#if it.k === 'closeTray' && !app.trayOk}<span style="font-size:12px;color:var(--muted)">Indisponible ici</span>{/if}
            {#if it.type === 'r'}<span style="display:flex;align-items:center;gap:8px;flex-shrink:0"><input type="range" min={it.min} max={it.max} step={it.step} value={v} oninput={(e) => setP(it.k, parseFloat(e.currentTarget.value))} aria-label={it.label} style="width:130px"><span style="font:12px 'JetBrains Mono',monospace;min-width:48px;text-align:right">{v}{it.unit}</span></span>{/if}
          </div>
        {/each}
        {#if sec.title === 'Ordinateur' && auto !== null}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;border-top:1px solid var(--border);padding:6px 0">
            <span style="display:flex;flex-direction:column;min-width:0"><span style="font-size:14px;font-weight:600">Lancer au démarrage {windows ? 'de Windows' : 'de l\'ordinateur'}</span><span style="font-size:12px;color:var(--muted)">Fiscord s'ouvre réduit dans la barre des tâches, prêt à recevoir messages et appels</span></span>
            <button class="sw" class:on={auto} role="switch" aria-checked={auto} aria-label="Lancer au démarrage" onclick={toggleAuto}></button>
          </div>
        {/if}
      </div>
    {/each}
  </div>
  {#if updater.version}
    <p style="margin:0;font-size:13px;color:var(--muted);display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      Fiscord {updater.version}
      {#if updater.next}<button class="btn" onclick={() => updater.install()} style="background:#2f9e5c;color:#fff">Installer la version {updater.next}</button>
      {:else}<button class="btn" onclick={checkNow} disabled={checking} style="background:var(--surface2);color:var(--text)">{checking ? 'Recherche…' : 'Vérifier les mises à jour'}</button>{/if}
      {#if updater.error}<span role="alert" style="color:var(--danger)">{updater.error}</span>{/if}
    </p>
  {/if}
</section>

<style>
  .row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;border-top:1px solid var(--border);padding:6px 0;flex-wrap:wrap}
  .lab{display:flex;flex-direction:column;min-width:0;flex:1 1 180px}
  .lab b{font-size:14px}
  .lab small{font-size:12px;color:var(--muted)}
  .segs{display:flex;gap:4px;background:var(--bg);padding:4px;border-radius:12px;flex-shrink:0;flex-wrap:wrap}
  .btn.key{min-width:64px;background:var(--surface2);color:var(--text);font:700 14px 'JetBrains Mono',monospace;transition:background calc(.2s*var(--spd)) var(--ease),transform calc(.2s*var(--spd)) var(--ease)}
  .btn.key.cap{background:var(--accent);color:var(--on-accent);font:600 13px Inter,sans-serif;animation:capt 1.2s var(--ease) infinite}
  @keyframes capt{0%,100%{transform:none}50%{transform:scale(1.04)}}
</style>
