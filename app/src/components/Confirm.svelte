<script lang="ts">
  // Confirmation non bloquante pour les actions qu'on ne peut pas annuler (expulser, bannir, supprimer…).
  // Une carte en bas de l'écran : le reste de l'app reste utilisable ; Échap ou clic à côté = Annuler.
  // À poser une fois par écran qui s'en sert : <Confirm />, puis `if (await ask({...})) …`.
  import { onDestroy, tick } from 'svelte'
  import { answer, confirmBox, layer } from '../lib/ui-helpers.svelte'

  let cancel = $state<HTMLButtonElement>()
  const c = $derived(confirmBox.cur)
  // Le focus va sur « Annuler » : Entrée par réflexe ne détruit rien.
  $effect(() => { if (c) tick().then(() => cancel?.focus()) })
  onDestroy(() => answer(false))
</script>

{#if c}
  <div class="cfm" role="alertdialog" aria-labelledby="cfm-t" aria-describedby={c.text ? 'cfm-d' : undefined} use:layer={{ open: true, close: () => answer(false) }}>
    <div class="cfm-tx">
      <b id="cfm-t">{c.title}</b>
      {#if c.text}<p id="cfm-d">{c.text}</p>{/if}
    </div>
    <div class="cfm-b">
      <button bind:this={cancel} type="button" class="btn" onclick={() => answer(false)} style="background:var(--surface2);color:var(--text)">Annuler</button>
      <button type="button" class="btn" class:danger={c.danger !== false} onclick={() => answer(true)}>{c.ok}</button>
    </div>
  </div>
{/if}

<style>
  .cfm{position:fixed;left:50%;bottom:calc(22px + env(safe-area-inset-bottom));z-index:45;width:min(520px,calc(100% - 24px));transform:translateX(-50%);display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:14px 14px 14px 18px;border-radius:18px;background:var(--surface);border:1px solid var(--border);box-shadow:0 0 0 1px color-mix(in srgb,var(--danger) 35%,transparent),0 22px 50px rgba(0,0,0,.55);animation:cfmIn calc(.45s*var(--spd)) var(--ease) both}
  .cfm-tx{flex:1 1 220px;min-width:0;display:flex;flex-direction:column;gap:4px}
  .cfm-tx b{font:700 16px 'Space Grotesk',sans-serif}
  .cfm-tx p{margin:0;font-size:13px;line-height:1.45;color:var(--muted)}
  .cfm-b{display:flex;gap:8px;margin-left:auto}
  .btn.danger{background:var(--danger);color:#1a0b0b}
  .btn:not(.danger):last-child{background:var(--accent);color:var(--on-accent)}
  @keyframes cfmIn{from{opacity:0;transform:translate(-50%,26px) scale(.96)}to{opacity:1;transform:translateX(-50%)}}
</style>
