<script lang="ts">
  // Carte de profil globale (app.openProfile) : petite fenêtre accrochée à ce qu'on a cliqué sur PC,
  // panneau qui monte du bas sur téléphone. Se ferme au clic à côté ou avec Échap.
  import { app, touch } from '../lib/store.svelte'
  import ProfileBody from './ProfileBody.svelte'

  const W = 330
  let el = $state<HTMLDivElement>()
  let vw = $state(innerWidth)
  const sheet = $derived(vw < 640 || (touch && vw < 900))
  const p = $derived(app.card ? app.profileOf(app.card.id) : null)

  // Serveurs en commun (petit nombre de serveurs entre potes : on demande les membres, une fois).
  const memberCache = new Map<string, Set<string>>()
  let mutual = $state<number | null>(null)
  $effect(() => {
    const id = app.card?.id
    mutual = null
    if (!id || id === app.me?.id || app.guilds.length > 12) return
    let gone = false
    Promise.all(app.guilds.map(async (g) => {
      if (!memberCache.has(g.id)) memberCache.set(g.id, new Set((await app.members(g.id)).map((m) => m.user.id)))
      return memberCache.get(g.id)!.has(id)
    })).then((r) => { if (!gone) mutual = r.filter(Boolean).length }).catch(() => {})
    return () => { gone = true }
  })

  /** Place la carte à côté de l'élément cliqué, sans sortir de l'écran. */
  function place(node: HTMLElement, _card: unknown) {
    const go = () => {
      const r = app.card?.rect
      if (sheet || !r) { node.style.left = node.style.top = ''; return }
      const h = node.offsetHeight
      let x = r.x + r.w + 12
      if (x + W > innerWidth - 8) x = r.x - W - 12
      if (x < 8) x = Math.max(8, Math.min(innerWidth - W - 8, r.x))
      const y = Math.max(8, Math.min(r.y - 20, innerHeight - h - 8))
      node.style.left = x + 'px'
      node.style.top = y + 'px'
    }
    go()
    const ro = new ResizeObserver(go)
    ro.observe(node)
    return { update: go, destroy: () => ro.disconnect() }
  }
  function outside(e: PointerEvent) {
    if (app.card && el && !el.contains(e.target as Node)) app.closeProfile()
  }
  function key(e: KeyboardEvent) { if (e.key === 'Escape' && app.card) { e.stopPropagation(); app.closeProfile() } }
</script>

<svelte:window onpointerdown={outside} onkeydown={key} onresize={() => (vw = innerWidth)} />

{#if app.card && p}
  {#if sheet}<div class="scrim" aria-hidden="true"></div>{/if}
  {#key app.card.id}
    <div bind:this={el} class="pop" class:sheet role="dialog" aria-modal={sheet} aria-label="Profil de {p.display_name}" use:place={app.card}>
      {#if sheet}<span class="grab" aria-hidden="true"></span>{/if}
      <ProfileBody {p} {mutual} />
    </div>
  {/key}
{/if}

<style>
  .pop{position:fixed;z-index:60;width:330px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:auto;border-radius:calc(var(--radius) + 4px);
    box-shadow:0 24px 60px rgba(0,0,0,.55);animation:pin calc(.42s*var(--spd)) var(--ease) both;transform-origin:left center}
  .pop.sheet{left:0!important;right:0;bottom:0;top:auto!important;width:auto;max-width:none;max-height:86vh;border-radius:22px 22px 0 0;padding:10px 8px calc(8px + env(safe-area-inset-bottom));
    background:var(--surface);animation:sheet calc(.5s*var(--spd)) var(--ease) both}
  .grab{display:block;width:44px;height:5px;border-radius:3px;background:var(--border);margin:0 auto 8px}
  .scrim{position:fixed;inset:0;z-index:59;background:rgba(0,0,0,.45);animation:fade calc(.3s*var(--spd)) ease both}
  @keyframes pin{from{opacity:0;transform:translateX(-14px) scale(.94)}to{opacity:1;transform:none}}
  @keyframes sheet{from{transform:translateY(100%)}to{transform:none}}
  @keyframes fade{from{opacity:0}}
</style>
