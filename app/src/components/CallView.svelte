<script lang="ts">
  // Vue d'un appel en cours : participants (anneau vert quand ils parlent), partage d'écran,
  // et les contrôles (micro + choix des appareils, casque, écran, quitter). Compacte pour laisser la place au chat :
  // quand la hauteur visible est petite (clavier ouvert, téléphone en paysage), elle se réduit à une barre de 44 px.
  // Clic droit (ou appui long) sur quelqu'un : son volume pour moi seul (0–200 %) et « Couper pour moi ».
  import { app, canOpenMicSettings, keyName } from '../lib/store.svelte'
  import { voice, canShareScreen, QUALITY, MAX_USER_VOL, type Quality, type StreamInfo } from '../lib/voice.svelte'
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
  // Comme Discord : le partage des autres ne s'ouvre jamais tout seul. Une carte « X partage son écran ·
  // Regarder » ; tant qu'on ne clique pas, rien n'est reçu. Son propre écran n'est jamais affiché en direct
  // (effet miroir à l'infini) : juste une image fixe dans la carte « Ton écran est partagé ».
  const watched = $derived(screens.filter((t) => t.watched))
  const offers = $derived(screens.filter((t) => !t.me && !t.watched))
  const shown = $derived(watched.find((t) => t.id === focus) ?? watched[0] ?? null)
  function watch(id: string) { focus = id; app.watchScreen(id, true) }
  function unwatch(id: string) {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    big = false
    if (focus === id) focus = null
    app.watchScreen(id, false)
  }

  /** Aperçu de mon partage : une image fixe toutes les 3 s, pas de vidéo (sinon effet miroir sans fin). */
  function thumb(cv: HTMLCanvasElement) {
    let alive = true
    let t: ReturnType<typeof setTimeout>
    const draw = async () => {
      const b = await voice.myScreenFrame()
      if (!alive) { b?.close(); return }
      if (b) {
        const ctx = cv.getContext('2d')
        if (ctx) {
          const k = Math.min(cv.width / b.width, cv.height / b.height)
          const w = b.width * k, h = b.height * k
          ctx.clearRect(0, 0, cv.width, cv.height)
          ctx.drawImage(b, (cv.width - w) / 2, (cv.height - h) / 2, w, h)
        }
        b.close()
      }
      t = setTimeout(draw, 3000)
    }
    draw()
    return { destroy() { alive = false; clearTimeout(t) } }
  }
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

  // --- J'appelle et personne n'a décroché
  const out = $derived(app.outgoing?.room === app.callConv ? app.outgoing : null)
  const others = $derived(voice.tiles.filter((t) => !t.me))
  const pttKey = $derived(app.prefs.pttName || keyName(app.prefs.pttKey))

  // --- Barre compacte : hauteur visible (clavier compris) sous 520 px
  let vh = $state(window.visualViewport?.height ?? window.innerHeight)
  $effect(() => {
    const vv = window.visualViewport
    const fit = () => (vh = vv?.height ?? window.innerHeight)
    ;(vv ?? window).addEventListener('resize', fit)
    return () => (vv ?? window).removeEventListener('resize', fit)
  })
  const compact = $derived(vh < 520)

  // --- Volume d'une personne (clic droit / appui long sur sa tuile)
  let vm = $state<{ id: string; x: number; y: number } | null>(null)
  let pressT: ReturnType<typeof setTimeout> | undefined
  let pressAt: { x: number; y: number } | null = null
  /** Un appui long vient d'ouvrir le menu : le « clic » qui suit ne doit rien faire d'autre. */
  let swallowClick = false
  function openVol(id: string, x: number, y: number) { vm = { id, x, y } }
  function tileMenu(e: MouseEvent, id: string, me: boolean) {
    if (me) return
    e.preventDefault()
    openVol(id, e.clientX, e.clientY)
  }
  function pressStart(e: PointerEvent, id: string, me: boolean) {
    if (me || e.pointerType === 'mouse') return
    clearTimeout(pressT)
    pressAt = { x: e.clientX, y: e.clientY }
    pressT = setTimeout(() => { swallowClick = true; navigator.vibrate?.(15); openVol(id, pressAt!.x, pressAt!.y) }, 480)
  }
  function pressMove(e: PointerEvent) {
    if (pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > 10) pressEnd()
  }
  function pressEnd() { clearTimeout(pressT); pressAt = null }
  const vol = $derived(vm ? app.userVolume(vm.id) : { v: 1, m: false })
  /** Place le menu au point du clic, sans jamais sortir de l'écran (zoom de l'interface compris). */
  function placeAt(node: HTMLElement, p: { x: number; y: number }) {
    const place = (q: { x: number; y: number }) => {
      const z = (node as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
      const r = node.getBoundingClientRect()
      const x = Math.max(8, Math.min(q.x, innerWidth - r.width - 8))
      const y = q.y + r.height + 8 > innerHeight ? Math.max(8, q.y - r.height) : q.y
      node.style.left = x / z + 'px'
      node.style.top = y / z + 'px'
    }
    place(p)
    return { update: place }
  }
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

{#snippet pttChip()}
  {#if app.prefs.ptt}
    <span class="ptt" class:on={app.pttHeld && app.mic} title="Appuyer pour parler : tiens {pttKey} enfoncé pour qu'on t'entende" aria-live="polite">
      <span class="pd"></span>{app.pttHeld && app.mic ? 'On t\'entend' : 'PTT · ' + pttKey}
    </span>
  {/if}
{/snippet}

{#if compact}
  <!-- Barre réduite : qui est là, et de quoi couper le micro ou raccrocher. Le chat garde la place. -->
  <div class="callv bar" role="region" aria-label="Appel en cours">
    <span class="live"></span>
    <span class="who">
      {#each voice.tiles as t (t.id)}
        <span class="mini" class:talk={t.speaking && !t.muted} title={t.me ? 'Toi' : name(t.id)}><Avatar name={name(t.id)} seed={t.id} size={28} border={0} font={10} /></span>
      {/each}
      {#if out}<span class="ost">{out.state === 'ringing' ? 'Appel en cours…' : 'Personne n\'a répondu'}</span>
      {:else if voice.state === 'reconnecting'}<span class="ost">Reconnexion…</span>
      {:else if !voice.tiles.length}<span class="ost">Connexion…</span>{/if}
    </span>
    {@render pttChip()}
    {#if voice.needsClick}<button class="cb snd" onclick={() => voice.unlock()} aria-label="Activer le son" title="Activer le son">Son</button>{/if}
    <button class="cb sm" class:off={!app.mic} class:warn={!!voice.micIssue || voice.modMuted} onclick={() => app.toggleMic()} aria-pressed={!app.mic} aria-label="Couper le micro" title={voice.modMuted ? "Micro coupé par un modérateur" : voice.micIssue ? voice.micIssue.text : "Micro"}><span class="sl"></span><Icon name="mic" size={18} /></button>
    <button class="cb sm end" onclick={() => app.leaveCall()} aria-label="Quitter l'appel" title="Quitter l'appel"><Icon name="hangup" size={18} sw={2.2} /></button>
  </div>
{:else}
<div class="callv" role="region" aria-label="Appel en cours">
  {#if shown}
    {@const sid = shown.id}
    <div class="stage" class:big bind:this={stage}>
      {#key sid + (shown.ready ? '+' : '')}
        {#if shown.ready}
          <video use:screenOf={sid} autoplay playsinline aria-label="Écran de {name(sid)}"></video>
        {:else}
          <span class="sload" role="status"><span class="spin" aria-hidden="true"></span>Chargement du partage de {name(sid)}…</span>
        {/if}
      {/key}
      <span class="stag"><span class="lv">EN DIRECT</span> {name(sid)}</span>
      {#if fmt(info)}<span class="sinfo" title="Codec · définition · images par seconde · débit">{fmt(info)}</span>{/if}
      <span class="sbar">
        {#if watched.length > 1}
          {#each watched.filter((w) => w.id !== sid) as w (w.id)}
            <button class="sbtn txt" onclick={() => (focus = w.id)} title="Voir l'écran de {name(w.id)}">{name(w.id)}</button>
          {/each}
        {/if}
        <button class="sbtn txt" onclick={() => unwatch(sid)} title="Arrêter de regarder (on ne reçoit plus rien)">Ne plus regarder</button>
        <button class="sbtn" onclick={full} aria-label={big ? 'Quitter le plein écran' : 'Plein écran'} title="Plein écran">⛶</button>
      </span>
    </div>
  {/if}

  {#each offers as o (o.id)}
    <div class="offer" role="status">
      <Avatar name={name(o.id)} seed={o.id} size={30} border={0} font={11} />
      <span class="mt"><span><b>{name(o.id)}</b> partage son écran</span><small>Rien n'est reçu tant que tu ne regardes pas</small></span>
      <button class="btn watch" onclick={() => watch(o.id)}><span class="lv">EN DIRECT</span> Regarder</button>
    </div>
  {/each}

  {#if mine}
    <div class="mine" role="status">
      <span class="dot"></span>
      <span class="mt"><span><b>Ton écran est partagé</b> · {QUALITY[voice.shareQ].name}</span>{#if fmt(myInfo, true)}<small>{fmt(myInfo, true)}</small>{/if}</span>
      <button class="lnk" onclick={() => (app.prefs.sharePreview = !app.prefs.sharePreview)} aria-pressed={app.prefs.sharePreview}>{app.prefs.sharePreview ? 'Masquer l\'aperçu' : 'Voir l\'aperçu'}</button>
      <button class="btn stop" onclick={() => app.shareScreen(false)}>Arrêter</button>
      {#if app.prefs.sharePreview}
        <canvas class="thumb" width="320" height="180" use:thumb aria-label="Aperçu de ton écran (image fixe)"></canvas>
      {/if}
    </div>
  {/if}

  <div class="tiles">
    {#each voice.tiles as t (t.id)}
      {@const uv = t.me ? null : app.userVol[t.id]}
      <button class="tile" class:talk={t.speaking && !t.muted && !uv?.m} class:on={shown?.id === t.id} class:open={vm?.id === t.id} aria-disabled={!t.screen && t.me}
        onclick={() => { if (swallowClick) { swallowClick = false; return } if (t.screen && !t.me) watch(t.id); else if (t.me && t.screen) app.prefs.sharePreview = true; else if (!t.me) openVol(t.id, innerWidth / 2 - 120, innerHeight / 3) }}
        oncontextmenu={(e) => tileMenu(e, t.id, t.me)}
        onpointerdown={(e) => pressStart(e, t.id, t.me)} onpointermove={pressMove} onpointerup={pressEnd} onpointercancel={pressEnd} onpointerleave={pressEnd}
        aria-haspopup={t.me ? undefined : 'menu'}
        title={t.screen ? (t.me ? 'Voir l\'aperçu de ton écran' : t.watched ? 'Tu regardes son écran (clic droit : son volume)' : 'Regarder son écran (clic droit : son volume)') : t.me ? 'Toi' : name(t.id) + ' · clic droit ou appui long : son volume'}>
        <Avatar name={name(t.id)} seed={t.id} size={40} border={0} onclick={(e) => app.openProfile(t.id, e.currentTarget as Element)} label="Profil de {t.me ? 'toi' : name(t.id)}" />
        <span class="tn">{t.me ? 'Toi' : name(t.id)}</span>
        {#if t.muted}<span class="tm" aria-label="micro coupé" title="Micro coupé"><Icon name="mic" size={12} /></span>{/if}
        {#if t.screen}<span class="ts" title="Partage son écran"><Icon name="screen" size={12} /></span>{/if}
        {#if uv?.m}<span class="tv off" title="Coupé pour toi">✕</span>{:else if uv && uv.v !== 1}<span class="tv" title="Volume pour toi">{Math.round(uv.v * 100)}%</span>{/if}
      </button>
    {:else}
      <span class="wait">{voice.state === 'connecting' || app.joining ? 'Connexion à l\'appel…' : 'Personne pour l\'instant'}</span>
    {/each}
    {#if out}
      <!-- J'appelle : tonalité et « Appel en cours… », puis « Personne n'a répondu » au bout de 30 s (on reste dans l'appel). -->
      <span class="calling" class:missed={out.state === 'missed'} role="status">
        {#if out.state === 'ringing'}<span class="waves" aria-hidden="true"><i></i><i></i><i></i></span><b>Appel en cours…</b>
        {:else}<b>Personne n'a répondu</b><small>Tu peux attendre ici ou raccrocher.</small>{/if}
      </span>
    {:else if voice.tiles.length === 1}<span class="wait">On attend les autres…</span>{/if}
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
  {#if app.prefs.ptt}<div class="pttrow">{@render pttChip()}</div>{/if}
</div>
{/if}

{#if vm}
  {@const vid = vm.id}
  <div class="vmenu card flat" role="menu" aria-label="Volume de {name(vid)}" use:placeAt={{ x: vm.x, y: vm.y }} use:dismiss={{ open: true, close: () => (vm = null) }}>
    <span class="vh"><Avatar name={name(vid)} seed={vid} size={26} border={0} font={10} /><b>{name(vid)}</b></span>
    <label class="vrow" for="uvol">
      <span>Volume pour toi <b>{vol.m ? 'coupé' : Math.round(vol.v * 100) + ' %'}</b></span>
      <input id="uvol" type="range" min="0" max={MAX_USER_VOL * 100} step="5" value={Math.round(vol.v * 100)} disabled={vol.m}
        style="--p:{(vol.v / MAX_USER_VOL) * 100}%" oninput={(e) => app.setUserVolume(vid, parseInt(e.currentTarget.value) / 100)}>
    </label>
    <button class="vi" role="menuitemcheckbox" aria-checked={vol.m} onclick={() => app.setUserVolume(vid, vol.v, !vol.m)}>
      <span class="sw" class:on={vol.m} aria-hidden="true"></span>Couper pour moi
    </button>
    {#if vol.v !== 1 && !vol.m}<button class="vi lnk" role="menuitem" onclick={() => app.setUserVolume(vid, 1)}>Remettre à 100 %</button>{/if}
  </div>
{/if}

<style>
  .callv{display:flex;flex-direction:column;gap:10px;padding:12px;border-bottom:1px solid var(--border);background:linear-gradient(180deg,rgba(61,220,132,.07),transparent);flex-shrink:0;max-height:62%;overflow-y:auto}
  .stage{position:relative;background:#000;border-radius:14px;overflow:hidden;aspect-ratio:16/9;max-height:42vh;align-self:center;width:100%;max-width:min(100%,calc(42vh*16/9));animation:up calc(.35s*var(--spd)) var(--ease) backwards}
  .stage.big{position:fixed;inset:0;z-index:50;max-height:none;max-width:none;border-radius:0;aspect-ratio:auto}
  .stage video{width:100%;height:100%;object-fit:contain;display:block}
  .stag{position:absolute;left:10px;bottom:10px;background:rgba(0,0,0,.6);color:#fff;font-size:12px;padding:4px 8px;border-radius:8px}
  .sinfo{position:absolute;left:10px;top:10px;background:rgba(0,0,0,.55);color:#d7dbe6;font:11px 'JetBrains Mono',monospace;padding:3px 7px;border-radius:7px;pointer-events:none}
  .sbtn{position:absolute;right:8px;bottom:8px;min-width:36px;height:36px;border:0;border-radius:10px;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:18px}
  .sbar{position:absolute;right:8px;bottom:8px;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:calc(100% - 140px)}
  .sbar .sbtn{position:static}
  .sbtn.txt{font:600 12px Inter,sans-serif;padding:0 12px}
  .sbtn:hover{background:rgba(0,0,0,.8)}
  .sload{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:10px;color:#d7dbe6;font-size:13px}
  .spin{width:18px;height:18px;border-radius:50%;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;animation:spin 1s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  .lv{display:inline-block;background:#e5383b;color:#fff;font:800 10px/1 Inter,sans-serif;letter-spacing:.04em;padding:3px 5px;border-radius:4px;vertical-align:1px}
  .offer{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 10px;border-radius:14px;background:var(--surface2);border:1px solid var(--border);animation:up calc(.35s*var(--spd)) var(--ease) backwards;flex-wrap:wrap}
  .offer .mt{flex:1;min-width:150px;display:flex;flex-direction:column;font-size:13px}
  .offer .mt small{color:var(--muted);font:11.5px Inter,sans-serif}
  .btn.watch{display:inline-flex;align-items:center;gap:8px;background:var(--accent);color:var(--on-accent);height:38px;padding:0 14px;font-weight:700}
  .thumb{flex-basis:100%;max-width:320px;width:100%;aspect-ratio:16/9;height:auto;border-radius:10px;background:#000;display:block}
  .mine{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 12px;border-radius:14px;background:var(--surface2);border:1px solid var(--border);animation:up calc(.35s*var(--spd)) var(--ease) backwards;flex-wrap:wrap}
  .mine .dot{position:relative;width:10px;height:10px;border-radius:50%;background:var(--accent);flex-shrink:0}
  /* Pulsations en transform/opacity d'un pseudo-élément (pas de box-shadow redessiné à chaque image). */
  .mine .dot::after{content:'';position:absolute;inset:0;border-radius:50%;background:var(--accent);animation:shr 1.4s ease-out infinite}
  @keyframes shr{from{transform:scale(1);opacity:.6}to{transform:scale(2.4);opacity:0}}
  .callv :global(.live){animation:none;position:relative}
  .callv :global(.live)::after{content:'';position:absolute;inset:0;border-radius:50%;background:#3ddc84;animation:shr 1.4s ease-out infinite}
  :global(:root.idle) .callv *,:global(:root.idle) .callv *::after{animation-play-state:paused}
  .mt{flex:1;min-width:150px;font-size:13px;display:flex;flex-direction:column}
  .mt small{color:var(--muted);font:11px 'JetBrains Mono',monospace;margin-top:2px}
  .lnk{border:0;background:transparent;color:var(--muted);font:600 12px Inter,sans-serif;cursor:pointer;padding:6px;border-radius:8px}
  .lnk:hover{color:var(--text);background:var(--surface)}
  .btn.stop{height:34px;padding:0 14px;background:var(--accent);color:var(--on-accent)}
  .tiles{display:flex;gap:10px;overflow-x:auto;align-items:center;padding:2px}
  .tile{all:unset;position:relative;display:flex;flex-direction:column;align-items:center;gap:6px;min-width:84px;padding:10px 8px 8px;border-radius:14px;background:var(--surface2);border:2px solid transparent;transition:border-color .15s,box-shadow .15s}
  .tile{cursor:pointer;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
  .tile[aria-disabled=true]{cursor:default}
  .tile.on{border-color:var(--accent)}
  .tile.talk{border-color:#3ddc84;box-shadow:0 0 0 3px rgba(61,220,132,.25)}
  .tn{font-size:12px;font-weight:600;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .tm,.ts{position:absolute;top:6px;width:20px;height:20px;border-radius:50%;display:grid;place-items:center}
  .tm{right:6px;background:#7a2e31;color:#fff}
  .ts{left:6px;background:var(--accent);color:var(--on-accent)}
  .wait{font-size:13px;color:var(--muted);padding:0 6px}
  .tile.open{border-color:var(--accent)}
  .tv{position:absolute;left:50%;top:-6px;transform:translateX(-50%);padding:1px 6px;border-radius:8px;background:var(--surface);border:1px solid var(--border);font:600 10px 'JetBrains Mono',monospace;color:var(--text)}
  .tv.off{color:#fff;background:#7a2e31;border-color:#7a2e31}
  .calling{display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:14px;background:var(--surface2);font-size:13px;animation:up calc(.45s*var(--spd)) var(--ease) backwards}
  .calling small{color:var(--muted)}
  .calling.missed{flex-direction:column;align-items:flex-start;gap:0}
  .waves{position:relative;width:22px;height:22px;flex-shrink:0}
  .waves i{position:absolute;inset:0;border-radius:50%;border:2px solid var(--accent);animation:wave 2.4s ease-out infinite;opacity:0}
  .waves i:nth-child(2){animation-delay:.8s}
  .waves i:nth-child(3){animation-delay:1.6s}
  @keyframes wave{from{transform:scale(.3);opacity:.9}to{transform:scale(1.6);opacity:0}}
  .pttrow{display:flex;justify-content:center}
  .ptt{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;background:var(--surface2);color:var(--muted);font:700 11px Inter,sans-serif;letter-spacing:.04em;white-space:nowrap;transition:background calc(.2s*var(--spd)) var(--ease),color .2s,transform calc(.2s*var(--spd)) var(--ease)}
  .ptt .pd{width:8px;height:8px;border-radius:50%;background:currentColor;opacity:.5}
  .ptt.on{background:#2f9e5c;color:#fff;transform:scale(1.06)}
  .ptt.on .pd{opacity:1}
  /* Barre compacte (clavier ouvert, paysage) */
  .callv.bar{flex-direction:row;align-items:center;gap:8px;height:44px;padding:0 8px 0 12px;max-height:none;overflow:hidden;animation:up calc(.35s*var(--spd)) var(--ease) backwards}
  .who{flex:1;min-width:0;display:flex;align-items:center;gap:4px;overflow:hidden}
  .mini{border-radius:50%;display:grid;box-shadow:0 0 0 2px transparent;transition:box-shadow .15s}
  .mini.talk{box-shadow:0 0 0 2px #3ddc84}
  .ost{font-size:12px;color:var(--muted);margin-left:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .bar .cb.sm{flex:0 0 40px;height:34px;border-radius:10px}
  .bar .cb.end{margin-left:0}
  .bar .cb.warn:not(.off){outline:2px solid var(--accent)}
  .bar .cb.snd{flex:0 0 auto;padding:0 10px;height:34px;border-radius:10px;font:600 12px Inter,sans-serif;background:var(--accent);color:var(--on-accent)}
  /* Menu du volume d'une personne */
  .vmenu{position:fixed;z-index:40;width:240px;display:flex;flex-direction:column;gap:4px;padding:10px;box-shadow:0 16px 36px rgba(0,0,0,.45);transform-origin:top left;animation:pop calc(.25s*var(--spd)) var(--ease) backwards}
  .vh{display:flex;align-items:center;gap:8px;padding:2px 4px 6px;font-size:14px}
  .vh b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .vrow{display:flex;flex-direction:column;gap:6px;padding:6px 4px;font-size:12px;color:var(--muted)}
  .vrow span{display:flex;justify-content:space-between}
  .vrow b{color:var(--text);font-family:'JetBrains Mono',monospace}
  .vrow input{width:100%;accent-color:var(--accent)}
  .vi{all:unset;display:flex;align-items:center;gap:10px;min-height:38px;padding:0 6px;border-radius:9px;font-size:13px;cursor:pointer;transition:background .15s}
  .vi:hover,.vi:focus-visible{background:var(--surface2)}
  .vi .sw{transform:scale(.8);margin:-4px}
  .vi.lnk{color:var(--muted);font-size:12px}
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
