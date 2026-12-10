<script lang="ts">
  // Languette d'appel : visible quand on est en appel mais ailleurs dans l'app.
  // Correction du bug de la preview : la preview gardait le panneau ouvert via :focus-within
  // (le bouton cliqué restait focalisé après le départ de la souris). Ici l'ouverture est un état
  // explicite : survol OU épinglé (clic sur la languette) OU navigation clavier, et tout se
  // referme quand la souris sort, quand on clique ailleurs, ou avec Échap.
  import { app } from '../lib/store.svelte'
  import Icon from './Icon.svelte'

  let hover = $state(false)
  let pinned = $state(false)
  let kbd = $state(false)
  let el = $state<HTMLDivElement>()

  // Cachée là où la vue d'appel est déjà affichée (la discussion de l'appel, ou le serveur du salon vocal).
  const visibleHere = $derived((app.screen === 'dis' && app.conv === app.callConv)
    || (app.screen === 'com' && !!app.currentGuild?.channels.some((c) => c.id === app.callConv)))
  const show = $derived(app.prefs.dockTab && app.inCall && !visibleHere)
  const open = $derived(show && (hover || pinned || kbd))
  const name = $derived(app.callName())
  const isChannel = $derived(!app.convs.some((c) => c.id === app.callConv))
  function back() {
    const id = app.callConv
    if (!id) return
    if (isChannel) {
      const g = app.guilds.find((x) => x.channels.some((c) => c.id === id))
      app.go('com')
      if (g && app.guild !== g.id) app.pickGuild(g.id)
    } else { app.go('dis'); app.openConv(id) }
  }

  function closeAll() {
    hover = false; pinned = false; kbd = false
    if (el?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
  }
  $effect(() => { if (!show) closeAll() })

  function outside(e: PointerEvent) { if (pinned && !el?.contains(e.target as Node)) closeAll() }
</script>

<svelte:window onpointerdown={outside} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div bind:this={el} class="cdock" class:show class:open role="group" aria-label="Appel en cours"
  onpointerenter={(e) => { if (e.pointerType === 'mouse') hover = true }}
  onpointerleave={(e) => { if (e.pointerType === 'mouse') closeAll() }}
  onfocusin={(e) => { if ((e.target as HTMLElement).matches(':focus-visible')) kbd = true }}
  onfocusout={(e) => { if (!el?.contains(e.relatedTarget as Node)) kbd = false }}
  onkeydown={(e) => { if (e.key === 'Escape') closeAll() }}>
  <div class="cpanel" inert={!open}>
    <button onclick={() => { back(); closeAll() }} aria-label="Retourner à l'appel {name}" style="all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;min-height:44px;padding:0 6px;border-radius:10px">
      <span class="live"></span>
      <span style="display:flex;flex-direction:column;min-width:0"><span style="font-size:14px;font-weight:600;color:#e9fff1">{name}</span><span style="font-size:12px;color:#8ef0b4">En appel · clique pour y retourner</span></span>
    </button>
    <div style="display:flex;justify-content:space-between;gap:8px">
      <button class="cb" class:off={!app.mic} onclick={() => app.toggleMic()} aria-pressed={!app.mic} aria-label="Couper le micro" title="Micro"><span class="sl"></span><Icon name="mic" /></button>
      <button class="cb" class:off={app.deaf} onclick={() => app.toggleDeaf()} aria-pressed={app.deaf} aria-label="Couper le son (casque)" title="Casque"><span class="sl"></span><Icon name="headset" /></button>
      <button class="cb end" onclick={() => app.leaveCall()} aria-label="Quitter l'appel" title="Quitter l'appel"><Icon name="hangup" sw={2.2} /></button>
    </div>
  </div>
  <button class="ctab" onclick={() => (pinned = !pinned)} aria-expanded={open} aria-label="Afficher les contrôles de l'appel"><span class="live"></span></button>
</div>
