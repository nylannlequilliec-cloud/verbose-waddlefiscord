<script lang="ts">
  // Le menu contextuel partagé (voir lib/menu.svelte.ts) : se ferme au clic à côté, avec Échap, après un choix.
  // Flèches haut / bas pour se déplacer au clavier.
  import { menu, closeMenu, type MenuEntry } from '../lib/menu.svelte'
  import { layer, fitY } from '../lib/ui-helpers.svelte'
  import Icon from './Icon.svelte'

  let box = $state<HTMLElement>()
  const left = $derived(Math.max(8, Math.min(menu.x, (typeof innerWidth === 'number' ? innerWidth : 1000) - 268)))
  $effect(() => {
    if (!menu.open) return
    setTimeout(() => box?.querySelector<HTMLElement>('button')?.focus(), 20)
  })
  function pick(e: MenuEntry) {
    if (typeof e === 'string' || 'head' in e) return
    closeMenu()
    menu.ret?.focus?.()
    e.run()
  }
  function keys(ev: KeyboardEvent) {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
    ev.preventDefault()
    const all = [...(box?.querySelectorAll<HTMLElement>('button') ?? [])]
    const i = all.indexOf(document.activeElement as HTMLElement)
    all[(i + (ev.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }
</script>

{#if menu.open}
  <div class="pm" role="menu" tabindex="-1" aria-label={menu.label} bind:this={box} onkeydown={keys}
    use:layer={{ open: menu.open, close: closeMenu, blur: true, ret: menu.ret }} use:fitY={menu.items}
    style="left:{left}px;top:{menu.y}px">
    {#each menu.items as e, i (i)}
      {#if e === 'sep'}<hr>
      {:else if 'head' in e}<span class="ph">{e.head}</span>
      {:else}
        <button type="button" role="menuitem" class:danger={e.danger} class:on={e.on} onclick={() => pick(e)}>
          {#if e.icon}<Icon name={e.icon} size={17} />{/if}
          <span class="pl">{e.label}{#if e.hint}<small>{e.hint}</small>{/if}</span>
          {#if e.on}<Icon name="check" size={16} sw={2.4} />{/if}
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .pm{position:fixed;z-index:60;width:260px;max-width:calc(100vw - 16px);padding:6px;border-radius:14px;background:var(--surface2-o,var(--surface2));border:1px solid var(--border);box-shadow:0 18px 40px rgba(0,0,0,.5);display:flex;flex-direction:column;gap:2px;animation:pmin calc(.18s*var(--spd)) var(--ease) both}
  @keyframes pmin{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
  .pm button{display:flex;align-items:center;gap:10px;min-height:44px;padding:6px 10px;border:0;border-radius:10px;background:transparent;color:var(--text);font:600 14px Inter,sans-serif;text-align:left;cursor:pointer}
  .pm button:hover,.pm button:focus-visible{background:color-mix(in srgb,var(--text) 9%,transparent)}
  .pm button.danger{color:var(--danger)}
  .pl{flex:1;min-width:0;display:flex;flex-direction:column}
  .pl small{font:500 12px Inter,sans-serif;color:var(--muted)}
  .ph{padding:8px 10px 2px;font:700 12px Inter,sans-serif;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
  hr{width:100%;margin:4px 0;border:0;border-top:1px solid var(--border)}
</style>
