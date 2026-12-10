<script lang="ts">
  // Appel entrant : petite carte qui ne bloque rien (en haut à droite sur PC, bandeau en haut sur
  // téléphone), comme Discord. Sonne 30 s maximum. Échap = Refuser.
  import { app } from '../lib/store.svelte'
  import Icon from './Icon.svelte'
  import Avatar from './Avatar.svelte'

  const who = $derived(app.ring ? app.user(app.ring.from) : undefined)
  const conv = $derived(app.ring ? app.convs.find((c) => c.id === app.ring!.conv) : undefined)
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && app.ring) app.dismissRing() }} />

{#if app.ring}
  {#key app.ring.conv}
    <div class="ring" role="alertdialog" aria-modal="false" aria-labelledby="ring-who" aria-describedby="ring-what">
      <span class="av"><Avatar name={who?.display_name ?? '?'} seed={app.ring.from} size={46} border={0} /></span>
      <span class="txt">
        <b id="ring-who">{who?.display_name ?? 'Quelqu\'un'}</b>
        <small id="ring-what">{conv?.is_group ? 'appelle le groupe ' + app.convName(conv) : 't\'appelle'}</small>
      </span>
      <span class="acts">
        <button class="rb no" onclick={() => app.dismissRing()} aria-label="Refuser l'appel" title="Refuser (Échap)"><Icon name="hangup" size={20} sw={2.2} /><span>Refuser</span></button>
        <button class="rb yes" onclick={() => app.acceptRing()} aria-label="Accepter l'appel" title="Accepter"><span class="ph"><Icon name="phone" size={20} sw={2.2} /></span><span>Accepter</span></button>
      </span>
    </div>
  {/key}
{/if}

<style>
  /* Pas de fond ni de flou : seule la carte capte les clics, le reste de l'app reste utilisable. */
  .ring{position:absolute;top:76px;right:16px;z-index:60;width:min(380px,calc(100% - 32px));display:flex;align-items:center;gap:12px;padding:12px 12px 12px 14px;
    background:var(--surface);border:1px solid var(--border);border-radius:18px;box-shadow:0 18px 40px rgba(0,0,0,.45);
    animation:slide calc(.6s*var(--spd)) var(--ease) backwards}
  @keyframes slide{0%{opacity:0;transform:translateX(70px) scale(.92)}60%{opacity:1}to{opacity:1;transform:none}}
  /* Anneau qui pulse autour de l'avatar : transform/opacity d'un pseudo-élément (presque gratuit). */
  .av{position:relative;display:grid;border-radius:50%;flex-shrink:0}
  .av::after{content:'';position:absolute;inset:0;border-radius:50%;border:2px solid #3ddc84;animation:pulse 1.4s ease-out infinite;pointer-events:none}
  @keyframes pulse{from{transform:scale(1);opacity:.85}to{transform:scale(1.5);opacity:0}}
  .txt{flex:1;min-width:0;display:flex;flex-direction:column}
  .txt b{font:700 16px 'Space Grotesk',sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .txt small{color:var(--muted);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .acts{display:flex;gap:8px;flex-shrink:0}
  .rb{height:42px;padding:0 12px;border-radius:12px;border:0;display:flex;align-items:center;gap:6px;cursor:pointer;color:#fff;font:600 13px Inter,sans-serif;
    transition:transform calc(.2s*var(--spd)) var(--ease),filter .15s}
  .rb:hover{transform:scale(1.06);filter:brightness(1.08)}
  .rb:active{transform:scale(.95)}
  .rb.no{background:#d93d42}
  .rb.yes{background:#2f9e5c}
  .ph{display:grid;animation:wiggle 1.4s var(--ease) infinite;transform-origin:50% 60%}
  @keyframes wiggle{0%,55%,100%{transform:none}10%,30%{transform:rotate(-14deg)}20%,40%{transform:rotate(14deg)}}
  :global(:root.idle) .av::after,:global(:root.idle) .ph{animation-play-state:paused}
  /* Téléphone : bandeau en haut, boutons ronds. */
  @media (max-width:640px){
    .ring{top:calc(8px + env(safe-area-inset-top));left:8px;right:8px;width:auto;animation-name:drop}
    @keyframes drop{0%{opacity:0;transform:translateY(-40px) scale(.96)}60%{opacity:1}to{opacity:1;transform:none}}
    .rb{width:46px;height:46px;padding:0;justify-content:center;border-radius:50%}
    .rb span:not(.ph){display:none}
  }
</style>
