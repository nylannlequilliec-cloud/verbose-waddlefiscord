<script lang="ts">
  // Appel entrant : s'affiche par-dessus tout, sonne 30 s maximum.
  import { app } from '../lib/store.svelte'
  import Icon from './Icon.svelte'
  import Avatar from './Avatar.svelte'

  const who = $derived(app.ring ? app.user(app.ring.from) : undefined)
  const conv = $derived(app.ring ? app.convs.find((c) => c.id === app.ring!.conv) : undefined)
</script>

<!-- Échap = « Refuser » (comme un clic sur le bouton rouge). -->
<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && app.ring) app.dismissRing() }} />

{#if app.ring}
  <div class="ring" role="alertdialog" aria-label="Appel entrant" aria-describedby="ring-who">
    <div class="rcard card flat scr">
      <span class="pulse"><Avatar name={who?.display_name ?? '?'} seed={app.ring.from} size={72} border={0} /></span>
      <div id="ring-who" style="text-align:center">
        <b style="font:700 20px 'Space Grotesk',sans-serif">{who?.display_name ?? 'Quelqu\'un'}</b>
        <div style="color:var(--muted);font-size:14px">{conv?.is_group ? 'appelle le groupe ' + app.convName(conv) : 't\'appelle'}</div>
      </div>
      <div style="display:flex;gap:28px">
        <button class="rb no" onclick={() => app.dismissRing()} aria-label="Refuser"><Icon name="hangup" size={26} sw={2.2} /></button>
        <button class="rb yes" onclick={() => app.acceptRing()} aria-label="Accepter"><Icon name="phone" size={26} sw={2.2} /></button>
      </div>
    </div>
  </div>
{/if}

<style>
  .ring{position:absolute;inset:0;z-index:60;display:grid;place-items:center;background:rgba(0,0,0,.55);backdrop-filter:blur(6px);padding:20px}
  .rcard{display:flex;flex-direction:column;align-items:center;gap:18px;padding:28px 32px;min-width:min(300px,100%)}
  .pulse{border-radius:50%;animation:live 1.4s infinite}
  .rb{width:64px;height:64px;border-radius:50%;border:0;display:grid;place-items:center;cursor:pointer;color:#fff;transition:transform .15s}
  .rb:hover{transform:scale(1.1)}
  .rb.no{background:#d93d42}
  .rb.yes{background:#2f9e5c}
</style>
