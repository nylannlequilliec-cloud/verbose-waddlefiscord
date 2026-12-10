<script lang="ts">
  // Languette d'appel : visible quand on est en appel mais ailleurs dans l'app.
  // Ouverture : survol à la souris, toucher / clic sur la languette, ou clavier (Tab).
  // Fermeture garantie (le panneau restait descendu, surtout au tactile) :
  // - toucher / clic n'importe où ailleurs (écouté en phase de capture : rien ne peut le bloquer),
  // - Échap, fenêtre qui perd le focus, changement d'écran,
  // - après une action (micro, casque, retour à l'appel, raccrocher),
  // - tout seul après quelques secondes sans y toucher quand il a été ouvert au doigt,
  // - clic sur la languette quand il est ouvert, même avec la souris encore dessus (état « shut »
  //   jusqu'à ce que la souris s'en aille, sinon le survol le rouvrait aussitôt).
  import { app } from '../lib/store.svelte'
  import Icon from './Icon.svelte'

  let hover = $state(false)
  let pinned = $state(false)
  let kbd = $state(false)
  /** Replié volontairement par un clic : le survol ne le rouvre pas tant que la souris reste dessus. */
  let shut = $state(false)
  let el = $state<HTMLDivElement>()
  let hoverT: ReturnType<typeof setTimeout> | undefined
  let idleT: ReturnType<typeof setTimeout> | undefined
  let actT: ReturnType<typeof setTimeout> | undefined

  // Cachée là où la vue d'appel est déjà affichée (la discussion de l'appel, ou le serveur du salon vocal).
  const visibleHere = $derived((app.screen === 'dis' && app.conv === app.callConv)
    || (app.screen === 'com' && !!app.currentGuild?.channels.some((c) => c.id === app.callConv)))
  const show = $derived(app.prefs.dockTab && app.inCall && !visibleHere)
  const open = $derived(show && !shut && (hover || pinned || kbd))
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
    clearTimeout(hoverT); clearTimeout(idleT); clearTimeout(actT)
    hover = false; pinned = false; kbd = false; shut = false
    if (el?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
  }
  $effect(() => { if (!show) closeAll() })
  // Changement d'écran : on range le panneau.
  $effect(() => { app.screen; closeAll() })

  /** Ouvert au doigt / au clic : se replie seul après 5 s sans y toucher. */
  function armIdle() {
    clearTimeout(idleT)
    if (pinned) idleT = setTimeout(() => { if (!hover && !kbd) closeAll() }, 5000)
  }
  function toggle() {
    if (open) {
      // Replie tout de suite, même sous la souris (le survol ne compte plus jusqu'à la sortie).
      clearTimeout(hoverT); clearTimeout(idleT); clearTimeout(actT)
      pinned = false; kbd = false; shut = true
    } else {
      shut = false
      pinned = true
      armIdle()
    }
  }
  /** Après une action : on laisse voir le changement (bouton qui passe au rouge), puis on replie. */
  function done(f: () => unknown, now = false) {
    f()
    clearTimeout(actT)
    if (now) { closeAll(); return }
    pinned = false; kbd = false
    // À la souris, le survol garde le panneau ouvert tant qu'on est dessus (sinon il se replierait sous le pointeur).
    actT = setTimeout(() => { if (!hover) closeAll() }, 650)
  }

  function outside(e: PointerEvent) { if (open && !el?.contains(e.target as Node)) closeAll() }
  function key(e: KeyboardEvent) { if (e.key === 'Escape' && open) closeAll() }
</script>

<svelte:window onpointerdowncapture={outside} onkeydown={key} onblur={() => { if (open) closeAll() }} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div bind:this={el} class="cdock" class:show class:open role="group" aria-label="Appel en cours"
  class:shut
  onpointerenter={(e) => { if (e.pointerType === 'mouse' && !shut) { clearTimeout(hoverT); hoverT = setTimeout(() => (hover = true), 120) } }}
  onpointerleave={(e) => { if (e.pointerType === 'mouse') closeAll() }}
  onpointerdown={() => armIdle()}
  onfocusin={(e) => { if ((e.target as HTMLElement).matches(':focus-visible')) kbd = true }}
  onfocusout={(e) => { if (!el?.contains(e.relatedTarget as Node)) kbd = false }}>
  <div class="cpanel" inert={!open}>
    <button onclick={() => done(back, true)} aria-label="Retourner à l'appel {name}" style="all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;min-height:44px;padding:0 6px;border-radius:10px">
      <span class="live"></span>
      <span style="display:flex;flex-direction:column;min-width:0"><span style="font-size:14px;font-weight:600;color:#e9fff1">{name}</span><span style="font-size:12px;color:#8ef0b4">En appel · touche pour y retourner</span></span>
    </button>
    <div style="display:flex;justify-content:space-between;gap:8px">
      <button class="cb" class:off={!app.mic} onclick={() => done(() => app.toggleMic())} aria-pressed={!app.mic} aria-label="Couper le micro" title="Micro"><span class="sl"></span><Icon name="mic" /></button>
      <button class="cb" class:off={app.deaf} onclick={() => done(() => app.toggleDeaf())} aria-pressed={app.deaf} aria-label="Couper le son (casque)" title="Casque"><span class="sl"></span><Icon name="headset" /></button>
      <button class="cb end" onclick={() => done(() => app.leaveCall(), true)} aria-label="Quitter l'appel" title="Quitter l'appel"><Icon name="hangup" sw={2.2} /></button>
    </div>
  </div>
  <button class="ctab" onclick={toggle} aria-expanded={open} aria-label={open ? 'Replier les contrôles de l\'appel' : 'Afficher les contrôles de l\'appel'}><span class="live"></span><span class="chv"><Icon name="chev" size={14} sw={2.6} /></span></button>
</div>

<style>
  .ctab{display:flex!important;align-items:center;justify-content:center;gap:6px}
  /* La remontée garde son mouvement mais ne traîne jamais, même à vitesse ×3 : 0,7 s au plus. */
  .cdock{transition-duration:min(calc(.5s*var(--spd)),.7s)}
  /* Repliée d'un clic : elle part tout de suite. */
  .cdock.shut{transition-delay:0s}
  /* Pastille « en direct » : pulsation en transform/opacity (la version box-shadow redessinait tout). */
  .cdock :global(.live){animation:none;position:relative}
  .cdock :global(.live)::after{content:'';position:absolute;inset:0;border-radius:50%;background:#3ddc84;animation:lv 1.4s ease-out infinite}
  @keyframes lv{from{transform:scale(1);opacity:.7}to{transform:scale(2.3);opacity:0}}
  .cdock:not(.show) :global(.live)::after,:global(:root.idle) .cdock :global(.live)::after{animation-play-state:paused}
  .chv{color:#8ef0b4;display:grid;transition:transform calc(.35s*var(--spd)) var(--ease)}
  .open .chv{transform:rotate(180deg)}
</style>
