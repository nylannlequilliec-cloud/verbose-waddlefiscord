<script lang="ts">
  // Vue d'un appel en cours : participants (anneau vert quand ils parlent), partage d'écran,
  // et les contrôles (micro + choix des appareils, casque, écran, quitter). Compacte pour laisser la place au chat.
  import { app, canOpenMicSettings } from '../lib/store.svelte'
  import { voice, canShareScreen, QUALITY, type Quality, type StreamInfo } from '../lib/voice.svelte'
  import { devices, canPickOutput } from '../lib/devices.svelte'
  import { dismiss, floating } from '../lib/dismiss'
  import Icon from './Icon.svelte'
  import Avatar from './Avatar.svelte'

  let focus = $state<string | null>(null)
  let pickQ = $state(false)
  let devMenu = $state(false)
  let big = $state(false)
  let stage = $state<HTMLDivElement>()
  let micGrp = $state<HTMLElement>()
  let shareBtn = $state<HTMLElement>()
  let info = $state<StreamInfo | null>(null)
  let myInfo = $state<StreamInfo | null>(null)

  const screens = $derived(voice.tiles.filter((t) => t.screen))
  const mine = $derived(screens.find((t) => t.me) ?? null)
  // Son propre écran n'est pas affiché par défaut (ça coûte de la carte graphique pour rien) :
  // juste une petite carte « Ton écran est partagé », avec de quoi afficher l'aperçu.
  const shown = $derived(
    screens.find((t) => t.id === focus && (!t.me || app.prefs.sharePreview))
      ?? screens.find((t) => !t.me)
      ?? (mine && app.prefs.sharePreview ? mine : null),
  )
  const android = /Android/i.test(navigator.userAgent)

  // Ids seulement : l'effet ne repart pas à chaque rafraîchissement des tuiles (qui parle…).
  const shownId = $derived(shown?.id ?? null)
  const mineId = $derived(mine?.id ?? null)
  // Infos du flux (codec, définition, i/s), relues toutes les 2 s.
  $effect(() => {
    const id = shownId
    const me = mineId
    info = null; myInfo = null
    if (!id && !me) return
    const tick = async () => {
      if (id) info = await voice.screenStats(id)
      if (me && me !== id) myInfo = await voice.screenStats(me)
      else if (me) myInfo = info
    }
    tick()
    const t = setInterval(tick, 2000)
    return () => clearInterval(t)
  })
  const LIMIT: Record<string, string> = { cpu: 'limité par le processeur', bandwidth: 'connexion saturée' }
  /** `mine` : son propre partage, on dit aussi qui encode (carte graphique = léger pour le PC). */
  function fmt(i: StreamInfo | null, mine = false) {
    if (!i || !i.w) return ''
    const enc = mine && i.hw !== undefined ? (i.hw ? 'encodé par la carte graphique' : 'encodé par le processeur') : ''
    return [i.codec, `${i.w}×${i.h}`, `${i.fps} i/s`, i.kbps ? `${(i.kbps / 1000).toFixed(1).replace('.', ',')} Mb/s` : '', enc, i.limit ? LIMIT[i.limit] ?? '' : '']
      .filter(Boolean).join(' · ')
  }

  function screenOf(el: HTMLVideoElement, id: string) {
    let off = voice.attachScreen(id, el)
    return {
      update(n: string) { off(); off = voice.attachScreen(n, el) },
      destroy() { off() },
    }
  }
  async function share(q: Quality) { pickQ = false; await app.shareScreen(true, q) }
  function full() {
    if (document.fullscreenElement) document.exitFullscreen()
    else if (big) big = false
    else stage?.requestFullscreen?.().catch(() => (big = true))
  }
  function openDevices() {
    devMenu = !devMenu
    if (devMenu) devices.refresh()
  }
  function pickDevice(kind: 'in' | 'out', id: string) {
    app.setDevice(kind, id)
    devMenu = false
  }
  const name = (id: string) => app.user(id)?.display_name ?? '…'
  const issueTitle = $derived(({ system: 'Micro bloqué par le système', denied: 'Micro refusé', none: 'Aucun micro', busy: 'Le micro ne démarre pas', other: 'Micro indisponible' })[voice.micIssue?.kind ?? 'other'])
  const issueHint = $derived(
    voice.micIssue?.kind === 'system' ? 'Autorise les applis à utiliser le micro dans les réglages, puis réessaie.'
      : voice.micIssue?.kind === 'denied' ? (android ? 'Autorise le micro pour Fiscord dans les réglages du téléphone.' : 'Réessaie et autorise le micro.')
        : voice.micIssue?.kind === 'busy' ? 'Ferme l\'appli qui l\'utilise, vérifie qu\'il est branché, ou autorise-le dans les réglages.'
          : voice.micIssue?.kind === 'none' ? 'Branche un micro (ou un casque avec micro) puis réessaie.'
            : voice.micIssue?.text ?? '',
  )
</script>

<!-- Échap sort aussi du mode « grand écran » de secours (quand le vrai plein écran est refusé). -->
<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && big) big = false }} />

<div class="callv" role="region" aria-label="Appel en cours">
  {#if shown}
    <div class="stage" class:big bind:this={stage}>
      {#key shown.id}
        <video use:screenOf={shown.id} autoplay playsinline muted={shown.me} aria-label="Écran de {name(shown.id)}"></video>
      {/key}
      <span class="stag">{shown.me ? 'Ton écran (aperçu)' : 'Écran de ' + name(shown.id)}</span>
      {#if fmt(info)}<span class="sinfo" title="Codec · définition · images par seconde · débit">{fmt(info)}</span>{/if}
      {#if shown.me}
        <button class="sbtn hide" onclick={() => { app.prefs.sharePreview = false; focus = null }} aria-label="Masquer l'aperçu" title="Masquer l'aperçu (économise la carte graphique)">Masquer</button>
      {/if}
      <button class="sbtn" onclick={full} aria-label={big ? 'Quitter le plein écran' : 'Plein écran'} title="Plein écran">⛶</button>
    </div>
  {/if}

  {#if mine && shown?.id !== mine.id}
    <div class="mine" role="status">
      <span class="dot"></span>
      <span class="mt"><span><b>Ton écran est partagé</b> · {QUALITY[voice.shareQ].name}</span>{#if fmt(myInfo, true)}<small>{fmt(myInfo, true)}</small>{/if}</span>
      <button class="lnk" onclick={() => { app.prefs.sharePreview = true; focus = mine.id }}>Voir l'aperçu</button>
      <button class="btn stop" onclick={() => app.shareScreen(false)}>Arrêter</button>
    </div>
  {/if}

  <div class="tiles">
    {#each voice.tiles as t (t.id)}
      <button class="tile" class:talk={t.speaking && !t.muted} class:on={shown?.id === t.id} disabled={!t.screen}
        onclick={() => { focus = t.id; if (t.me) app.prefs.sharePreview = true }} title={t.screen ? (t.me ? 'Voir l\'aperçu de ton écran' : 'Voir son écran') : name(t.id)}>
        <Avatar name={name(t.id)} seed={t.id} size={40} border={0} />
        <span class="tn">{t.me ? 'Toi' : name(t.id)}</span>
        {#if t.muted}<span class="tm" aria-label="micro coupé" title="Micro coupé"><Icon name="mic" size={12} /></span>{/if}
        {#if t.screen}<span class="ts" title="Partage son écran"><Icon name="screen" size={12} /></span>{/if}
      </button>
    {:else}
      <span class="wait">{voice.state === 'connecting' || app.joining ? 'Connexion à l\'appel…' : 'Personne pour l\'instant'}</span>
    {/each}
    {#if voice.tiles.length === 1}<span class="wait">On attend les autres…</span>{/if}
  </div>

  {#if voice.needsClick}
    <button class="btn" onclick={() => voice.unlock()} style="background:var(--accent);color:var(--on-accent);align-self:center">Activer le son</button>
  {/if}
  {#if voice.state === 'reconnecting'}<p role="status" class="note">Reconnexion à l'appel…</p>{/if}

  {#if voice.micIssue}
    <div class="mici" role="alert">
      <span class="mic-ic"><Icon name="mic" size={16} /></span>
      <span class="mtx"><b>{issueTitle}</b><small>{issueHint}</small></span>
      <span class="mact">
        <button class="btn go" onclick={() => app.retryMic()}>Réessayer</button>
        {#if (voice.micIssue.kind === 'denied' || voice.micIssue.kind === 'system' || voice.micIssue.kind === 'busy') && canOpenMicSettings()}
          <button class="btn alt" onclick={() => app.openMicSettings()}>Ouvrir les réglages</button>
        {/if}
        <button class="x" onclick={() => (voice.micIssue = null)} aria-label="Fermer ce message" title="Fermer">×</button>
      </span>
    </div>
  {/if}

  <div class="ctrls">
    <span class="mgrp" bind:this={micGrp} use:dismiss={{ open: devMenu, close: () => (devMenu = false) }}>
      <button class="cb mic" class:off={!app.mic} onclick={() => app.toggleMic()} aria-pressed={!app.mic} aria-label="Couper le micro" title="Micro"><span class="sl"></span><Icon name="mic" /></button>
      <button class="cb chev" class:open={devMenu} onclick={openDevices} aria-expanded={devMenu} aria-haspopup="menu" aria-label="Choisir le micro et la sortie son" title="Micro et sortie son"><Icon name="chev" size={14} sw={2.6} /></button>
      {#if devMenu}
        <div class="dmenu card flat" role="menu" aria-label="Appareils" use:floating={micGrp}>
          <span class="dh">Micro</span>
          {#if !devices.labeled}
            <button class="ditem unlock" role="menuitem" onclick={() => devices.unlock()}>Autoriser le micro pour voir la liste</button>
          {/if}
          {#each devices.inputs as d (d.id)}
            <button class="ditem" class:on={voice.activeMic === d.id} role="menuitemradio" aria-checked={voice.activeMic === d.id} onclick={() => pickDevice('in', d.id)}>
              <span class="ck">{#if voice.activeMic === d.id}<Icon name="check" size={14} sw={2.6} />{/if}</span><span class="dl">{d.label}</span>
            </button>
          {/each}
          {#if canPickOutput}
            <span class="dh">Sortie son</span>
            {#each devices.outputs as d (d.id)}
              <button class="ditem" class:on={voice.activeOut === d.id} role="menuitemradio" aria-checked={voice.activeOut === d.id} onclick={() => pickDevice('out', d.id)}>
                <span class="ck">{#if voice.activeOut === d.id}<Icon name="check" size={14} sw={2.6} />{/if}</span><span class="dl">{d.label}</span>
              </button>
            {/each}
          {/if}
          <button class="ditem more" role="menuitem" onclick={() => { devMenu = false; app.go('set') }}><span class="ck"><Icon name="gear" size={14} /></span><span class="dl">Réglages voix (test du micro, sensibilité)</span></button>
        </div>
      {/if}
    </span>
    <button class="cb" class:off={app.deaf} onclick={() => app.toggleDeaf()} aria-pressed={app.deaf} aria-label="Couper le son (casque)" title="Casque"><span class="sl"></span><Icon name="headset" /></button>
    {#if canShareScreen}
      <span class="sgrp" use:dismiss={{ open: pickQ, close: () => (pickQ = false) }}>
        <button class="cb" bind:this={shareBtn} class:shar={voice.sharing} onclick={() => (voice.sharing ? app.shareScreen(false) : (pickQ = !pickQ))} aria-pressed={voice.sharing}
          aria-expanded={voice.sharing ? undefined : pickQ}
          aria-label={voice.sharing ? 'Arrêter le partage d\'écran' : 'Partager l\'écran'} title={voice.sharing ? 'Arrêter le partage' : 'Partager l\'écran'}><Icon name="screen" /></button>
        {#if pickQ}
          <div class="qpick card flat" role="menu" aria-label="Qualité du partage" use:floating={shareBtn}>
            {#each Object.entries(QUALITY) as [k, q] (k)}
              <button class="qi" class:on={app.prefs.shareQ === k} role="menuitem" onclick={() => share(k as Quality)}><b>{q.name}</b><span>{q.label}</span></button>
            {/each}
          </div>
        {/if}
      </span>
    {/if}
    <button class="cb end" onclick={() => app.leaveCall()} aria-label="Quitter l'appel" title="Quitter l'appel"><Icon name="hangup" sw={2.2} /></button>
  </div>
</div>

<style>
  .callv{display:flex;flex-direction:column;gap:10px;padding:12px;border-bottom:1px solid var(--border);background:linear-gradient(180deg,rgba(61,220,132,.07),transparent);flex-shrink:0;max-height:62%;overflow-y:auto}
  .stage{position:relative;background:#000;border-radius:14px;overflow:hidden;aspect-ratio:16/9;max-height:42vh;align-self:center;width:100%;max-width:min(100%,calc(42vh*16/9));animation:up calc(.35s*var(--spd)) var(--ease) backwards}
  .stage.big{position:fixed;inset:0;z-index:50;max-height:none;max-width:none;border-radius:0;aspect-ratio:auto}
  .stage video{width:100%;height:100%;object-fit:contain;display:block}
  .stag{position:absolute;left:10px;bottom:10px;background:rgba(0,0,0,.6);color:#fff;font-size:12px;padding:4px 8px;border-radius:8px}
  .sinfo{position:absolute;left:10px;top:10px;background:rgba(0,0,0,.55);color:#d7dbe6;font:11px 'JetBrains Mono',monospace;padding:3px 7px;border-radius:7px;pointer-events:none}
  .sbtn{position:absolute;right:8px;bottom:8px;min-width:36px;height:36px;border:0;border-radius:10px;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:18px}
  .sbtn.hide{right:50px;font:600 12px Inter,sans-serif;padding:0 10px}
  .mine{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 12px;border-radius:14px;background:var(--surface2);border:1px solid var(--border);animation:up calc(.35s*var(--spd)) var(--ease) backwards;flex-wrap:wrap}
  .mine .dot{width:10px;height:10px;border-radius:50%;background:var(--accent);flex-shrink:0;animation:shr 1.4s infinite}
  @keyframes shr{0%,100%{box-shadow:0 0 0 0 rgba(255,107,74,.6)}60%{box-shadow:0 0 0 7px rgba(255,107,74,0)}}
  .mt{flex:1;min-width:150px;font-size:13px;display:flex;flex-direction:column}
  .mt small{color:var(--muted);font:11px 'JetBrains Mono',monospace;margin-top:2px}
  .lnk{border:0;background:transparent;color:var(--muted);font:600 12px Inter,sans-serif;cursor:pointer;padding:6px;border-radius:8px}
  .lnk:hover{color:var(--text);background:var(--surface)}
  .btn.stop{height:34px;padding:0 14px;background:var(--accent);color:var(--on-accent)}
  .tiles{display:flex;gap:10px;overflow-x:auto;align-items:center;padding:2px}
  .tile{all:unset;position:relative;display:flex;flex-direction:column;align-items:center;gap:6px;min-width:84px;padding:10px 8px 8px;border-radius:14px;background:var(--surface2);border:2px solid transparent;transition:border-color .15s,box-shadow .15s}
  .tile:not(:disabled){cursor:pointer}
  .tile.on{border-color:var(--accent)}
  .tile.talk{border-color:#3ddc84;box-shadow:0 0 0 3px rgba(61,220,132,.25)}
  .tn{font-size:12px;font-weight:600;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .tm,.ts{position:absolute;top:6px;width:20px;height:20px;border-radius:50%;display:grid;place-items:center}
  .tm{right:6px;background:#7a2e31;color:#fff}
  .ts{left:6px;background:var(--accent);color:var(--on-accent)}
  .wait{font-size:13px;color:var(--muted);padding:0 6px}
  .note{margin:0;font-size:12px;color:var(--accent);text-align:center}
  .mici{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 10px;border-radius:14px;background:rgba(255,107,74,.12);border:1px solid rgba(255,107,74,.45);animation:up calc(.35s*var(--spd)) var(--ease) backwards;flex-wrap:wrap}
  .mic-ic{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:var(--accent);color:var(--on-accent);flex-shrink:0}
  .mtx{flex:1;min-width:160px;display:flex;flex-direction:column;font-size:13px}
  .mtx small{color:var(--muted);font-size:12px}
  .mact{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .mact .btn{height:34px;padding:0 12px}
  .btn.go{background:var(--accent);color:var(--on-accent)}
  .btn.alt{background:var(--surface2);color:var(--text)}
  .x{width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:18px;cursor:pointer}
  .x:hover{background:var(--surface2);color:var(--text)}
  .ctrls{display:flex;gap:8px;max-width:440px;width:100%;align-self:center}
  .mgrp,.sgrp{position:relative;display:flex;flex:1}
  .mgrp{flex:1.35;gap:2px}
  .cb.mic{border-radius:12px 4px 4px 12px}
  .cb.chev{flex:0 0 26px;border-radius:4px 12px 12px 4px}
  .cb.chev :global(svg){transition:transform calc(.25s*var(--spd)) var(--ease)}
  .cb.chev.open :global(svg){transform:rotate(180deg)}
  .cb.chev:hover{transform:none;background:rgba(255,255,255,.18)}
  .cb.shar{background:var(--accent);color:var(--on-accent)}
  /* Menus en position fixe (voir floating) : jamais coupés par la vue d'appel qui défile. */
  .dmenu,.qpick{position:fixed;z-index:30;display:flex;flex-direction:column;gap:2px;padding:6px;box-shadow:0 16px 36px rgba(0,0,0,.45);overflow-y:auto;transform-origin:top center;animation:pop calc(.22s*var(--spd)) var(--ease) backwards}
  .dmenu:global([data-side=up]),.qpick:global([data-side=up]){transform-origin:bottom center}
  .dmenu{width:min(300px,calc(100vw - 24px))}
  .qpick{width:210px}
  @keyframes pop{from{opacity:0;transform:scale(.92)}to{opacity:1;transform:none}}
  .dh{font:700 11px Inter,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:8px 8px 4px}
  .ditem,.qi{all:unset;display:flex;align-items:center;gap:8px;min-height:38px;padding:0 10px;border-radius:9px;font-size:13px;color:var(--text);cursor:pointer;transition:background .15s,transform calc(.15s*var(--spd)) var(--ease)}
  .ditem:hover,.qi:hover,.ditem:focus-visible,.qi:focus-visible{background:var(--surface2)}
  .ditem:active,.qi:active{transform:scale(.97)}
  .ditem.on{color:var(--accent);font-weight:600}
  .ditem.unlock{background:var(--accent);color:var(--on-accent);font-weight:600;justify-content:center;margin:2px 0}
  .ditem.more{color:var(--muted);border-top:1px solid var(--border);border-radius:0 0 9px 9px;margin-top:4px}
  .ck{width:16px;display:grid;place-items:center;flex-shrink:0}
  .dl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .qi{justify-content:space-between;gap:12px}
  .qi span{color:var(--muted);font-size:12px}
  .qi.on{box-shadow:inset 3px 0 0 var(--accent)}
  @media (max-height:600px){ .tile{min-width:64px;padding:6px} .tn{display:none} .callv{gap:6px;padding:8px} }
</style>
