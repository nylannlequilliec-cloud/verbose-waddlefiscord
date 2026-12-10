<script lang="ts">
  // Vue d'un appel en cours : participants (anneau vert quand ils parlent), partage d'écran,
  // et les contrôles (micro, casque, écran, quitter). Compacte pour laisser la place au chat.
  import { app } from '../lib/store.svelte'
  import { voice, canShareScreen, QUALITY, type Quality } from '../lib/voice.svelte'
  import Icon from './Icon.svelte'
  import Avatar from './Avatar.svelte'

  let focus = $state<string | null>(null)
  let pickQ = $state(false)
  let big = $state(false)
  let stage = $state<HTMLDivElement>()

  const screens = $derived(voice.tiles.filter((t) => t.screen))
  const shown = $derived(screens.find((t) => t.id === focus) ?? screens[0] ?? null)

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
    else stage?.requestFullscreen?.().catch(() => (big = !big))
  }
  const name = (id: string) => app.user(id)?.display_name ?? '…'
</script>

<div class="callv" role="region" aria-label="Appel en cours">
  {#if shown}
    <div class="stage" class:big bind:this={stage}>
      {#key shown.id}
        <video use:screenOf={shown.id} autoplay playsinline muted={shown.me} aria-label="Écran de {name(shown.id)}"></video>
      {/key}
      <span class="stag">{shown.me ? 'Ton écran' : 'Écran de ' + name(shown.id)}</span>
      <button class="sbtn" onclick={full} aria-label="Plein écran" title="Plein écran">⛶</button>
    </div>
  {/if}

  <div class="tiles">
    {#each voice.tiles as t (t.id)}
      <button class="tile" class:talk={t.speaking && !t.muted} class:on={shown?.id === t.id} disabled={!t.screen}
        onclick={() => (focus = t.id)} title={t.screen ? 'Voir son écran' : name(t.id)}>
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

  <div class="ctrls">
    <button class="cb" class:off={!app.mic} onclick={() => app.toggleMic()} aria-pressed={!app.mic} aria-label="Couper le micro" title="Micro"><span class="sl"></span><Icon name="mic" /></button>
    <button class="cb" class:off={app.deaf} onclick={() => app.toggleDeaf()} aria-pressed={app.deaf} aria-label="Couper le son (casque)" title="Casque"><span class="sl"></span><Icon name="headset" /></button>
    {#if canShareScreen}
      <span style="position:relative;display:flex;flex:1">
        <button class="cb" class:shar={voice.sharing} onclick={() => (voice.sharing ? app.shareScreen(false) : (pickQ = !pickQ))} aria-pressed={voice.sharing}
          aria-label={voice.sharing ? 'Arrêter le partage d\'écran' : 'Partager l\'écran'} title={voice.sharing ? 'Arrêter le partage' : 'Partager l\'écran'}><Icon name="screen" /></button>
        {#if pickQ}
          <div class="qpick card flat">
            {#each Object.entries(QUALITY) as [k, q] (k)}
              <button class="tab" onclick={() => share(k as Quality)}><b>{k === 'eco' ? 'Éco' : 'HD'}</b> <span>{q.label}</span></button>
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
  .stage{position:relative;background:#000;border-radius:14px;overflow:hidden;aspect-ratio:16/9;max-height:42vh;align-self:center;width:100%;max-width:min(100%,calc(42vh*16/9))}
  .stage.big{position:fixed;inset:0;z-index:50;max-height:none;max-width:none;border-radius:0;aspect-ratio:auto}
  .stage video{width:100%;height:100%;object-fit:contain;display:block}
  .stag{position:absolute;left:10px;bottom:10px;background:rgba(0,0,0,.6);color:#fff;font-size:12px;padding:4px 8px;border-radius:8px}
  .sbtn{position:absolute;right:8px;bottom:8px;width:36px;height:36px;border:0;border-radius:10px;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:18px}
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
  .ctrls{display:flex;gap:8px;max-width:420px;width:100%;align-self:center}
  .cb.shar{background:var(--accent);color:var(--on-accent)}
  .qpick{position:absolute;bottom:calc(100% + 6px);left:50%;transform:translateX(-50%);display:flex;flex-direction:column;gap:4px;padding:6px;z-index:8;min-width:190px;box-shadow:0 16px 36px rgba(0,0,0,.45)}
  .qpick .tab{justify-content:space-between;gap:12px;color:var(--text)}
  .qpick span{color:var(--muted);font-size:12px}
  @media (max-height:600px){ .tile{min-width:64px;padding:6px} .tn{display:none} .callv{gap:6px;padding:8px} }
</style>
